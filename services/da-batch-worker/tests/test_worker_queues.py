import os
import socket
import sys
import threading
import time
import unittest

WORKER_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if WORKER_DIR not in sys.path:
    sys.path.insert(0, WORKER_DIR)

from ftp_transport import DeadlineFTP, HostLeaseManager  # noqa: E402
from lifecycle_engine import evaluate_fast_poll, reconcile_batch_lifecycle  # noqa: E402
from queue_scheduler import PRIORITY_FAST, PRIORITY_FINALIZE, PRIORITY_HEAVY, PriorityMachineQueue  # noqa: E402
from state_store import StateStore  # noqa: E402


class TestLifecycleStateMachine(unittest.TestCase):
    def test_single_550_is_debounced_not_completed(self):
        prev = {
            "lifecycle_state": "RUNNING",
            "active_batch_no": "LOT-A",
            "active_batch_ref": "062340",
            "prog_no": 12,
            "idle_streak": 0,
            "fail_streak": 0,
        }
        d1 = evaluate_fast_poll(prev, parsed_status=None, status_act_missing=True, idle_confirm_polls=2)
        self.assertEqual(d1.next_lifecycle_state, "RUNNING")
        self.assertEqual(d1.idle_streak, 1)
        self.assertEqual(d1.ftp_status, "RETRYING")
        self.assertIsNone(d1.enqueue_finalize)

        # Second consecutive 550 confirms IDLE and enqueues finalize job
        prev2 = {**prev, "idle_streak": d1.idle_streak}
        d2 = evaluate_fast_poll(prev2, parsed_status=None, status_act_missing=True, idle_confirm_polls=2)
        self.assertEqual(d2.next_lifecycle_state, "IDLE")
        self.assertEqual(d2.ftp_status, "IDLE")
        self.assertIsNotNone(d2.enqueue_finalize)
        self.assertEqual(d2.enqueue_finalize["batch_ref"], "062340")
        self.assertEqual(d2.enqueue_finalize["reason"], "CONFIRMED_IDLE")

    def test_transient_ftp_errors_stay_retrying_until_threshold(self):
        prev = {
            "lifecycle_state": "RUNNING",
            "active_batch_no": "LOT-A",
            "active_batch_ref": "062340",
            "fail_streak": 0,
        }
        d1 = evaluate_fast_poll(prev, parsed_status=None, ftp_error="timed out", failure_threshold_polls=3)
        self.assertEqual(d1.ftp_status, "RETRYING")
        self.assertFalse(d1.publish_fallback_unreachable)

        d2 = evaluate_fast_poll({**prev, "fail_streak": 1}, parsed_status=None, ftp_error="timed out", failure_threshold_polls=3)
        self.assertEqual(d2.ftp_status, "RETRYING")
        self.assertFalse(d2.publish_fallback_unreachable)

        d3 = evaluate_fast_poll({**prev, "fail_streak": 2}, parsed_status=None, ftp_error="timed out", failure_threshold_polls=3)
        self.assertEqual(d3.ftp_status, "FAILED")
        self.assertTrue(d3.publish_fallback_unreachable)

    def test_batch_replacement_enqueues_finalize_for_previous_batch(self):
        prev = {
            "lifecycle_state": "RUNNING",
            "active_batch_no": "LOT-A",
            "active_batch_ref": "062340",
            "prog_no": 12,
        }
        parsed = {
            "current_batch": "062341",
            "batch_ref": "062341",
            "batch_no": "LOT-B",
            "prog_no": 25,
            "status": "RUNNING",
            "is_running": 1,
            "is_paused": 0,
            "is_program_end": 0,
        }
        d = evaluate_fast_poll(prev, parsed_status=parsed)
        self.assertEqual(d.next_lifecycle_state, "RUNNING")
        self.assertTrue(d.is_new_batch)
        self.assertTrue(d.needs_heavy_now)
        self.assertIsNotNone(d.enqueue_finalize)
        self.assertEqual(d.enqueue_finalize["batch_ref"], "062340")
        self.assertEqual(d.enqueue_finalize["reason"], "BATCH_REPLACED")

    def test_self_healing_completed_back_to_running(self):
        prev = {
            "lifecycle_state": "COMPLETED",
            "active_batch_no": "LOT-A",
            "active_batch_ref": "062340",
            "prog_no": 12,
        }
        parsed = {
            "current_batch": "062340",
            "batch_ref": "062340",
            "batch_no": "LOT-A",
            "prog_no": 12,
            "status": "RUNNING",
            "is_running": 1,
            "is_paused": 0,
            "is_program_end": 0,
        }
        d = evaluate_fast_poll(prev, parsed_status=parsed)
        self.assertEqual(d.next_lifecycle_state, "RUNNING")
        self.assertTrue(d.needs_heavy_now)
        self.assertIn("self_heal_running", d.notes)


class TestPriorityQueue(unittest.TestCase):
    def test_priority_ordering_and_per_machine_guard(self):
        q = PriorityMachineQueue()
        q.enqueue(PRIORITY_HEAVY, "HEAVY", "10B")
        q.enqueue(PRIORITY_FAST, "FAST", "10B")
        q.enqueue(PRIORITY_FINALIZE, "FINALIZE", "10B", {"id": 1, "batch_ref": "062340"})
        q.enqueue(PRIORITY_FAST, "FAST", "11B")

        t1 = q.pop_ready(timeout=0.1)
        self.assertEqual((t1.lane, t1.machine_no), ("FINALIZE", "10B"))

        # 10B is in-flight, so next ready must be 11B FAST
        t2 = q.pop_ready(timeout=0.1)
        self.assertEqual((t2.lane, t2.machine_no), ("FAST", "11B"))

        q.complete(t1)
        t3 = q.pop_ready(timeout=0.1)
        self.assertEqual((t3.lane, t3.machine_no), ("FAST", "10B"))
        q.complete(t2)
        q.complete(t3)

        t4 = q.pop_ready(timeout=0.1)
        self.assertEqual((t4.lane, t4.machine_no), ("HEAVY", "10B"))
        q.complete(t4)


class TestStateStore(unittest.TestCase):
    def test_finalize_and_outbox_persistence(self):
        store = StateStore(":memory:")
        try:
            jid = store.enqueue_finalize_job(
                machine_no="10B",
                asset_id="JF-LB-10",
                ip_address="172.16.110.160",
                ftp_port=21,
                is_797=False,
                batch_no="LOT-A",
                batch_ref="062340",
                prog_no=12,
            )
            self.assertIsNotNone(jid)
            # Duplicate pending job returns same ID
            jid2 = store.enqueue_finalize_job(
                machine_no="10B",
                asset_id="JF-LB-10",
                ip_address="172.16.110.160",
                ftp_port=21,
                is_797=False,
                batch_no="LOT-A",
                batch_ref="062340",
                prog_no=12,
            )
            self.assertEqual(jid, jid2)
            self.assertEqual(store.count_pending_finalizations(), 1)
            store.mark_finalize_done(jid)
            self.assertEqual(store.count_pending_finalizations(), 0)

            seq = store.enqueue_outbox("10B", "smm/jetflow/JF-LB-10/status", {"machine_state": "IDLE"})
            self.assertGreater(seq, 0)
            due = store.fetch_due_outbox(limit=10)
            self.assertEqual(len(due), 1)
            store.delete_outbox_item(seq)
            self.assertEqual(store.count_outbox_pending(), 0)
        finally:
            store.close()


class TestDeadlineFTPWatchdog(unittest.TestCase):
    def test_watchdog_unblocks_stalled_socket(self):
        srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        srv.bind(("127.0.0.1", 0))
        srv.listen(1)
        port = srv.getsockname()[1]

        stop_evt = threading.Event()

        def _stall_server():
            try:
                conn, _ = srv.accept()
                # Never send banner -> simulate hung controller
                stop_evt.wait(timeout=10.0)
                conn.close()
            except Exception:
                pass
            finally:
                srv.close()

        th = threading.Thread(target=_stall_server, daemon=True)
        th.start()

        t0 = time.monotonic()
        ftp = DeadlineFTP(connect_timeout=1.5, read_timeout=5.0, hard_deadline=1.0)
        with self.assertRaises(Exception):
            ftp.connect("127.0.0.1", port)
        elapsed = time.monotonic() - t0
        ftp.safe_close()
        stop_evt.set()
        self.assertLess(elapsed, 3.0)

    def test_host_lease_adaptive_backoff(self):
        mgr = HostLeaseManager(min_gap_sec=0.0, backoff_steps_sec=(0.2, 0.4, 0.8))
        self.assertEqual(mgr.check_cooldown("10.0.0.1"), 0.0)
        d1 = mgr.record_failure("10.0.0.1", "421 too many connections")
        self.assertAlmostEqual(d1, 0.2, places=2)
        self.assertGreater(mgr.check_cooldown("10.0.0.1"), 0.0)
        mgr.record_success("10.0.0.1")
        self.assertEqual(mgr.check_cooldown("10.0.0.1"), 0.0)


if __name__ == "__main__":
    unittest.main()
