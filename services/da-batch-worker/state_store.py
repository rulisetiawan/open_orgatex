"""
Durable SQLite WAL State Store for da-batch-worker.

Stores:
1. machine_runtime_state : last known state, active batch, debounce counters, FTP SIZE caches
2. finalize_queue        : durable jobs to pull final PR<old_batch>.LOG & close completed batches
3. outbox_queue          : durable MQTT publish queue drained in per-machine FIFO order
"""

import json
import os
import sqlite3
import threading
import time
from typing import Any, Dict, List, Optional


class StateStore:
    """Thread-safe SQLite WAL store supporting durable worker queues across restarts."""

    def __init__(self, db_path: str = "./data/worker_state.db"):
        self.db_path = db_path
        if db_path != ":memory:":
            parent = os.path.dirname(os.path.abspath(db_path))
            if parent:
                os.makedirs(parent, exist_ok=True)
        self._lock = threading.RLock()
        self._conn = sqlite3.connect(db_path, check_same_thread=False, timeout=10.0)
        self._conn.row_factory = sqlite3.Row
        self._init_schema()

    def _init_schema(self) -> None:
        with self._lock:
            cur = self._conn.cursor()
            if self.db_path != ":memory:":
                cur.execute("PRAGMA journal_mode=WAL;")
                cur.execute("PRAGMA synchronous=NORMAL;")
            cur.execute("""
                CREATE TABLE IF NOT EXISTS machine_runtime_state (
                    machine_no TEXT PRIMARY KEY,
                    asset_id TEXT DEFAULT '',
                    ip_address TEXT DEFAULT '',
                    ftp_port INTEGER DEFAULT 21,
                    is_797 INTEGER DEFAULT 0,
                    cached_status_dir TEXT DEFAULT '',
                    active_batch_no TEXT DEFAULT '',
                    active_batch_ref TEXT DEFAULT '',
                    prog_no INTEGER DEFAULT 0,
                    prog_name TEXT DEFAULT '',
                    step_no INTEGER DEFAULT 0,
                    lifecycle_state TEXT DEFAULT 'IDLE',
                    is_program_end INTEGER DEFAULT 0,
                    idle_streak INTEGER DEFAULT 0,
                    fail_streak INTEGER DEFAULT 0,
                    last_pr_size INTEGER DEFAULT 0,
                    last_alarms_size INTEGER DEFAULT 0,
                    last_events_size INTEGER DEFAULT 0,
                    last_curve_ts TEXT DEFAULT '',
                    last_prg_key TEXT DEFAULT '',
                    last_alarm_sig TEXT DEFAULT '',
                    last_event_sig TEXT DEFAULT '',
                    last_act_alarm_code TEXT DEFAULT '',
                    last_act_alarm_ts TEXT DEFAULT '',
                    last_fast_poll_at REAL DEFAULT 0,
                    last_heavy_poll_at REAL DEFAULT 0,
                    last_success_at REAL DEFAULT 0,
                    updated_at REAL DEFAULT 0
                );
            """)
            cur.execute("""
                CREATE TABLE IF NOT EXISTS finalize_queue (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    machine_no TEXT NOT NULL,
                    asset_id TEXT DEFAULT '',
                    ip_address TEXT DEFAULT '',
                    ftp_port INTEGER DEFAULT 21,
                    is_797 INTEGER DEFAULT 0,
                    batch_no TEXT DEFAULT '',
                    batch_ref TEXT DEFAULT '',
                    prog_no INTEGER DEFAULT 0,
                    reason TEXT DEFAULT 'BATCH_REPLACED',
                    attempts INTEGER DEFAULT 0,
                    max_attempts INTEGER DEFAULT 6,
                    next_retry_at REAL DEFAULT 0,
                    status TEXT DEFAULT 'PENDING',
                    last_error TEXT DEFAULT '',
                    created_at REAL DEFAULT 0,
                    updated_at REAL DEFAULT 0
                );
            """)
            cur.execute("""
                CREATE INDEX IF NOT EXISTS idx_finalize_status_retry
                ON finalize_queue (status, next_retry_at);
            """)
            cur.execute("""
                CREATE TABLE IF NOT EXISTS outbox_queue (
                    seq_id INTEGER PRIMARY KEY AUTOINCREMENT,
                    machine_no TEXT NOT NULL,
                    topic TEXT NOT NULL,
                    payload_json TEXT NOT NULL,
                    qos INTEGER DEFAULT 1,
                    retain INTEGER DEFAULT 0,
                    attempts INTEGER DEFAULT 0,
                    next_retry_at REAL DEFAULT 0,
                    created_at REAL DEFAULT 0
                );
            """)
            cur.execute("""
                CREATE INDEX IF NOT EXISTS idx_outbox_machine_seq
                ON outbox_queue (machine_no, seq_id);
            """)
            self._conn.commit()

    def close(self) -> None:
        with self._lock:
            try:
                self._conn.close()
            except Exception:
                pass

    # ------------------------------------------------------------------
    # machine_runtime_state helpers
    # ------------------------------------------------------------------
    def get_machine_state(self, machine_no: str) -> Dict[str, Any]:
        key = (machine_no or "").strip().upper()
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM machine_runtime_state WHERE machine_no = ? LIMIT 1;",
                (key,),
            ).fetchone()
            if row is not None:
                return dict(row)
        return {
            "machine_no": key,
            "asset_id": "",
            "ip_address": "",
            "ftp_port": 21,
            "is_797": 0,
            "cached_status_dir": "",
            "active_batch_no": "",
            "active_batch_ref": "",
            "prog_no": 0,
            "prog_name": "",
            "step_no": 0,
            "lifecycle_state": "IDLE",
            "is_program_end": 0,
            "idle_streak": 0,
            "fail_streak": 0,
            "last_pr_size": 0,
            "last_alarms_size": 0,
            "last_events_size": 0,
            "last_curve_ts": "",
            "last_prg_key": "",
            "last_alarm_sig": "",
            "last_event_sig": "",
            "last_act_alarm_code": "",
            "last_act_alarm_ts": "",
            "last_fast_poll_at": 0.0,
            "last_heavy_poll_at": 0.0,
            "last_success_at": 0.0,
            "updated_at": 0.0,
        }

    def save_machine_state(self, machine_no: str, updates: Dict[str, Any]) -> Dict[str, Any]:
        key = (machine_no or "").strip().upper()
        state = self.get_machine_state(key)
        state.update(updates)
        state["machine_no"] = key
        state["updated_at"] = time.time()
        cols = [
            "machine_no", "asset_id", "ip_address", "ftp_port", "is_797",
            "cached_status_dir", "active_batch_no", "active_batch_ref",
            "prog_no", "prog_name", "step_no", "lifecycle_state",
            "is_program_end", "idle_streak", "fail_streak",
            "last_pr_size", "last_alarms_size", "last_events_size",
            "last_curve_ts", "last_prg_key", "last_alarm_sig", "last_event_sig",
            "last_act_alarm_code", "last_act_alarm_ts",
            "last_fast_poll_at", "last_heavy_poll_at", "last_success_at", "updated_at",
        ]
        placeholders = ",".join("?" for _ in cols)
        update_clause = ",".join(f"{c}=excluded.{c}" for c in cols if c != "machine_no")
        vals = [state.get(c) for c in cols]
        with self._lock:
            self._conn.execute(
                f"""
                INSERT INTO machine_runtime_state ({",".join(cols)})
                VALUES ({placeholders})
                ON CONFLICT(machine_no) DO UPDATE SET {update_clause};
                """,
                vals,
            )
            self._conn.commit()
        return state

    # ------------------------------------------------------------------
    # finalize_queue helpers
    # ------------------------------------------------------------------
    def enqueue_finalize_job(
        self,
        machine_no: str,
        asset_id: str,
        ip_address: str,
        ftp_port: int,
        is_797: bool,
        batch_no: str,
        batch_ref: str,
        prog_no: int = 0,
        reason: str = "BATCH_REPLACED",
        max_attempts: int = 6,
    ) -> Optional[int]:
        m_key = (machine_no or "").strip().upper()
        b_no = (batch_no or "").strip()
        b_ref = (batch_ref or "").strip()
        if not m_key or (not b_no and not b_ref):
            return None
        now = time.time()
        with self._lock:
            existing = self._conn.execute(
                """
                SELECT id FROM finalize_queue
                WHERE machine_no = ? AND batch_no = ? AND batch_ref = ? AND status = 'PENDING'
                LIMIT 1;
                """,
                (m_key, b_no, b_ref),
            ).fetchone()
            if existing:
                return int(existing["id"])
            cur = self._conn.execute(
                """
                INSERT INTO finalize_queue (
                    machine_no, asset_id, ip_address, ftp_port, is_797,
                    batch_no, batch_ref, prog_no, reason, attempts, max_attempts,
                    next_retry_at, status, last_error, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 'PENDING', '', ?, ?);
                """,
                (
                    m_key, asset_id, ip_address, int(ftp_port or 21), 1 if is_797 else 0,
                    b_no, b_ref, int(prog_no or 0), reason, int(max_attempts),
                    now, now, now,
                ),
            )
            self._conn.commit()
            return int(cur.lastrowid)

    def fetch_due_finalize_jobs(self, limit: int = 10, now: Optional[float] = None) -> List[Dict[str, Any]]:
        ts = time.time() if now is None else now
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT * FROM finalize_queue
                WHERE status = 'PENDING' AND next_retry_at <= ?
                ORDER BY created_at ASC
                LIMIT ?;
                """,
                (ts, int(limit)),
            ).fetchall()
            return [dict(r) for r in rows]

    def mark_finalize_done(self, job_id: int) -> None:
        with self._lock:
            self._conn.execute(
                "UPDATE finalize_queue SET status = 'DONE', updated_at = ? WHERE id = ?;",
                (time.time(), int(job_id)),
            )
            self._conn.commit()

    def reschedule_finalize_job(
        self,
        job_id: int,
        error_msg: str,
        backoff_sec: float = 30.0,
    ) -> str:
        now = time.time()
        with self._lock:
            row = self._conn.execute(
                "SELECT attempts, max_attempts FROM finalize_queue WHERE id = ? LIMIT 1;",
                (int(job_id),),
            ).fetchone()
            if not row:
                return "MISSING"
            attempts = int(row["attempts"]) + 1
            max_attempts = int(row["max_attempts"])
            if attempts >= max_attempts:
                self._conn.execute(
                    """
                    UPDATE finalize_queue
                    SET attempts = ?, status = 'EXHAUSTED', last_error = ?, updated_at = ?
                    WHERE id = ?;
                    """,
                    (attempts, str(error_msg or "")[:500], now, int(job_id)),
                )
                self._conn.commit()
                return "EXHAUSTED"
            next_at = now + min(300.0, backoff_sec * (2 ** max(0, attempts - 1)))
            self._conn.execute(
                """
                UPDATE finalize_queue
                SET attempts = ?, next_retry_at = ?, last_error = ?, updated_at = ?
                WHERE id = ?;
                """,
                (attempts, next_at, str(error_msg or "")[:500], now, int(job_id)),
            )
            self._conn.commit()
            return "PENDING"

    def count_pending_finalizations(self) -> int:
        with self._lock:
            row = self._conn.execute(
                "SELECT COUNT(*) AS cnt FROM finalize_queue WHERE status = 'PENDING';"
            ).fetchone()
            return int(row["cnt"]) if row else 0

    # ------------------------------------------------------------------
    # outbox_queue helpers (ordered per-machine MQTT retry queue)
    # ------------------------------------------------------------------
    def enqueue_outbox(
        self,
        machine_no: str,
        topic: str,
        payload: Dict[str, Any],
        qos: int = 1,
        retain: bool = False,
        max_rows: int = 2000,
    ) -> int:
        m_key = (machine_no or "").strip().upper()
        now = time.time()
        raw_json = json.dumps(payload, ensure_ascii=False)
        with self._lock:
            cur = self._conn.execute(
                """
                INSERT INTO outbox_queue (machine_no, topic, payload_json, qos, retain, attempts, next_retry_at, created_at)
                VALUES (?, ?, ?, ?, ?, 0, ?, ?);
                """,
                (m_key, topic, raw_json, int(qos), 1 if retain else 0, now, now),
            )
            # Keep bounded disk size if EMQX stays down for a long period
            cnt_row = self._conn.execute("SELECT COUNT(*) AS cnt FROM outbox_queue;").fetchone()
            if cnt_row and int(cnt_row["cnt"]) > max_rows:
                drop_n = int(cnt_row["cnt"]) - max_rows
                self._conn.execute(
                    """
                    DELETE FROM outbox_queue
                    WHERE seq_id IN (SELECT seq_id FROM outbox_queue ORDER BY seq_id ASC LIMIT ?);
                    """,
                    (drop_n,),
                )
            self._conn.commit()
            return int(cur.lastrowid)

    def fetch_due_outbox(self, limit: int = 50, now: Optional[float] = None) -> List[Dict[str, Any]]:
        ts = time.time() if now is None else now
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT * FROM outbox_queue
                WHERE next_retry_at <= ?
                ORDER BY seq_id ASC
                LIMIT ?;
                """,
                (ts, int(limit)),
            ).fetchall()
            return [dict(r) for r in rows]

    def delete_outbox_item(self, seq_id: int) -> None:
        with self._lock:
            self._conn.execute("DELETE FROM outbox_queue WHERE seq_id = ?;", (int(seq_id),))
            self._conn.commit()

    def bump_outbox_retry(self, seq_id: int, delay_sec: float = 5.0) -> None:
        with self._lock:
            self._conn.execute(
                "UPDATE outbox_queue SET attempts = attempts + 1, next_retry_at = ? WHERE seq_id = ?;",
                (time.time() + delay_sec, int(seq_id)),
            )
            self._conn.commit()

    def count_outbox_pending(self) -> int:
        with self._lock:
            row = self._conn.execute("SELECT COUNT(*) AS cnt FROM outbox_queue;").fetchone()
            return int(row["cnt"]) if row else 0
