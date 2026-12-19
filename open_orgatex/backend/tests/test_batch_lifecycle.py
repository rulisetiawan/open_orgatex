import sys
import os
import unittest

# Ensure repo root is on sys.path
REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
if REPO_ROOT not in sys.path:
    sys.path.insert(0, REPO_ROOT)
WORKER_DIR = os.path.join(REPO_ROOT, "services", "da-batch-worker")
if WORKER_DIR not in sys.path:
    sys.path.insert(0, WORKER_DIR)

import worker  # noqa: E402


class FakeCursor:
    """In-memory mock cursor simulating batch_headers & machine_queues updates."""

    def __init__(self, batches, queues):
        self.batches = batches
        self.queues = queues
        self._last_result = []

    def execute(self, sql, params=()):
        q = " ".join(sql.split())
        if q.startswith("SELECT id, batch_ref_no, UPPER(status) FROM batch_headers WHERE batch_ref_no = %s"):
            ref = params[0]
            self._last_result = [
                (b["id"], b["batch_ref_no"], b["status"].upper()) for b in self.batches if b["batch_ref_no"] == ref
            ][:1]
        elif q.startswith("SELECT id, batch_ref_no, UPPER(status) FROM batch_headers WHERE UPPER(machine_no) = ANY(%s)"):
            aliases, bno = [a.upper() for a in params[0]], params[1]
            matches = [
                (b["id"], b["batch_ref_no"], b["status"].upper())
                for b in self.batches
                if b["machine_no"].upper() in aliases
                and b["batch_no"].replace("LOT-", "").upper() == bno
            ]
            self._last_result = matches[-1:]
        elif "UPDATE batch_headers SET status = 'COMPLETED'" in q and "id <> %s" in q:
            aliases, keep_id = [a.upper() for a in params[2]], params[3]
            for b in self.batches:
                if b["machine_no"].upper() in aliases and b["status"].upper() == "RUNNING" and b["id"] != keep_id:
                    b["status"] = "COMPLETED"
        elif "UPDATE machine_queues SET status = 'COMPLETED'" in q and "batch_ref_no <> %s" in q:
            aliases, keep_ref = [a.upper() for a in params[2]], params[3]
            for mq in self.queues:
                if mq["machine_no"].upper() in aliases and mq["status"].upper() == "RUNNING" and mq["batch_ref_no"] != keep_ref:
                    mq["status"] = "COMPLETED"
        elif "UPDATE batch_headers SET status = 'COMPLETED'" in q and "UPPER(machine_no) = ANY(%s) AND UPPER(status) = 'RUNNING'" in q:
            aliases = [a.upper() for a in params[2]]
            for b in self.batches:
                if b["machine_no"].upper() in aliases and b["status"].upper() == "RUNNING":
                    b["status"] = "COMPLETED"
        elif "UPDATE machine_queues SET status = 'COMPLETED'" in q and "UPPER(machine_no) = ANY(%s) AND UPPER(status) = 'RUNNING'" in q:
            aliases = [a.upper() for a in params[2]]
            for mq in self.queues:
                if mq["machine_no"].upper() in aliases and mq["status"].upper() == "RUNNING":
                    mq["status"] = "COMPLETED"
        elif "UPDATE batch_headers SET status = 'COMPLETED'" in q and "WHERE batch_ref_no = %s" in q:
            ref = params[2]
            for b in self.batches:
                if b["batch_ref_no"] == ref and b["status"].upper() in ("QUEUED", "RUNNING", "WAITING_LA"):
                    b["status"] = "COMPLETED"
        elif "UPDATE machine_queues SET status = 'COMPLETED'" in q and "WHERE batch_ref_no = %s" in q:
            ref = params[2]
            for mq in self.queues:
                if mq["batch_ref_no"] == ref and mq["status"].upper() in ("QUEUED", "RUNNING", "WAITING_LA"):
                    mq["status"] = "COMPLETED"
        elif "UPDATE batch_headers SET status = 'RUNNING'" in q and "WHERE id = %s" in q:
            bid = params[2]
            for b in self.batches:
                if b["id"] == bid and b["status"].upper() in ("PLANNING", "QUEUED", "WAITING_LA", "COMPLETED"):
                    b["status"] = "RUNNING"
        elif "UPDATE machine_queues SET status = 'RUNNING'" in q and "WHERE batch_ref_no = %s" in q:
            ref = params[2]
            for mq in self.queues:
                if mq["batch_ref_no"] == ref and mq["status"].upper() in ("PLANNING", "QUEUED", "WAITING_LA", "COMPLETED"):
                    mq["status"] = "RUNNING"

    def fetchone(self):
        return self._last_result[0] if self._last_result else None


class TestBatchLifecycleSync(unittest.TestCase):
    def test_queued_becomes_running_and_previous_running_becomes_completed(self):
        batches = [
            {"id": 1, "batch_ref_no": "062340", "batch_no": "LOT-A", "machine_no": "DA01", "status": "RUNNING"},
            {"id": 2, "batch_ref_no": "062341", "batch_no": "LOT-B", "machine_no": "DA01", "status": "QUEUED"},
            {"id": 3, "batch_ref_no": "062342", "batch_no": "LOT-C", "machine_no": "DA01", "status": "QUEUED"},
        ]
        queues = [dict(b) for b in batches]
        cur = FakeCursor(batches, queues)

        worker.sync_batch_lifecycle_in_db(cur, [{
            "machine_no": "DA01",
            "ftp_status": "OK",
            "status_act_readable": True,
            "batch_ref": "062341",
            "batch_no": "LOT-B",
            "m_state": "RUNNING",
            "is_running": 1,
            "is_paused": 0,
            "is_program_end": 0,
        }])

        self.assertEqual(batches[0]["status"], "COMPLETED")
        self.assertEqual(batches[1]["status"], "RUNNING")
        self.assertEqual(batches[2]["status"], "QUEUED")
        self.assertEqual(queues[0]["status"], "COMPLETED")
        self.assertEqual(queues[1]["status"], "RUNNING")
        self.assertEqual(queues[2]["status"], "QUEUED")

    def test_program_end_marks_running_completed_without_touching_queued(self):
        batches = [
            {"id": 1, "batch_ref_no": "062340", "batch_no": "LOT-A", "machine_no": "DA01", "status": "RUNNING"},
            {"id": 2, "batch_ref_no": "062341", "batch_no": "LOT-B", "machine_no": "DA01", "status": "QUEUED"},
        ]
        queues = [dict(b) for b in batches]
        cur = FakeCursor(batches, queues)

        worker.sync_batch_lifecycle_in_db(cur, [{
            "machine_no": "DA01",
            "ftp_status": "OK",
            "status_act_readable": True,
            "batch_ref": "062340",
            "batch_no": "LOT-A",
            "m_state": "IDLE",
            "is_running": 0,
            "is_paused": 0,
            "is_program_end": 1,
        }])

        self.assertEqual(batches[0]["status"], "COMPLETED")
        self.assertEqual(batches[1]["status"], "QUEUED")

    def test_idle_machine_marks_running_completed_and_keeps_queued(self):
        batches = [
            {"id": 1, "batch_ref_no": "062340", "batch_no": "LOT-A", "machine_no": "DA01", "status": "RUNNING"},
            {"id": 2, "batch_ref_no": "062341", "batch_no": "LOT-B", "machine_no": "DA01", "status": "QUEUED"},
        ]
        queues = [dict(b) for b in batches]
        cur = FakeCursor(batches, queues)

        worker.sync_batch_lifecycle_in_db(cur, [{
            "machine_no": "DA01",
            "ftp_status": "IDLE",
            "status_act_readable": False,
            "batch_ref": "",
            "batch_no": "",
            "m_state": "IDLE",
            "is_running": 0,
            "is_paused": 0,
            "is_program_end": 0,
        }])

        self.assertEqual(batches[0]["status"], "COMPLETED")
        self.assertEqual(batches[1]["status"], "QUEUED")


if __name__ == "__main__":
    unittest.main()
