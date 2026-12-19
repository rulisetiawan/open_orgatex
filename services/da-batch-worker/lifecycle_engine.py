"""
Deterministic Batch Lifecycle State Machine & PostgreSQL Reconciliation Engine.

Solves:
- Premature COMPLETED caused by single transient FTP 550 responses (idle_confirm_polls = 2)
- Premature INCOMPLETE / FTP_UNREACHABLE on transient network jitter (failure_threshold_polls = 3)
- Missed final PR<batch>.LOG when batches complete or change between polls (enqueues finalize jobs)
- One-way COMPLETED trap (supports self-healing COMPLETED -> RUNNING when STATUS.ACT proves active)
- Unsynced machine_queues & duplicate batch_headers when HMI runs a batch planned with different ref/lot
"""

from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple


def clean_batch_token(val: Any) -> str:
    s = str(val or "").strip()
    if s.upper().startswith("LOT-"):
        s = s[4:].strip()
    if s.upper() in ("", "000000", "UNKNOWN", "-"):
        return ""
    return s


def machine_aliases(machine_no: str) -> List[str]:
    clean = (machine_no or "").strip().upper()
    if clean in ("DA01", "M_95"):
        return ["DA01", "M_95"]
    return [clean] if clean else []


@dataclass
class MachineDecision:
    next_lifecycle_state: str
    active_batch_no: str
    active_batch_ref: str
    idle_streak: int
    fail_streak: int
    ftp_status: str  # OK | IDLE | RETRYING | PARTIAL | FAILED
    failure_category: str
    publish_status: bool = True
    publish_fallback_unreachable: bool = False
    is_new_batch: bool = False
    needs_heavy_now: bool = False
    enqueue_finalize: Optional[Dict[str, Any]] = None
    sync_db_record: Optional[Dict[str, Any]] = None
    notes: List[str] = field(default_factory=list)


def evaluate_fast_poll(
    prev_state: Dict[str, Any],
    parsed_status: Optional[Dict[str, Any]],
    status_act_missing: bool = False,
    ftp_error: str = "",
    status_retr_error: str = "",
    idle_confirm_polls: int = 2,
    failure_threshold_polls: int = 3,
) -> MachineDecision:
    """
    Pure state machine transition function for a P1 fast STATUS.ACT poll.
    Returns exact next state, debounce counters, finalize job trigger, and DB sync directive.
    """
    prev_life = str(prev_state.get("lifecycle_state") or "IDLE").upper()
    prev_bno = clean_batch_token(prev_state.get("active_batch_no"))
    prev_bref = clean_batch_token(prev_state.get("active_batch_ref"))
    prev_prog_no = int(prev_state.get("prog_no") or 0)
    prev_idle = int(prev_state.get("idle_streak") or 0)
    prev_fail = int(prev_state.get("fail_streak") or 0)

    def _finalize_payload(reason: str) -> Optional[Dict[str, Any]]:
        if not prev_bno and not prev_bref:
            return None
        return {
            "batch_no": prev_bno or prev_bref,
            "batch_ref": prev_bref,
            "prog_no": prev_prog_no,
            "reason": reason,
        }

    # Case 1: STATUS.ACT read successfully
    if parsed_status is not None:
        raw_cur = parsed_status.get("current_batch") or ""
        b_ref = clean_batch_token(parsed_status.get("batch_ref") or ("" if raw_cur == "UNKNOWN" else raw_cur))
        b_no = clean_batch_token(parsed_status.get("batch_no") or b_ref)
        prog_no = int(parsed_status.get("prog_no") or 0) if str(parsed_status.get("prog_no") or "").isdigit() else 0
        is_end = bool(parsed_status.get("is_program_end"))
        is_run = bool(parsed_status.get("is_running"))
        is_pause = bool(parsed_status.get("is_paused"))
        m_state = str(parsed_status.get("status") or "RUNNING").upper()

        # 1A: STATUS.ACT explicitly signals Program End
        if is_end:
            fin_job = None
            target_bno = b_no or prev_bno
            target_bref = b_ref or prev_bref
            if (prev_life in ("RUNNING", "PAUSED") and (prev_bno or prev_bref)) or (target_bno or target_bref):
                if prev_life != "COMPLETED" or (target_bno != prev_bno or target_bref != prev_bref):
                    fin_job = {
                        "batch_no": target_bno or target_bref,
                        "batch_ref": target_bref,
                        "prog_no": prog_no or prev_prog_no,
                        "reason": "PROGRAM_END",
                    }
            return MachineDecision(
                next_lifecycle_state="COMPLETED",
                active_batch_no=target_bno,
                active_batch_ref=target_bref,
                idle_streak=0,
                fail_streak=0,
                ftp_status="OK",
                failure_category="OK",
                publish_status=True,
                enqueue_finalize=fin_job,
                sync_db_record={
                    "ftp_status": "OK",
                    "status_act_readable": True,
                    "batch_ref": target_bref,
                    "batch_no": target_bno,
                    "prog_no": prog_no or prev_prog_no,
                    "m_state": "IDLE",
                    "is_running": 0,
                    "is_paused": 0,
                    "is_program_end": 1,
                },
                notes=["program_end"],
            )

        # 1B: STATUS.ACT present but batch empty / placeholder '000000' -> debounced IDLE
        if not b_no and not b_ref:
            new_idle = prev_idle + 1
            if prev_life in ("RUNNING", "PAUSED") and new_idle < max(1, idle_confirm_polls):
                return MachineDecision(
                    next_lifecycle_state=prev_life,
                    active_batch_no=prev_bno,
                    active_batch_ref=prev_bref,
                    idle_streak=new_idle,
                    fail_streak=0,
                    ftp_status="OK",
                    failure_category="OK",
                    publish_status=False,
                    notes=[f"debounce_empty_status_{new_idle}/{idle_confirm_polls}"],
                )
            fin_job = _finalize_payload("CONFIRMED_IDLE") if prev_life in ("RUNNING", "PAUSED") else None
            return MachineDecision(
                next_lifecycle_state="IDLE",
                active_batch_no="",
                active_batch_ref="",
                idle_streak=new_idle,
                fail_streak=0,
                ftp_status="IDLE",
                failure_category="NO_ACTIVE_BATCH",
                publish_status=True,
                enqueue_finalize=fin_job,
                sync_db_record={
                    "ftp_status": "IDLE",
                    "status_act_readable": True,
                    "batch_ref": "",
                    "batch_no": "",
                    "prog_no": 0,
                    "m_state": "IDLE",
                    "is_running": 0,
                    "is_paused": 0,
                    "is_program_end": 0,
                },
                notes=["confirmed_empty_idle"],
            )

        # 1C: Active batch running / paused / online
        next_life = "PAUSED" if (is_pause or m_state == "PAUSED") else "RUNNING"
        same_batch = False
        if prev_bno or prev_bref:
            if (b_ref and prev_bref and b_ref == prev_bref) or (b_no and prev_bno and b_no.upper() == prev_bno.upper()):
                same_batch = True
        is_new_batch = not same_batch and (prev_life != next_life or bool(prev_bno or prev_bref))
        # Also treat transition from IDLE/COMPLETED to a new batch as new
        if not prev_bno and not prev_bref:
            is_new_batch = True
        elif prev_life == "IDLE" and not same_batch:
            is_new_batch = True

        fin_job = None
        if prev_life in ("RUNNING", "PAUSED") and (prev_bno or prev_bref) and not same_batch:
            fin_job = _finalize_payload("BATCH_REPLACED")

        return MachineDecision(
            next_lifecycle_state=next_life,
            active_batch_no=b_no,
            active_batch_ref=b_ref,
            idle_streak=0,
            fail_streak=0,
            ftp_status="OK",
            failure_category="OK",
            publish_status=True,
            is_new_batch=is_new_batch,
            needs_heavy_now=is_new_batch or (prev_life == "COMPLETED" and same_batch),
            enqueue_finalize=fin_job,
            sync_db_record={
                "ftp_status": "OK",
                "status_act_readable": True,
                "batch_ref": b_ref,
                "batch_no": b_no,
                "prog_no": prog_no,
                "m_state": next_life,
                "is_running": 1 if (is_run or next_life == "RUNNING") else 0,
                "is_paused": 1 if next_life == "PAUSED" else 0,
                "is_program_end": 0,
            },
            notes=["self_heal_running" if (prev_life == "COMPLETED" and same_batch) else "active_batch"],
        )

    # Case 2: STATUS.ACT missing (HTTP/FTP 550) -> debounce IDLE!
    if status_act_missing:
        new_idle = prev_idle + 1
        if prev_life in ("RUNNING", "PAUSED") and new_idle < max(1, idle_confirm_polls):
            return MachineDecision(
                next_lifecycle_state=prev_life,
                active_batch_no=prev_bno,
                active_batch_ref=prev_bref,
                idle_streak=new_idle,
                fail_streak=0,
                ftp_status="RETRYING",
                failure_category="IDLE_DEBOUNCING",
                publish_status=False,
                notes=[f"debounce_550_{new_idle}/{idle_confirm_polls}"],
            )
        fin_job = _finalize_payload("CONFIRMED_IDLE") if prev_life in ("RUNNING", "PAUSED") else None
        return MachineDecision(
            next_lifecycle_state="IDLE",
            active_batch_no="",
            active_batch_ref="",
            idle_streak=new_idle,
            fail_streak=0,
            ftp_status="IDLE",
            failure_category="NO_ACTIVE_BATCH",
            publish_status=True,
            enqueue_finalize=fin_job,
            sync_db_record={
                "ftp_status": "IDLE",
                "status_act_readable": False,
                "batch_ref": "",
                "batch_no": "",
                "prog_no": 0,
                "m_state": "IDLE",
                "is_running": 0,
                "is_paused": 0,
                "is_program_end": 0,
            },
            notes=["confirmed_550_idle"],
        )

    # Case 3: FTP connection/read error -> debounce failures before declaring unreachable
    new_fail = prev_fail + 1
    low_err = (ftp_error or status_retr_error or "").lower()
    if "429" in low_err:
        fail_cat = "FTP_429_TOO_MANY_CONN"
    elif "421" in low_err or "backoff" in low_err or "cool-down" in low_err or "too many" in low_err:
        fail_cat = "FTP_421_TOO_MANY_CONN"
    elif "530" in low_err or "login" in low_err:
        fail_cat = "FTP_LOGIN_FAILED"
    elif "refused" in low_err:
        fail_cat = "FTP_REFUSED"
    elif "timed out" in low_err or "timeout" in low_err or "deadline" in low_err:
        fail_cat = "FTP_TIMEOUT"
    elif status_retr_error and not ftp_error:
        fail_cat = "STATUS_ACT_NOT_FOUND"
    else:
        fail_cat = "FTP_ERROR"

    if new_fail < max(1, failure_threshold_polls):
        return MachineDecision(
            next_lifecycle_state=prev_life,
            active_batch_no=prev_bno,
            active_batch_ref=prev_bref,
            idle_streak=prev_idle,
            fail_streak=new_fail,
            ftp_status="RETRYING",
            failure_category=fail_cat,
            publish_status=False,
            publish_fallback_unreachable=False,
            notes=[f"retry_{new_fail}/{failure_threshold_polls}"],
        )

    return MachineDecision(
        next_lifecycle_state=prev_life,
        active_batch_no=prev_bno,
        active_batch_ref=prev_bref,
        idle_streak=prev_idle,
        fail_streak=new_fail,
        ftp_status="FAILED" if ftp_error else "PARTIAL",
        failure_category=fail_cat,
        publish_status=False,
        publish_fallback_unreachable=True,
        notes=[f"threshold_reached_{new_fail}"],
    )


def ensure_lifecycle_columns(cur) -> None:
    """Safely adds started_at, completed_at, updated_at columns if missing (PostgreSQL)."""
    stmts = [
        "ALTER TABLE batch_headers ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ;",
        "ALTER TABLE batch_headers ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ;",
        "ALTER TABLE batch_headers ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ;",
        "ALTER TABLE machine_queues ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ;",
        "ALTER TABLE machine_queues ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ;",
    ]
    for q in stmts:
        try:
            cur.execute(q)
        except Exception:
            pass


def reconcile_batch_lifecycle(cur, results: List[Dict[str, Any]], now_utc: Optional[datetime] = None) -> None:
    """
    Reconciles batch_headers and machine_queues strictly based on debounced STATUS.ACT decisions.
    - Supports self-healing COMPLETED -> RUNNING when STATUS.ACT proves the SAME batch is still active.
    - Matches by batch_ref_no first, then (machine_no, normalized batch_no) including DA01/M_95 aliases.
    - Auto-inserts missing HMI-initiated batches into BOTH batch_headers and machine_queues.
    - Never touches batches when ftp_status is RETRYING / FAILED / PARTIAL.
    """
    ts = now_utc or datetime.now(timezone.utc)

    for r in results:
        m_no = str(r.get("machine_no") or "").strip().upper()
        if not m_no:
            continue

        ftp_status = str(r.get("ftp_status") or "").strip().upper()
        # Never mutate batch status on transient/failed FTP polls
        if ftp_status in ("RETRYING", "FAILED", "PARTIAL", ""):
            continue

        has_status_act = bool(r.get("status_act_readable", False))
        is_idle = ftp_status == "IDLE"
        is_program_end = bool(r.get("is_program_end"))
        is_running = bool(r.get("is_running"))
        is_paused = bool(r.get("is_paused"))
        m_state = str(r.get("m_state") or "").strip().upper()
        prog_no = int(r.get("prog_no") or 1) if str(r.get("prog_no") or "").isdigit() else 1

        b_ref = clean_batch_token(r.get("batch_ref"))
        b_no = clean_batch_token(r.get("batch_no"))
        aliases = machine_aliases(m_no)

        # Confirmed IDLE or Program End
        if is_idle or (has_status_act and (is_program_end or (not b_ref and not b_no))):
            cur.execute(
                """
                UPDATE batch_headers
                SET status = 'COMPLETED', completed_at = COALESCE(completed_at, %s), updated_at = %s
                WHERE UPPER(machine_no) = ANY(%s) AND UPPER(status) = 'RUNNING';
                """,
                (ts, ts, aliases),
            )
            cur.execute(
                """
                UPDATE machine_queues
                SET status = 'COMPLETED', completed_at = COALESCE(completed_at, %s), updated_at = %s
                WHERE UPPER(machine_no) = ANY(%s) AND UPPER(status) = 'RUNNING';
                """,
                (ts, ts, aliases),
            )
            if is_program_end and (b_ref or b_no):
                if b_ref:
                    cur.execute(
                        """
                        UPDATE batch_headers
                        SET status = 'COMPLETED', completed_at = COALESCE(completed_at, %s), updated_at = %s
                        WHERE batch_ref_no = %s AND UPPER(status) IN ('QUEUED', 'RUNNING', 'WAITING_LA');
                        """,
                        (ts, ts, b_ref),
                    )
                    cur.execute(
                        """
                        UPDATE machine_queues
                        SET status = 'COMPLETED', completed_at = COALESCE(completed_at, %s), updated_at = %s
                        WHERE batch_ref_no = %s AND UPPER(status) IN ('QUEUED', 'RUNNING', 'WAITING_LA');
                        """,
                        (ts, ts, b_ref),
                    )
                if b_no:
                    cur.execute(
                        """
                        UPDATE batch_headers
                        SET status = 'COMPLETED', completed_at = COALESCE(completed_at, %s), updated_at = %s
                        WHERE UPPER(machine_no) = ANY(%s)
                          AND UPPER(REPLACE(batch_no, 'LOT-', '')) = %s
                          AND UPPER(status) IN ('QUEUED', 'RUNNING', 'WAITING_LA');
                        """,
                        (ts, ts, aliases, b_no.upper()),
                    )
                    cur.execute(
                        """
                        UPDATE machine_queues
                        SET status = 'COMPLETED', completed_at = COALESCE(completed_at, %s), updated_at = %s
                        WHERE UPPER(machine_no) = ANY(%s)
                          AND UPPER(REPLACE(batch_no, 'LOT-', '')) = %s
                          AND UPPER(status) IN ('QUEUED', 'RUNNING', 'WAITING_LA');
                        """,
                        (ts, ts, aliases, b_no.upper()),
                    )
            continue

        # Active RUNNING / PAUSED batch
        if has_status_act and (b_ref or b_no) and not is_program_end and (is_running or is_paused or m_state in ("RUNNING", "PAUSED")):
            active_id = None
            active_ref = None
            active_status = None

            if b_ref:
                cur.execute(
                    "SELECT id, batch_ref_no, UPPER(status) FROM batch_headers WHERE batch_ref_no = %s LIMIT 1;",
                    (b_ref,),
                )
                row = cur.fetchone()
                if row:
                    active_id, active_ref, active_status = row[0], row[1], row[2]

            if active_id is None and b_no:
                cur.execute(
                    """
                    SELECT id, batch_ref_no, UPPER(status)
                    FROM batch_headers
                    WHERE UPPER(machine_no) = ANY(%s)
                      AND UPPER(REPLACE(batch_no, 'LOT-', '')) = %s
                    ORDER BY CASE WHEN UPPER(status) IN ('RUNNING', 'QUEUED', 'PLANNING') THEN 0 ELSE 1 END, id DESC
                    LIMIT 1;
                    """,
                    (aliases, b_no.upper()),
                )
                row = cur.fetchone()
                if row:
                    active_id, active_ref, active_status = row[0], row[1], row[2]

            if active_id is not None:
                # Promote PLANNING/QUEUED/WAITING_LA -> RUNNING, AND self-heal COMPLETED -> RUNNING
                cur.execute(
                    """
                    UPDATE batch_headers
                    SET status = 'RUNNING',
                        started_at = COALESCE(started_at, %s),
                        completed_at = NULL,
                        updated_at = %s
                    WHERE id = %s AND UPPER(status) IN ('PLANNING', 'QUEUED', 'WAITING_LA', 'COMPLETED');
                    """,
                    (ts, ts, active_id),
                )
                if active_ref:
                    cur.execute(
                        """
                        UPDATE machine_queues
                        SET status = 'RUNNING',
                            started_at = COALESCE(started_at, %s),
                            completed_at = NULL,
                            updated_at = %s
                        WHERE batch_ref_no = %s AND UPPER(status) IN ('PLANNING', 'QUEUED', 'WAITING_LA', 'COMPLETED');
                        """,
                        (ts, ts, active_ref),
                    )
                # Close any other RUNNING batch on the same machine
                cur.execute(
                    """
                    UPDATE batch_headers
                    SET status = 'COMPLETED',
                        completed_at = COALESCE(completed_at, %s),
                        updated_at = %s
                    WHERE UPPER(machine_no) = ANY(%s) AND UPPER(status) = 'RUNNING' AND id <> %s;
                    """,
                    (ts, ts, aliases, active_id),
                )
                if active_ref:
                    cur.execute(
                        """
                        UPDATE machine_queues
                        SET status = 'COMPLETED',
                            completed_at = COALESCE(completed_at, %s),
                            updated_at = %s
                        WHERE UPPER(machine_no) = ANY(%s) AND UPPER(status) = 'RUNNING' AND batch_ref_no <> %s;
                        """,
                        (ts, ts, aliases, active_ref),
                    )
            else:
                # Auto-register batch initiated directly on HMI into BOTH tables
                ins_ref = b_ref or b_no
                ins_no = b_no or b_ref
                recipe_name = f"Program {prog_no}"
                cur.execute(
                    """
                    INSERT INTO batch_headers (
                        batch_ref_no, batch_no, machine_no, program_no, recipe_name,
                        status, fabric_weight_kg, liquor_ratio, customer, started_at, updated_at
                    )
                    VALUES (
                        %s, %s, %s, %s, %s,
                        'RUNNING',
                        COALESCE((SELECT capacity_kg FROM machines WHERE machine_no = %s), 350.0),
                        COALESCE((SELECT default_liquor_ratio FROM machines WHERE machine_no = %s), 8.0),
                        'PT. SMM JETFLOW', %s, %s
                    )
                    ON CONFLICT (batch_ref_no) DO UPDATE SET
                        status = 'RUNNING',
                        completed_at = NULL,
                        started_at = COALESCE(batch_headers.started_at, EXCLUDED.started_at),
                        updated_at = EXCLUDED.updated_at
                    RETURNING id, batch_ref_no;
                    """,
                    (ins_ref, ins_no, m_no, prog_no, recipe_name, m_no, m_no, ts, ts),
                )
                ins_row = cur.fetchone()
                new_id = ins_row[0] if ins_row else None
                new_ref = ins_row[1] if ins_row else ins_ref

                cur.execute(
                    """
                    INSERT INTO machine_queues (
                        machine_no, batch_ref_no, batch_no, program_no, recipe_name,
                        position, status, started_at, updated_at
                    )
                    VALUES (%s, %s, %s, %s, %s, 1, 'RUNNING', %s, %s)
                    ON CONFLICT (machine_no, batch_ref_no) DO UPDATE SET
                        status = 'RUNNING',
                        completed_at = NULL,
                        started_at = COALESCE(machine_queues.started_at, EXCLUDED.started_at),
                        updated_at = EXCLUDED.updated_at;
                    """,
                    (m_no, new_ref, ins_no, prog_no, recipe_name, ts, ts),
                )

                if new_id is not None:
                    cur.execute(
                        """
                        UPDATE batch_headers
                        SET status = 'COMPLETED',
                            completed_at = COALESCE(completed_at, %s),
                            updated_at = %s
                        WHERE UPPER(machine_no) = ANY(%s) AND UPPER(status) = 'RUNNING' AND id <> %s;
                        """,
                        (ts, ts, aliases, new_id),
                    )
                cur.execute(
                    """
                    UPDATE machine_queues
                    SET status = 'COMPLETED',
                        completed_at = COALESCE(completed_at, %s),
                        updated_at = %s
                    WHERE UPPER(machine_no) = ANY(%s) AND UPPER(status) = 'RUNNING' AND batch_ref_no <> %s;
                    """,
                    (ts, ts, aliases, new_ref),
                )
