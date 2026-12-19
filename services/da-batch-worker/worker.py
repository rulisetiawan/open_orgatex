"""
DA-Batch-Worker (24x7 Resilient Multi-Queue Background Ingestion Daemon)

Architecture (v2.0):
- 3-Lane Priority Work Queue (PriorityMachineQueue):
  * P0 FINALIZE   : Pull final PR<old_batch>.LOG & close completed/replaced batches (SQLite durable)
  * P1 FAST       : Lightweight STATUS.ACT (+ ALARM.ACT when flagged) every ~15s (fair-ordered)
  * P2 HEAVY      : PR<batch>.LOG, ALARMS.LOG, EVENTS.LOG every ~60s with FTP SIZE check (delta only)
- Hard-Deadline FTP Transport (DeadlineFTP + HostLeaseManager):
  * Bounds BOTH control and PASV data sockets so Windows CE hangs never stall workers or lock IPs.
- Debounced Batch Lifecycle State Machine + Durable SQLite WAL Outbox:
  * Prevents premature COMPLETED on single 550 glitches (2x confirmation).
  * Prevents premature INCOMPLETE on transient FTP jitter (3x retry threshold).
  * Self-heals COMPLETED -> RUNNING when STATUS.ACT confirms batch is still active.
  * Guarantees ordered per-machine EMQX delivery via local outbox retry.
"""

import json
import logging
import os
import re
import signal
import socket
import struct
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple

import paho.mqtt.client as mqtt
import psycopg2
import yaml

from ftp_transport import (
    fetch_fast_status,
    fetch_logs_if_grown,
    fetch_recipe_prg,
    unique_batch_candidates,
)
from lifecycle_engine import (
    clean_batch_token,
    ensure_lifecycle_columns,
    evaluate_fast_poll,
    reconcile_batch_lifecycle,
)
from queue_scheduler import (
    PRIORITY_FAST,
    PRIORITY_FINALIZE,
    PRIORITY_HEAVY,
    PriorityMachineQueue,
    ScheduledTask,
)
from reader import SetexFolderReader
from state_store import StateStore

# Setup Logging
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    handlers=[logging.StreamHandler(sys.stdout)],
)
logger = logging.getLogger("da-batch-worker")

# Load Configuration
CONFIG_PATH = os.getenv("CONFIG_PATH", "")
if not CONFIG_PATH or not os.path.isfile(CONFIG_PATH):
    _local_cfg = os.path.join(os.path.dirname(__file__), "config.yaml")
    CONFIG_PATH = _local_cfg if os.path.isfile(_local_cfg) else "config.yaml"

try:
    with open(CONFIG_PATH, "r", encoding="utf-8") as f:
        CFG = yaml.safe_load(f) or {}
except Exception as e:
    logger.warning(f"Could not load {CONFIG_PATH}, using defaults: {e}")
    CFG = {}

WORKER_CFG = CFG.get("worker") or {}
EMQX_CFG = CFG.get("emqx") or {}
DB_CFG = CFG.get("database") or {}

EMQX_HOST = os.getenv("EMQX_HOST", EMQX_CFG.get("host", "192.168.100.30"))
EMQX_PORT = int(os.getenv("EMQX_PORT", EMQX_CFG.get("port", 1883)))
EMQX_USER = os.getenv("EMQX_USER", EMQX_CFG.get("username", "admin"))
EMQX_PASS = os.getenv("EMQX_PASS", EMQX_CFG.get("password", "sensorSMM!"))

FAST_POLL_INTERVAL = float(os.getenv("FAST_POLL_INTERVAL_SEC", WORKER_CFG.get("fast_poll_interval_sec", 15)))
HEAVY_POLL_INTERVAL = float(os.getenv("HEAVY_POLL_INTERVAL_SEC", WORKER_CFG.get("heavy_poll_interval_sec", WORKER_CFG.get("poll_interval_sec", 60))))
MACHINE_REFRESH_INTERVAL = float(os.getenv("MACHINE_REFRESH_INTERVAL_SEC", WORKER_CFG.get("machine_refresh_interval_sec", 60)))
MAX_WORKERS = int(os.getenv("MAX_WORKERS", WORKER_CFG.get("max_workers", 8)))
SOCKET_TIMEOUT = float(os.getenv("SOCKET_TIMEOUT_SEC", WORKER_CFG.get("ftp_connect_timeout_sec", WORKER_CFG.get("socket_timeout_sec", 2.0))))
FTP_READ_TIMEOUT = float(os.getenv("FTP_READ_TIMEOUT_SEC", WORKER_CFG.get("ftp_read_timeout_sec", 4.5)))
FTP_HARD_DEADLINE = float(os.getenv("FTP_HARD_DEADLINE_SEC", WORKER_CFG.get("ftp_hard_deadline_sec", 15.0)))
IDLE_CONFIRM_POLLS = int(os.getenv("IDLE_CONFIRM_POLLS", WORKER_CFG.get("idle_confirm_polls", 2)))
FAILURE_THRESHOLD_POLLS = int(os.getenv("FAILURE_THRESHOLD_POLLS", WORKER_CFG.get("failure_threshold_polls", 3)))
STATE_DB_PATH = os.getenv("STATE_DB_PATH", WORKER_CFG.get("state_db_path", os.path.join(os.path.dirname(__file__), "data", "worker_state.db")))

DB_URL = os.getenv("DATABASE_URL", DB_CFG.get("url", ""))
SCADA_DB_URL = os.getenv(
    "SCADA_DATABASE_URL",
    re.sub(r"/pt_smm_jetflow(\?|$)", r"/pt_smm_scada\1", DB_URL) if DB_URL else "",
)

# Global Runtime State
_running = True
_mqtt_client: Optional[mqtt.Client] = None
_mqtt_connected = False
_WIB_TZ = timezone(timedelta(hours=7))

_LAST_STATUS_ACT_STATE: Dict[str, Dict[str, Any]] = {}
_LAST_STATUS_ACT_LOCK = threading.Lock()
_PRG_MEM_CACHE: Dict[str, Tuple[str, bytes]] = {}
_PRG_CACHE_LOCK = threading.Lock()

_SCHEMA_ENSURED = False
_SCHEMA_LOCK = threading.Lock()

_MACHINE_CACHE: Dict[str, Dict[str, Any]] = {}
_MACHINE_CACHE_LOCK = threading.Lock()

_STATE_STORE: Optional[StateStore] = None
_QUEUE = PriorityMachineQueue()
_OUTBOX_WAKE = threading.Event()


def _get_state_store() -> StateStore:
    global _STATE_STORE
    if _STATE_STORE is None:
        _STATE_STORE = StateStore(STATE_DB_PATH)
    return _STATE_STORE


def _db_connect(dsn: str, connect_timeout: int = 3, statement_timeout_ms: int = 8000):
    """Connects to PostgreSQL with bounded connect and statement timeouts."""
    return psycopg2.connect(dsn, connect_timeout=connect_timeout, options=f"-c statement_timeout={statement_timeout_ms}")


def _ensure_db_schema_once(conn) -> None:
    global _SCHEMA_ENSURED
    if _SCHEMA_ENSURED:
        return
    with _SCHEMA_LOCK:
        if _SCHEMA_ENSURED:
            return
        with conn.cursor() as cur:
            cur.execute("""
                CREATE TABLE IF NOT EXISTS machine_ftp_status (
                    machine_no VARCHAR(50) PRIMARY KEY,
                    ip_address VARCHAR(50),
                    ftp_port INTEGER DEFAULT 21,
                    can_read_ftp BOOLEAN DEFAULT FALSE,
                    ftp_status VARCHAR(20) DEFAULT 'FAILED',
                    failure_category VARCHAR(50) DEFAULT 'UNKNOWN',
                    error_detail TEXT,
                    status_act_readable BOOLEAN DEFAULT FALSE,
                    active_batch VARCHAR(50),
                    current_step INTEGER,
                    curve_points INTEGER DEFAULT 0,
                    latency_ms DOUBLE PRECISION DEFAULT 0,
                    consecutive_failures INTEGER DEFAULT 0,
                    last_checked_at TIMESTAMPTZ,
                    last_success_at TIMESTAMPTZ,
                    worker_name VARCHAR(100)
                );
            """)
            ensure_lifecycle_columns(cur)
        conn.commit()
        _SCHEMA_ENSURED = True


def _ensure_mqtt_client() -> Optional[mqtt.Client]:
    global _mqtt_client
    if _mqtt_client is None:
        return init_mqtt()
    return _mqtt_client


def init_mqtt() -> Optional[mqtt.Client]:
    """Initializes persistent MQTT client connected to EMQX."""
    global _mqtt_client, _mqtt_connected
    client_id = f"da_batch_worker_{os.getpid()}"
    client = mqtt.Client(client_id=client_id, clean_session=True)
    if EMQX_USER:
        client.username_pw_set(EMQX_USER, EMQX_PASS)

    def on_connect(c, userdata, flags, rc):
        global _mqtt_connected
        if rc == 0:
            _mqtt_connected = True
            logger.info(f"Connected to EMQX broker at {EMQX_HOST}:{EMQX_PORT} (ClientID={client_id})")
            _OUTBOX_WAKE.set()
        else:
            _mqtt_connected = False
            logger.warning(f"EMQX connect failed with rc={rc}")

    def on_disconnect(c, userdata, rc):
        global _mqtt_connected
        _mqtt_connected = False
        logger.debug(f"Disconnected from EMQX broker (rc={rc})")

    client.on_connect = on_connect
    client.on_disconnect = on_disconnect

    try:
        client.connect_async(EMQX_HOST, EMQX_PORT, keepalive=30)
        client.loop_start()
        _mqtt_client = client
        return client
    except Exception as e:
        logger.error(f"Failed to connect to EMQX broker: {e}")
        return None


def publish_durable(machine_no: str, topic: str, payload: Dict[str, Any], qos: int = 1, retain: bool = False) -> bool:
    """
    Publishes message to EMQX if connected; otherwise persists in SQLite outbox_queue
    so no batch status transition, program recipe, or final curve is ever lost.
    """
    store = _get_state_store()
    # If there are already queued messages for outbox drain, preserve ordering by appending
    if _mqtt_connected and _mqtt_client is not None and store.count_outbox_pending() == 0:
        try:
            raw = json.dumps(payload, ensure_ascii=False)
            info = _mqtt_client.publish(topic, raw, qos=qos, retain=retain)
            if info.rc == mqtt.MQTT_ERR_SUCCESS:
                return True
        except Exception as e:
            logger.debug(f"[{machine_no}] Direct MQTT publish failed, queuing in outbox: {e}")

    store.enqueue_outbox(machine_no=machine_no, topic=topic, payload=payload, qos=qos, retain=retain)
    _OUTBOX_WAKE.set()
    return False


def drain_outbox_once(limit: int = 50) -> int:
    """Drains pending MQTT outbox items in strict seq_id order when EMQX is connected."""
    if not _mqtt_connected or _mqtt_client is None:
        return 0
    store = _get_state_store()
    items = store.fetch_due_outbox(limit=limit)
    sent = 0
    for item in items:
        if not _mqtt_connected:
            break
        seq_id = int(item["seq_id"])
        try:
            info = _mqtt_client.publish(
                item["topic"],
                item["payload_json"],
                qos=int(item.get("qos", 1)),
                retain=bool(item.get("retain", 0)),
            )
            if info.rc == mqtt.MQTT_ERR_SUCCESS:
                store.delete_outbox_item(seq_id)
                sent += 1
            else:
                store.bump_outbox_retry(seq_id, delay_sec=3.0)
                break
        except Exception:
            store.bump_outbox_retry(seq_id, delay_sec=5.0)
            break
    return sent


def resolve_asset_id(machine_no: str) -> str:
    """Standardizes asset code (e.g. 10B -> JF-LB-10, 10C -> JF-LC-10, 1A -> JF-LA-01)."""
    clean = (machine_no or "").strip().upper()
    digits = re.sub(r"[^0-9]", "", clean)
    letters = re.sub(r"[^A-Z]", "", clean)
    if digits:
        line = letters if len(letters) == 1 else "B"
        return f"JF-L{line}-{int(digits):02d}"
    return f"JF-LB-{clean}"


def build_scada_program_steps(raw_steps: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Converts parsed PRG steps into the JSON format expected by pt_smm_scada Tabel proses."""
    out = []
    for st in raw_steps:
        slots = []
        temp_sv = None
        for sub in st.get("sub_steps") or []:
            params_out = []
            for p in sub.get("params") or []:
                p_name = str(p.get("name") or "")
                p_val = p.get("value")
                p_unit = str(p.get("unit") or "").strip()
                p_fmt = str(p.get("formatted") or "").strip()
                val_str = p_fmt if p_fmt else (f"{p_val} {p_unit}".strip() if p_val is not None else "")
                params_out.append({"name": p_name, "value": val_str})
                if temp_sv is None and not bool(sub.get("is_sub")) and (
                    "temperature ma" in p_name.lower() or "suhu" in p_name.lower() or "°c" in p_unit.lower()
                ):
                    try:
                        fv = float(p_val)
                        if fv > 0:
                            temp_sv = int(fv) if fv.is_integer() else fv
                    except Exception:
                        pass
            slots.append({
                "func": sub.get("func_name") or sub.get("name") or "",
                "main": not bool(sub.get("is_sub")),
                "slot": int(sub.get("line") or 1),
                "params": params_out,
                "func_id": int(sub.get("func_id") or 0),
                "resource": sub.get("resource_name") or "main tank",
            })
        out.append({
            "no": int(st.get("no") or 0),
            "sv": temp_sv,
            "min": int(st.get("set_time") or 0),
            "step": st.get("name") or "",
            "slots": slots,
            "comment": st.get("comment") or None,
            "func_id": int(st.get("func_id") or 0),
            "hold_min": int(st.get("hold_time") or 0),
            "protect_min": int(st.get("protect_time") or 0),
        })
    return out


def load_program_from_db(
    machine_no: str,
    prog_no: int = 0,
    program_name: str = "",
    program_code: str = "",
) -> Optional[Dict[str, Any]]:
    """
    Looks up program & steps in PostgreSQL (program_components + steps + step_functions + step_function_parameters).
    Returns SCADA-ready program dict if found with steps, else None.
    """
    if not DB_URL:
        return None
    clean_m = (machine_no or "").strip().upper().replace("MESIN_", "")
    clean_name = (program_name or "").strip().upper()
    clean_code = (program_code or "").strip().upper()
    if not prog_no and not clean_name and not clean_code:
        return None

    conn = None
    try:
        conn = _db_connect(DB_URL, connect_timeout=3)
        cur = conn.cursor()

        row = None
        if prog_no and prog_no > 0:
            cur.execute("""
                SELECT pc.id, pc.number, pc.name
                FROM program_components pc
                WHERE pc.level = 1
                  AND UPPER(COALESCE(pc.machine_code, '')) = %s
                  AND pc.number = %s
                  AND EXISTS (SELECT 1 FROM steps s WHERE s.parent_component_id = pc.id)
                ORDER BY pc.modification_time DESC NULLS LAST, pc.id DESC
                LIMIT 1
            """, (clean_m, str(prog_no)))
            cand = cur.fetchone()
            if cand and clean_name:
                cand_name = (cand[2] or "").strip().upper()
                if cand_name and not (cand_name.startswith(clean_name) or clean_name.startswith(cand_name)):
                    cand = None
            row = cand

        if not row and clean_name:
            cur.execute("""
                SELECT pc.id, pc.number, pc.name
                FROM program_components pc
                WHERE pc.level = 1
                  AND UPPER(COALESCE(pc.machine_code, '')) = %s
                  AND UPPER(TRIM(pc.name)) = %s
                  AND EXISTS (SELECT 1 FROM steps s WHERE s.parent_component_id = pc.id)
                ORDER BY pc.modification_time DESC NULLS LAST, pc.id DESC
                LIMIT 1
            """, (clean_m, clean_name))
            row = cur.fetchone()

        if not row:
            return None

        pc_id, db_prog_no, db_prog_name = row[0], str(row[1] or ""), str(row[2] or "")

        cur.execute("""
            SELECT s.id, s.position, s.label, s.summary_temp, s.summary_time_min,
                   sf.id, sf.resource_number, sf.function_number, sf.function_name, sf.comment,
                   sfp.function_parameter_number, sfp.value
            FROM steps s
            LEFT JOIN step_functions sf ON sf.step_id = s.id
            LEFT JOIN step_function_parameters sfp ON sfp.step_function_id = sf.id
            WHERE s.parent_component_id = %s
            ORDER BY s.position ASC, sf.resource_number ASC, sf.id ASC, sfp.function_parameter_number ASC
        """, (pc_id,))
        rows = cur.fetchall()
        if not rows:
            return None

        if SetexFolderReader._PARAMETERS_CATALOG is None:
            SetexFolderReader.get_function_catalog()
        m_cat = SetexFolderReader.load_machine_catalog(clean_m) or {}
        func_cat = m_cat.get("functions") or SetexFolderReader._FUNCTION_CATALOG or {}
        res_cat = m_cat.get("resources") or SetexFolderReader._RESOURCES_CATALOG or {}
        param_cat = SetexFolderReader._PARAMETERS_CATALOG or {}

        steps_by_pos: Dict[int, Dict[str, Any]] = {}
        for r in rows:
            s_id, pos, s_label, s_temp, s_time, sf_id, res_no, fn_no, fn_name, fn_comment, p_num, p_val = r
            pos_int = int(pos or 0)
            st = steps_by_pos.setdefault(pos_int, {
                "no": pos_int,
                "label": (s_label or "").strip(),
                "summary_temp": float(s_temp) if s_temp is not None else None,
                "summary_time_min": float(s_time) if s_time is not None else 0.0,
                "funcs": {},
            })
            if sf_id is not None:
                f_obj = st["funcs"].setdefault(sf_id, {
                    "slot": int(res_no or 1),
                    "func_id": int(fn_no or 0),
                    "func_name": (fn_name or "").strip(),
                    "comment": (fn_comment or "").strip(),
                    "params": [],
                })
                if p_num is not None:
                    f_obj["params"].append((int(p_num), float(p_val) if p_val is not None else 0.0))

        scada_steps = []
        for pos_int in sorted(steps_by_pos.keys()):
            st = steps_by_pos[pos_int]
            slots = []
            main_step_name = f"Step #{pos_int}"
            main_func_id = 0
            temp_sv = st["summary_temp"]
            step_min = int(round(st["summary_time_min"])) if st["summary_time_min"] else 0

            for f_obj in sorted(st["funcs"].values(), key=lambda x: x["slot"]):
                fid = f_obj["func_id"]
                slot_no = f_obj["slot"]
                f_meta = func_cat.get(str(fid), {})
                f_display = f_obj["func_name"] or f_meta.get("name") or SetexFolderReader.FALLBACK_FUNCTION_NAMES.get(fid) or f"Func {fid}"
                res_info = res_cat.get(str(slot_no), {})
                res_name = res_info.get("name") or ("main tank" if slot_no == 1 else f"Resource {slot_no}")

                param_defs = f_meta.get("parameters") or []
                params_out = []
                for idx_p, (p_num, p_val) in enumerate(sorted(f_obj["params"], key=lambda x: x[0])):
                    p_def = param_defs[idx_p] if idx_p < len(param_defs) else {}
                    p_id_meta = p_def.get("definition_id") if p_def.get("definition_id") is not None else p_def.get("id")
                    p_cat_info = param_cat.get(str(p_id_meta), {}) if p_id_meta is not None else {}
                    p_name = p_def.get("name") or p_cat_info.get("name") or f"P{p_num}"
                    p_unit = (p_def.get("unit") or p_cat_info.get("unit") or "").strip()
                    if p_val == 0 and not p_def:
                        continue
                    v_clean = int(p_val) if float(p_val).is_integer() else round(p_val, 2)
                    val_str = f"{v_clean} {p_unit}".strip() if p_unit else str(v_clean)
                    params_out.append({"name": p_name, "value": val_str})
                    if slot_no == 1 and temp_sv is None and ("temperature ma" in p_name.lower() or "suhu" in p_name.lower() or "°c" in p_unit.lower()):
                        if p_val > 0:
                            temp_sv = int(p_val) if float(p_val).is_integer() else round(p_val, 1)
                    if slot_no == 1 and step_min == 0 and fid in (141, 121, 144) and ("time" in p_name.lower() or "waktu" in p_name.lower() or p_unit.lower() == "min"):
                        if p_val > 0:
                            step_min = int(round(p_val))

                if slot_no == 1:
                    main_step_name = f_display
                    main_func_id = fid

                slots.append({
                    "func": f_display,
                    "main": slot_no == 1,
                    "slot": slot_no,
                    "params": params_out,
                    "func_id": fid,
                    "resource": res_name,
                })

            comment_txt = st["label"]
            if comment_txt.lower().startswith("langkah "):
                comment_txt = None

            scada_steps.append({
                "no": pos_int,
                "sv": int(temp_sv) if (temp_sv is not None and float(temp_sv).is_integer()) else temp_sv,
                "min": step_min,
                "step": main_step_name,
                "slots": slots,
                "comment": comment_txt or None,
                "func_id": main_func_id,
                "hold_min": 0,
                "protect_min": 0,
            })

        return {
            "program_no": db_prog_no,
            "program_name": db_prog_name,
            "scada_steps": scada_steps,
        }
    except Exception as e:
        logger.debug(f"DB program lookup error for {machine_no}: {e}")
        return None
    finally:
        if conn:
            try:
                conn.close()
            except Exception:
                pass


def save_prg_steps_to_db(
    machine_no: str,
    prog_no: int,
    program_name: str,
    raw_steps: List[Dict[str, Any]],
) -> bool:
    """
    Persists a newly downloaded .PRG program and all its steps/functions/parameters into PostgreSQL
    (program_components + steps + step_functions + step_function_parameters).
    """
    if not DB_URL or not raw_steps:
        return False
    clean_m = (machine_no or "").strip().upper().replace("MESIN_", "")
    p_no_str = str(int(prog_no)) if prog_no and int(prog_no) > 0 else "0"
    p_name = (program_name or f"PROGRAM #{p_no_str}").strip()[:255]

    conn = None
    try:
        conn = _db_connect(DB_URL, connect_timeout=4)
        cur = conn.cursor()

        cur.execute("""
            SELECT id FROM program_components
            WHERE level = 1 AND UPPER(COALESCE(machine_code, '')) = %s AND number = %s
            LIMIT 1
        """, (clean_m, p_no_str))
        existing = cur.fetchone()
        if existing:
            pc_id = existing[0]
            cur.execute("""
                UPDATE program_components
                SET name = %s, modification_time = NOW()
                WHERE id = %s
            """, (p_name, pc_id))
            cur.execute("""
                DELETE FROM step_function_parameters
                WHERE step_function_id IN (
                    SELECT sf.id FROM step_functions sf
                    JOIN steps s ON s.id = sf.step_id
                    WHERE s.parent_component_id = %s
                )
            """, (pc_id,))
            cur.execute("""
                DELETE FROM step_functions
                WHERE step_id IN (SELECT id FROM steps WHERE parent_component_id = %s)
            """, (pc_id,))
            cur.execute("DELETE FROM steps WHERE parent_component_id = %s", (pc_id,))
        else:
            cur.execute("""
                INSERT INTO program_components (level, type, number, name, hidden, machine_code, content_type, creation_time, modification_time)
                VALUES (1, 1, %s, %s, FALSE, %s, 0, NOW(), NOW())
                RETURNING id
            """, (p_no_str, p_name, clean_m))
            pc_id = cur.fetchone()[0]

        for st in raw_steps:
            step_no = int(st.get("no") or 0)
            if step_no <= 0:
                continue
            label = str(st.get("comment") or st.get("name") or f"Langkah {step_no}")[:100]
            summary_temp = None
            summary_time = float(st.get("set_time") or 0.0)
            summary_water = 0.0

            sub_steps = st.get("sub_steps") or []
            for sub in sub_steps:
                fid = int(sub.get("func_id") or 0)
                p_list = sub.get("params") or []
                if fid == 141 and len(p_list) >= 1 and p_list[0].get("value") is not None:
                    try:
                        summary_temp = float(p_list[0]["value"])
                    except Exception:
                        pass
                if fid == 713 and len(p_list) >= 2 and p_list[1].get("value") is not None:
                    try:
                        summary_water = float(p_list[1]["value"])
                    except Exception:
                        pass

            cur.execute("""
                INSERT INTO steps (position, parent_component_id, label, summary_temp, summary_time_min, summary_water_l)
                VALUES (%s, %s, %s, %s, %s, %s)
                RETURNING id
            """, (step_no, pc_id, label, summary_temp, summary_time, summary_water))
            step_id = cur.fetchone()[0]

            for sub in sub_steps:
                res_no = int(sub.get("line") or 1)
                fid = int(sub.get("func_id") or 0)
                fname = str(sub.get("func_name") or sub.get("name") or "")[:100]
                cur.execute("""
                    INSERT INTO step_functions (step_id, resource_number, function_number, function_name, label, label_type, acknowledge)
                    VALUES (%s, %s, %s, %s, 0, 0, 0)
                    RETURNING id
                """, (step_id, res_no, fid, fname))
                sf_id = cur.fetchone()[0]

                for p_idx, p_obj in enumerate(sub.get("params") or []):
                    try:
                        pv = float(p_obj.get("value") or 0.0)
                    except Exception:
                        pv = 0.0
                    cur.execute("""
                        INSERT INTO step_function_parameters (step_function_id, function_parameter_number, attribute, value)
                        VALUES (%s, %s, 0, %s)
                    """, (sf_id, p_idx + 1, pv))

        conn.commit()
        logger.info(
            f"Auto-synced program #{p_no_str} ('{p_name}', {len(raw_steps)} steps) for machine {clean_m} into PostgreSQL."
        )
        return True
    except Exception as e:
        if conn:
            try:
                conn.rollback()
            except Exception:
                pass
        logger.warning(f"Failed to auto-save PRG steps to PostgreSQL for {clean_m}: {e}")
        return False
    finally:
        if conn:
            try:
                conn.close()
            except Exception:
                pass


def _load_or_cache_prg_bytes(ip: str, ftp_port: int, is_797: bool, batch_cands: List[str], prog_no: int) -> Tuple[Optional[bytes], bool]:
    """Loads .PRG from memory/disk cache per (ip, batch, prog_no) or downloads once via bounded FTP."""
    primary_batch = batch_cands[0] if batch_cands else ""
    prg_key = f"{primary_batch}_{prog_no or 0}"
    with _PRG_CACHE_LOCK:
        cached = _PRG_MEM_CACHE.get(ip)
        if cached and cached[0] == prg_key and len(cached[1]) >= 384:
            return cached[1], True

    ip_safe = re.sub(r"[^0-9A-Za-z_-]", "_", ip)
    local_dir = os.path.abspath(
        os.path.join(os.path.dirname(__file__), "..", "data", "OT", "BATCH", ip_safe, primary_batch or "_")
    )
    if primary_batch and os.path.isdir(local_dir):
        expected_fn = f"M_{prog_no:04d}.PRG".upper() if prog_no else ""
        disk_files = sorted([f for f in os.listdir(local_dir) if f.upper().endswith(".PRG")])
        chosen = next((f for f in disk_files if expected_fn and f.upper() == expected_fn), None) or (disk_files[0] if disk_files else None)
        if chosen:
            try:
                with open(os.path.join(local_dir, chosen), "rb") as f_d:
                    pb = f_d.read()
                if len(pb) >= 384:
                    with _PRG_CACHE_LOCK:
                        _PRG_MEM_CACHE[ip] = (prg_key, pb)
                    return pb, True
            except Exception:
                pass

    prg_res = fetch_recipe_prg(
        ip=ip,
        ftp_port=ftp_port,
        is_797=is_797,
        batch_candidates=batch_cands,
        prog_no=prog_no,
        connect_timeout=SOCKET_TIMEOUT,
        read_timeout=FTP_READ_TIMEOUT,
        hard_deadline=FTP_HARD_DEADLINE,
    )
    pb = prg_res.get("prg_bytes")
    if pb and len(pb) >= 384:
        with _PRG_CACHE_LOCK:
            _PRG_MEM_CACHE[ip] = (prg_key, pb)
        if primary_batch:
            try:
                real_no = struct.unpack_from("<H", pb, 8)[0] if len(pb) >= 10 else 0
                save_name = f"M_{real_no:04d}.PRG" if 1 <= real_no <= 9999 else "active.PRG"
                os.makedirs(local_dir, exist_ok=True)
                with open(os.path.join(local_dir, save_name), "wb") as f_s:
                    f_s.write(pb)
            except Exception:
                pass
        return pb, False
    return None, False


def get_active_machines() -> List[Dict[str, Any]]:
    """Retrieves list of factory machines from DB, with fallback to local config workspace."""
    machines = []
    if DB_URL:
        conn = None
        try:
            conn = _db_connect(DB_URL, connect_timeout=3)
            cur = conn.cursor()
            cur.execute("""
                SELECT machine_no, ip_address, ftp_port, controller_type, current_batch
                FROM machines
                WHERE COALESCE(is_active, TRUE) = TRUE
                  AND COALESCE(scan_ftp, TRUE) = TRUE
                  AND ip_address IS NOT NULL AND ip_address != ''
                  AND ip_address NOT IN ('127.0.0.1', 'localhost', '0.0.0.0')
                ORDER BY machine_no;
            """)
            for row in cur.fetchall():
                machines.append({
                    "machine_no": str(row[0]),
                    "ip_address": str(row[1]),
                    "ftp_port": int(row[2]) if row[2] else 21,
                    "controller_type": str(row[3]) if row[3] else "SETEX SECOM 777",
                    "current_batch": str(row[4]) if row[4] else "",
                })
        except Exception as e:
            logger.debug(f"DB query notice (using fallback if any): {e}")
        finally:
            if conn:
                try:
                    conn.close()
                except Exception:
                    pass

    if not machines:
        workspace_dirs = [
            "WORKSPACE_PROGRAM_MESIN",
            "../../WORKSPACE_PROGRAM_MESIN",
            os.path.join(os.path.dirname(__file__), "..", "..", "WORKSPACE_PROGRAM_MESIN"),
        ]
        for ws in workspace_dirs:
            if os.path.exists(ws) and os.path.isdir(ws):
                for m_dir in os.listdir(ws):
                    prof_file = os.path.join(ws, m_dir, "02_CONFIG_SIAP_PAKAI", "machine_profile.json")
                    if os.path.exists(prof_file):
                        try:
                            with open(prof_file, "r", encoding="utf-8") as pf:
                                data = json.load(pf)
                                ip = data.get("ip_address")
                                m_no = data.get("machine_no")
                                if ip and m_no and ip not in ("127.0.0.1", "localhost", "0.0.0.0"):
                                    machines.append({
                                        "machine_no": m_no,
                                        "ip_address": ip,
                                        "ftp_port": 21,
                                        "controller_type": data.get("controller_type", "SETEX SECOM 777"),
                                        "current_batch": "",
                                    })
                        except Exception:
                            pass
                if machines:
                    break

    if not machines:
        machines = [{"machine_no": "10B", "ip_address": "172.16.110.160", "ftp_port": 21, "controller_type": "SETEX SECOM 777", "current_batch": "072162"}]

    target_env = os.getenv("TARGET_MACHINES", "")
    target_list = [x.strip() for x in target_env.split(",") if x.strip()] if target_env else WORKER_CFG.get("target_machines", [])
    if target_list:
        allowed = {x.upper() for x in target_list}
        machines = [m for m in machines if m["machine_no"].upper() in allowed]

    return machines


def detect_act_interventions(
    machine_no: str,
    st: Dict[str, Any],
    act_alarm: Optional[Dict[str, Any]] = None,
    now_wib: Optional[datetime] = None,
) -> List[Dict[str, Any]]:
    """Detects operator interventions from STATUS.ACT parameter diffs and step jumps."""
    m_key = (machine_no or "").strip().upper()
    batch_no = str(st.get("batch_no") or st.get("current_batch") or "").strip()
    if not m_key or not batch_no or batch_no == "UNKNOWN":
        return []

    ts_str = (now_wib or datetime.now(_WIB_TZ)).isoformat(timespec="seconds")
    step_no = int(st.get("current_step") or 0)
    func_id = int(st.get("function_code") or 0)
    func_name = str(st.get("function_name") or "").strip()

    alarm_code = 0
    if act_alarm and act_alarm.get("is_alarm_active"):
        alarms = act_alarm.get("active_alarms") or []
        if alarms:
            try:
                alarm_code = int(alarms[0].get("alarm_code") or 0)
            except Exception:
                alarm_code = 0

    curr_params: Dict[int, Dict[str, Any]] = {}
    for p in st.get("active_params") or []:
        idx = int(p.get("index") or 0)
        if idx > 0:
            curr_params[idx] = {
                "index": idx,
                "def_id": int(p.get("def_id") or 0),
                "name": str(p.get("name") or f"P{idx}").strip(),
                "unit": str(p.get("unit") or "").strip(),
                "val_a": float(p.get("val_a") or 0.0),
                "val_b": float(p.get("val_b") or 0.0),
            }

    curr_state = {
        "batch_no": batch_no,
        "step_no": step_no,
        "func_id": func_id,
        "func_name": func_name,
        "params": curr_params,
    }

    with _LAST_STATUS_ACT_LOCK:
        prev = _LAST_STATUS_ACT_STATE.get(m_key)
        _LAST_STATUS_ACT_STATE[m_key] = curr_state

    events: List[Dict[str, Any]] = []
    same_batch = bool(prev and prev.get("batch_no") == batch_no)
    same_step_func = bool(same_batch and prev.get("step_no") == step_no and prev.get("func_id") == func_id)

    if same_batch and step_no > 0:
        prev_step = int(prev.get("step_no") or 0)
        if prev_step > 0:
            if step_no < prev_step:
                events.append({
                    "type": "STEP_JUMP_BACK",
                    "detected_at": ts_str,
                    "step_no": prev_step,
                    "slot": 1,
                    "func_id": func_id,
                    "func": func_name,
                    "param_index": -1,
                    "parameter_name": "Step No",
                    "unit": "step",
                    "before": float(prev_step),
                    "after": float(step_no),
                    "delta": float(step_no - prev_step),
                    "alarm_code": alarm_code,
                    "from_step": prev_step,
                    "to_step": step_no,
                })
            elif step_no > prev_step + 1:
                events.append({
                    "type": "STEP_SKIP_FORWARD",
                    "detected_at": ts_str,
                    "step_no": prev_step,
                    "slot": 1,
                    "func_id": func_id,
                    "func": func_name,
                    "param_index": -1,
                    "parameter_name": "Step No",
                    "unit": "step",
                    "before": float(prev_step),
                    "after": float(step_no),
                    "delta": float(step_no - prev_step),
                    "alarm_code": alarm_code,
                    "from_step": prev_step,
                    "to_step": step_no,
                })

    prev_params = (prev.get("params") or {}) if same_step_func else {}
    for idx, cp in sorted(curr_params.items()):
        if same_step_func and idx in prev_params:
            pp = prev_params[idx]
            if abs(cp["val_b"] - pp["val_b"]) > 0.01:
                events.append({
                    "type": "PARAM_CHANGED",
                    "detected_at": ts_str,
                    "step_no": step_no,
                    "slot": 1,
                    "func_id": func_id,
                    "func": func_name,
                    "param_index": idx - 1,
                    "parameter_name": cp["name"],
                    "unit": cp["unit"],
                    "before": round(pp["val_b"], 3),
                    "after": round(cp["val_b"], 3),
                    "delta": round(cp["val_b"] - pp["val_b"], 3),
                    "alarm_code": alarm_code,
                })
        else:
            if abs(cp["val_b"] - cp["val_a"]) > 0.01:
                events.append({
                    "type": "PARAM_OVERRIDE",
                    "detected_at": ts_str,
                    "step_no": step_no,
                    "slot": 1,
                    "func_id": func_id,
                    "func": func_name,
                    "param_index": idx - 1,
                    "parameter_name": cp["name"],
                    "unit": cp["unit"],
                    "before": round(cp["val_a"], 3),
                    "after": round(cp["val_b"], 3),
                    "delta": round(cp["val_b"] - cp["val_a"], 3),
                    "alarm_code": alarm_code,
                })

    return events


def _inspect_last_known_batch_state(machine_no: str, asset_id: str, fallback_batch: str = "") -> Dict[str, Any]:
    """Checks last known batch state in PostgreSQL when FTP fails past threshold."""
    info: Dict[str, Any] = {
        "batch_no": "",
        "batch_ref": "",
        "step_no": 0,
        "machine_status": "",
        "is_program_end": False,
        "has_active_batch": False,
    }
    fb = clean_batch_token(fallback_batch)

    if DB_URL:
        conn = None
        try:
            conn = _db_connect(DB_URL, connect_timeout=3)
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT current_batch, current_step, status FROM machines WHERE UPPER(machine_no) = %s LIMIT 1;",
                    (machine_no.upper(),),
                )
                row = cur.fetchone()
                if row:
                    cb = clean_batch_token(row[0])
                    if cb:
                        info["batch_no"] = cb
                    info["step_no"] = int(row[1] or 0)
                    info["machine_status"] = (row[2] or "").strip().upper()
        except Exception as e:
            logger.debug(f"[{machine_no}] _inspect_last_known_batch_state jetflow error: {e}")
        finally:
            if conn:
                try:
                    conn.close()
                except Exception:
                    pass

    if not info["batch_no"] and fb:
        info["batch_no"] = fb

    if SCADA_DB_URL:
        conn_s = None
        try:
            conn_s = _db_connect(SCADA_DB_URL, connect_timeout=3)
            with conn_s.cursor() as cur:
                cur.execute(
                    """
                    SELECT batch_no, batch_ref, run_status, payload_json
                    FROM batch_process_run
                    WHERE asset_id = %s AND run_status IN ('RUNNING', 'INCOMPLETE')
                    ORDER BY updated_at DESC
                    LIMIT 1;
                    """,
                    (asset_id,),
                )
                run_row = cur.fetchone()
                if run_row:
                    info["has_active_batch"] = True
                    info["batch_no"] = (run_row[0] or info["batch_no"] or "").strip()
                    info["batch_ref"] = (run_row[1] or "").strip()
                    payload = run_row[3] if isinstance(run_row[3], dict) else {}
                    prog_steps = payload.get("program") or []
                    total_steps = int(payload.get("total_steps") or len(prog_steps) or 0)
                    curr_step = int(info["step_no"] or payload.get("current_step") or 0)
                    if prog_steps and curr_step > 0:
                        for st_item in prog_steps:
                            if not isinstance(st_item, dict):
                                continue
                            s_num = int(st_item.get("step_no") or st_item.get("step") or st_item.get("no") or 0)
                            if s_num == curr_step:
                                f_id = int(st_item.get("func_id") or st_item.get("function_code") or 0)
                                f_name = str(st_item.get("func") or st_item.get("function_name") or "").lower()
                                if f_id == 2 or "program end" in f_name:
                                    info["is_program_end"] = True
                                break
                    if total_steps > 0 and curr_step >= total_steps and prog_steps:
                        last_st = prog_steps[-1] if isinstance(prog_steps[-1], dict) else {}
                        f_id = int(last_st.get("func_id") or last_st.get("function_code") or 0)
                        f_name = str(last_st.get("func") or last_st.get("function_name") or "").lower()
                        if f_id == 2 or "program end" in f_name:
                            info["is_program_end"] = True
        except Exception as e:
            logger.debug(f"[{machine_no}] _inspect_last_known_batch_state scada error: {e}")
        finally:
            if conn_s:
                try:
                    conn_s.close()
                except Exception:
                    pass

    if not info["has_active_batch"] and info["batch_no"] and info["machine_status"] in ("RUNNING", "PAUSED", "FTP_UNREACHABLE"):
        info["has_active_batch"] = True

    return info


def _publish_ftp_fallback_status(
    m_no: str,
    asset_id: str,
    fallback_batch: str,
    ftp_failed: bool,
    reason: str = "",
) -> None:
    """Publishes IDLE, COMPLETED, or FTP_UNREACHABLE status to EMQX (via durable outbox)."""
    topic_status = f"smm/jetflow/{asset_id}/status"
    if not ftp_failed:
        payload = {
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "gateway_id": "da-batch-worker",
            "asset_id": asset_id,
            "machine_id": m_no,
            "connection_status": "ONLINE",
            "machine_state": "IDLE",
            "ftp_status": "IDLE",
            "batch_no": "",
            "batch_ref": "",
            "step_no": 0,
            "is_running": 0,
            "is_paused": 0,
            "is_program_end": 0,
        }
        publish_durable(m_no, topic_status, payload, qos=1, retain=True)
        return

    state = _inspect_last_known_batch_state(m_no, asset_id, fallback_batch)
    if not state["has_active_batch"]:
        payload = {
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "gateway_id": "da-batch-worker",
            "asset_id": asset_id,
            "machine_id": m_no,
            "connection_status": "OFFLINE",
            "machine_state": "IDLE",
            "ftp_status": "FAILED",
            "batch_no": "",
            "batch_ref": "",
            "step_no": state["step_no"],
            "is_running": 0,
            "is_paused": 0,
            "is_program_end": 0,
            "error_detail": reason,
        }
    elif state["is_program_end"]:
        payload = {
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "gateway_id": "da-batch-worker",
            "asset_id": asset_id,
            "machine_id": m_no,
            "connection_status": "OFFLINE",
            "machine_state": "IDLE",
            "ftp_status": "FAILED",
            "batch_completion_status": "COMPLETED",
            "batch_no": state["batch_no"],
            "batch_ref": state["batch_ref"],
            "step_no": state["step_no"],
            "is_running": 0,
            "is_paused": 0,
            "is_program_end": 1,
            "error_detail": reason,
        }
    else:
        payload = {
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "gateway_id": "da-batch-worker",
            "asset_id": asset_id,
            "machine_id": m_no,
            "connection_status": "OFFLINE",
            "machine_state": "FTP_UNREACHABLE",
            "ftp_status": "FAILED",
            "batch_completion_status": "INCOMPLETE",
            "batch_no": state["batch_no"],
            "batch_ref": state["batch_ref"],
            "step_no": state["step_no"],
            "is_running": 0,
            "is_paused": 0,
            "is_program_end": 0,
            "error_detail": reason,
        }
    publish_durable(m_no, topic_status, payload, qos=1, retain=True)


def sync_batch_lifecycle_in_db(cur, results: List[Dict[str, Any]]) -> None:
    """Compatibility wrapper delegating to lifecycle_engine.reconcile_batch_lifecycle."""
    reconcile_batch_lifecycle(cur, results)


def persist_single_machine_status_to_db(result: Dict[str, Any]) -> None:
    """Commits machine_ftp_status + debounced batch lifecycle for ONE machine in an isolated tx."""
    if not DB_URL or not result:
        return
    m_no = str(result.get("machine_no") or "").strip()
    if not m_no:
        return
    worker_name = str(WORKER_CFG.get("name", "DA-Batch-Worker-24x7"))[:100]
    checked_at = datetime.now(timezone.utc)
    conn = None
    try:
        conn = _db_connect(DB_URL, connect_timeout=4)
        _ensure_db_schema_once(conn)
        with conn.cursor() as cur:
            can_read = bool(result.get("can_read_ftp", False))
            ftp_status = str(result.get("ftp_status") or ("OK" if can_read else "FAILED"))[:20]
            fail_cat = str(result.get("failure_category") or ("OK" if can_read else "UNKNOWN"))[:50]
            err_detail = str(result.get("error_detail") or "")
            status_act_ok = bool(result.get("status_act_readable", False))
            active_batch = str(result.get("batch") or "")[:50] or None
            curr_step = int(result.get("step") or 0) or None
            pts = int(result.get("points") or 0)
            lat_ms = float(result.get("latency_ms") or 0.0)
            ip_addr = str(result.get("ip_address") or "")[:50]
            f_port = int(result.get("ftp_port") or 21)

            cur.execute("""
                INSERT INTO machine_ftp_status (
                    machine_no, ip_address, ftp_port, can_read_ftp, ftp_status,
                    failure_category, error_detail, status_act_readable,
                    active_batch, current_step, curve_points, latency_ms,
                    consecutive_failures, last_checked_at, last_success_at, worker_name
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                ON CONFLICT (machine_no) DO UPDATE SET
                    ip_address = EXCLUDED.ip_address,
                    ftp_port = EXCLUDED.ftp_port,
                    can_read_ftp = EXCLUDED.can_read_ftp,
                    ftp_status = EXCLUDED.ftp_status,
                    failure_category = EXCLUDED.failure_category,
                    error_detail = EXCLUDED.error_detail,
                    status_act_readable = EXCLUDED.status_act_readable,
                    active_batch = CASE
                        WHEN EXCLUDED.ftp_status = 'IDLE' THEN NULL
                        ELSE COALESCE(EXCLUDED.active_batch, machine_ftp_status.active_batch)
                    END,
                    current_step = CASE
                        WHEN EXCLUDED.ftp_status = 'IDLE' THEN NULL
                        ELSE COALESCE(EXCLUDED.current_step, machine_ftp_status.current_step)
                    END,
                    curve_points = CASE
                        WHEN EXCLUDED.curve_points > 0 THEN EXCLUDED.curve_points
                        ELSE machine_ftp_status.curve_points
                    END,
                    latency_ms = EXCLUDED.latency_ms,
                    consecutive_failures = CASE
                        WHEN EXCLUDED.can_read_ftp THEN 0
                        ELSE COALESCE(machine_ftp_status.consecutive_failures, 0) + 1
                    END,
                    last_checked_at = EXCLUDED.last_checked_at,
                    last_success_at = CASE
                        WHEN EXCLUDED.can_read_ftp THEN EXCLUDED.last_checked_at
                        ELSE machine_ftp_status.last_success_at
                    END,
                    worker_name = EXCLUDED.worker_name;
            """, (
                m_no, ip_addr, f_port, can_read, ftp_status,
                fail_cat, err_detail, status_act_ok,
                active_batch, curr_step, pts, lat_ms,
                0 if can_read else 1,
                checked_at,
                checked_at if can_read else None,
                worker_name,
            ))

            reconcile_batch_lifecycle(cur, [result], now_utc=checked_at)
        conn.commit()
    except Exception as e:
        if conn:
            try:
                conn.rollback()
            except Exception:
                pass
        logger.debug(f"[{m_no}] DB status/lifecycle persist warning: {e}")
    finally:
        if conn:
            try:
                conn.close()
            except Exception:
                pass


def _enrich_steps_with_actuals(steps_list: List[Dict[str, Any]], pr_meta: Dict[str, Any]) -> List[Dict[str, Any]]:
    step_actuals = pr_meta.get("step_actuals") or {}
    if not step_actuals:
        return steps_list
    for st_item in steps_list:
        s_no = int(st_item.get("no") or 0)
        act = step_actuals.get(s_no)
        if not act:
            continue
        if act.get("ended_at") is not None:
            act_min = act.get("actual_min", 0.0)
            st_item["actual_min"] = int(round(act_min)) if act_min >= 1.0 else round(act_min, 1)
            st_item["started_at"] = act.get("started_at")
            st_item["ended_at"] = act.get("ended_at")
        else:
            st_item["started_at"] = act.get("started_at")
        run_cnt = int(act.get("run_count") or 1)
        if run_cnt > 1:
            st_item["is_repeated"] = True
            st_item["run_count"] = run_cnt
            st_item["repeat_count"] = run_cnt - 1
            st_item["runs"] = act.get("runs") or []
    return steps_list


def _publish_program_and_curve(
    m_no: str,
    asset_id: str,
    ip: str,
    ftp_port: int,
    is_797: bool,
    batch_no: str,
    batch_ref: str,
    prog_no: int,
    prog_name: str,
    step_no: int,
    batch_log_bytes: Optional[bytes],
    last_curve_ts: str,
    is_final: bool = False,
) -> Tuple[int, str]:
    """Publishes batch_program (with PR metadata) and delta/full batch_curve via durable outbox."""
    batch_cands = unique_batch_candidates(batch_ref, batch_no)
    prg_bytes, prg_from_cache = _load_or_cache_prg_bytes(ip, ftp_port, is_797, batch_cands, prog_no)
    db_prog = None
    if not prg_bytes and (prog_no or prog_name):
        db_prog = load_program_from_db(m_no, prog_no, prog_name, "")

    pr_meta: Dict[str, Any] = {
        "batch_info": {},
        "step_actuals": {},
        "operator_timeline": [],
        "batch_alarms": [],
        "setpoint_overrides": [],
        "batch_summary": {},
        "intervent_active": 0,
    }
    base_steps = (db_prog or {}).get("scada_steps") or None
    if batch_log_bytes:
        try:
            pr_meta = SetexFolderReader.parse_pr_log_metadata_and_steps(
                batch_log_bytes, recipe_steps=base_steps, machine_no=m_no
            )
        except Exception as me:
            logger.debug(f"[{m_no}] PR metadata parse notice: {me}")

    if prg_bytes:
        try:
            real_prog_no = struct.unpack_from("<H", prg_bytes, 8)[0] if len(prg_bytes) >= 10 else 0
            real_prog_name = prg_bytes[10:31].split(b"\0")[0].decode("cp1252", errors="ignore").strip() if len(prg_bytes) >= 31 else ""
            eff_prog_no = real_prog_no if 1 <= real_prog_no <= 9999 else prog_no
            eff_prog_name = real_prog_name or prog_name
            raw_steps = SetexFolderReader.parse_prg_steps(prg_bytes, machine_no=m_no)
            if raw_steps:
                if not prg_from_cache:
                    save_prg_steps_to_db(m_no, eff_prog_no, eff_prog_name, raw_steps)
                built_steps = build_scada_program_steps(raw_steps)
                if batch_log_bytes and not base_steps:
                    try:
                        pr_meta = SetexFolderReader.parse_pr_log_metadata_and_steps(
                            batch_log_bytes, recipe_steps=built_steps, machine_no=m_no
                        )
                    except Exception:
                        pass
                scada_steps = _enrich_steps_with_actuals(built_steps, pr_meta)
                payload_prog = {
                    "gateway_id": "da-batch-worker",
                    "asset_id": asset_id,
                    "machine_no": m_no,
                    "batch_no": batch_no,
                    "batch_ref": batch_ref,
                    "program_no": str(eff_prog_no),
                    "program_name": eff_prog_name,
                    "program_file": f"M_{eff_prog_no:04d}.PRG" if eff_prog_no > 0 else "",
                    "program_source": "SETEX_FTP_PRG",
                    "current_step": int(step_no),
                    "total_steps": len(scada_steps),
                    "batch_info": pr_meta.get("batch_info") or {},
                    "operator_timeline": pr_meta.get("operator_timeline") or [],
                    "setpoint_overrides": pr_meta.get("setpoint_overrides") or [],
                    "batch_alarms": pr_meta.get("batch_alarms") or [],
                    "batch_summary": pr_meta.get("batch_summary") or {},
                    "has_pr_log": bool(batch_log_bytes and pr_meta.get("batch_summary")),
                    "intervent_active": int(pr_meta.get("intervent_active") or 0),
                    "is_final": bool(is_final),
                    "program": scada_steps,
                }
                publish_durable(m_no, f"smm/jetflow/{asset_id}/batch_program", payload_prog, qos=1)
        except Exception as pe:
            logger.debug(f"[{m_no}] PRG parse notice: {pe}")
    elif db_prog:
        scada_steps = _enrich_steps_with_actuals(list(db_prog.get("scada_steps") or []), pr_meta)
        if scada_steps:
            db_pno_str = str(db_prog.get("program_no") or prog_no)
            prog_int = int(db_pno_str) if db_pno_str.isdigit() else 0
            payload_prog = {
                "gateway_id": "da-batch-worker",
                "asset_id": asset_id,
                "machine_no": m_no,
                "batch_no": batch_no,
                "batch_ref": batch_ref,
                "program_no": db_pno_str,
                "program_name": db_prog.get("program_name") or prog_name,
                "program_file": f"M_{prog_int:04d}.PRG" if prog_int > 0 else "",
                "program_source": "DATABASE_PROGRAM_STUDIO",
                "current_step": int(step_no),
                "total_steps": len(scada_steps),
                "batch_info": pr_meta.get("batch_info") or {},
                "operator_timeline": pr_meta.get("operator_timeline") or [],
                "setpoint_overrides": pr_meta.get("setpoint_overrides") or [],
                "batch_alarms": pr_meta.get("batch_alarms") or [],
                "batch_summary": pr_meta.get("batch_summary") or {},
                "has_pr_log": bool(batch_log_bytes and pr_meta.get("batch_summary")),
                "intervent_active": int(pr_meta.get("intervent_active") or 0),
                "is_final": bool(is_final),
                "program": scada_steps,
            }
            publish_durable(m_no, f"smm/jetflow/{asset_id}/batch_program", payload_prog, qos=1)

    # Curve points (delta only on normal P2 poll; full on finalize)
    points_count = 0
    new_max_ts = last_curve_ts
    if batch_log_bytes:
        pts = SetexFolderReader.parse_cyclic_log_bytes(batch_log_bytes) or []
        if pts:
            serialized = []
            for pt in pts:
                ts_iso = pt["timestamp"].isoformat() if isinstance(pt["timestamp"], datetime) else str(pt["timestamp"])
                if not is_final and last_curve_ts and ts_iso <= last_curve_ts:
                    continue
                if ts_iso > new_max_ts:
                    new_max_ts = ts_iso
                serialized.append({
                    "log_timestamp": ts_iso,
                    "machine_no": m_no,
                    "batch_ref_no": batch_ref or batch_no,
                    "temp_pv": float(pt.get("temp_pv", 0.0) or 0.0),
                    "temp_sp": float(pt.get("temp_sp", 0.0) or 0.0),
                    "temp_pt100_t2": float(pt.get("temp_pt100_t2", 0.0) or 0.0),
                    "pump_speed_percent": float(pt.get("pump_speed_percent", 85.0) or 85.0),
                    "reel_speed_mpm": float(pt.get("reel_speed_mpm", 240.0) or 240.0),
                    "vessel_pressure_bar": float(pt.get("vessel_pressure_bar", 0.0) or 0.0),
                    "step_no": int(pt.get("step_no", 1) or 1),
                    "raw_digital_bits": int(pt.get("raw_digital_bits", 0) or 0),
                })
            if serialized:
                points_count = len(serialized)
                publish_durable(
                    m_no,
                    f"smm/jetflow/{asset_id}/batch_curve",
                    {
                        "gateway_id": "da-batch-worker",
                        "asset_id": asset_id,
                        "machine_no": m_no,
                        "batch_no": batch_no,
                        "batch_ref": batch_ref,
                        "is_final": bool(is_final),
                        "points": serialized,
                    },
                    qos=1,
                )
    return points_count, new_max_ts


def _publish_alarms_and_events(
    m_no: str,
    asset_id: str,
    batch_no: str,
    batch_ref: str,
    alarms_log_bytes: Optional[bytes],
    alarm_act_bytes: Optional[bytes],
    events_log_bytes: Optional[bytes],
    prev_state: Dict[str, Any],
) -> Dict[str, Any]:
    """Publishes only new alarms/events and returns state signature updates."""
    updates: Dict[str, Any] = {}
    alarms_list = []
    from_alarms_log = False
    if alarms_log_bytes:
        from_alarms_log = True
        alarms_list = SetexFolderReader.read_alarms_log(raw_bytes=alarms_log_bytes, limit=30, machine_no=m_no)
    elif alarm_act_bytes:
        act_alarm = SetexFolderReader.read_alarm_act(raw_bytes=alarm_act_bytes, machine_no=m_no)
        if act_alarm.get("is_alarm_active") and act_alarm.get("active_alarms"):
            alarms_list = act_alarm["active_alarms"]
        else:
            updates["last_act_alarm_code"] = ""
            updates["last_act_alarm_ts"] = ""

    if alarms_list:
        now_dt = datetime.now()
        cutoff_dt = now_dt - timedelta(hours=24)
        enriched = []
        for al in alarms_list:
            code_str = str(al.get("alarm_code") or "").strip()
            if code_str in ("", "0", "65535"):
                continue
            ts_raw = str(al.get("alarm_timestamp") or al.get("timestamp") or "").strip()
            if not ts_raw:
                continue
            if not from_alarms_log:
                prev_code = str(prev_state.get("last_act_alarm_code") or "")
                prev_ts_a = str(prev_state.get("last_act_alarm_ts") or "")
                if prev_code == code_str and prev_ts_a:
                    ts_raw = prev_ts_a
                else:
                    updates["last_act_alarm_code"] = code_str
                    updates["last_act_alarm_ts"] = ts_raw
            if "T" not in ts_raw and " " in ts_raw:
                ts_raw = ts_raw.replace(" ", "T")
            ts_naive = ts_raw.split("+", 1)[0].replace("Z", "")
            try:
                al_dt = datetime.strptime(ts_naive, "%Y-%m-%dT%H:%M:%S")
            except Exception:
                continue
            if al_dt < cutoff_dt or al_dt > now_dt + timedelta(hours=1):
                continue
            if "+" not in ts_raw and "Z" not in ts_raw:
                ts_raw = f"{ts_raw}+07:00"
            item = dict(al)
            item.setdefault("batch_ref_no", batch_ref or batch_no or "")
            item.setdefault("machine_no", m_no)
            item["alarm_timestamp"] = ts_raw
            if not item.get("alarm_text") and item.get("description"):
                item["alarm_text"] = item["description"]
            enriched.append(item)

        if enriched:
            top = enriched[0]
            sig = f"{top['alarm_timestamp']}|{top['alarm_code']}"
            prev_sig = str(prev_state.get("last_alarm_sig") or "")
            if sig != prev_sig:
                updates["last_alarm_sig"] = sig
                to_send = enriched
                if prev_sig:
                    prev_ts = prev_sig.split("|", 1)[0]
                    newer = [a for a in enriched if a["alarm_timestamp"] > prev_ts]
                    if newer:
                        to_send = newer
                publish_durable(
                    m_no,
                    f"smm/jetflow/{asset_id}/alarms",
                    {"asset_id": asset_id, "machine_id": m_no, "alarms": to_send},
                    qos=1,
                )

    if events_log_bytes:
        events_list = SetexFolderReader.read_events_log(raw_bytes=events_log_bytes, limit=100, machine_no=m_no)
        if events_list:
            top_ev = events_list[0]
            top_sig = f"{top_ev.get('timestamp')}|{top_ev.get('seq_no')}|{top_ev.get('category')}|{top_ev.get('code')}|{top_ev.get('state')}"
            prev_sig = str(prev_state.get("last_event_sig") or "")
            if top_sig != prev_sig:
                updates["last_event_sig"] = top_sig
                to_send = events_list
                if prev_sig:
                    prev_ev_ts = prev_sig.split("|", 1)[0]
                    to_send = [ev for ev in events_list if str(ev.get("timestamp") or "") >= prev_ev_ts] or events_list[:5]
                publish_durable(
                    m_no,
                    f"smm/jetflow/{asset_id}/events",
                    {
                        "asset_id": asset_id,
                        "machine_id": m_no,
                        "batch_no": batch_no or (top_ev.get("batch_no") or ""),
                        "events": to_send,
                    },
                    qos=1,
                )
    return updates


# ----------------------------------------------------------------------
# Lane Handlers: P0 (FINALIZE), P1 (FAST STATUS), P2 (HEAVY LOGS)
# ----------------------------------------------------------------------
def handle_p1_fast_status(m: Dict[str, Any]) -> None:
    m_no = m["machine_no"]
    ip = m["ip_address"]
    ftp_port = int(m.get("ftp_port") or 21)
    asset_id = resolve_asset_id(m_no)
    is_797 = "797" in str(m.get("controller_type", "")).upper() or m_no.upper().startswith("DA")
    store = _get_state_store()
    prev_state = store.get_machine_state(m_no)
    t0 = time.monotonic()

    fast = fetch_fast_status(
        ip=ip,
        ftp_port=ftp_port,
        is_797=is_797,
        cached_status_dir=str(prev_state.get("cached_status_dir") or ""),
        fetch_alarm_act=False,
        connect_timeout=SOCKET_TIMEOUT,
        read_timeout=FTP_READ_TIMEOUT,
        hard_deadline=min(10.0, FTP_HARD_DEADLINE),
    )

    parsed_status = None
    act_alarm_parsed = None
    if fast.get("alarm_bytes"):
        act_alarm_parsed = SetexFolderReader.read_alarm_act(raw_bytes=fast["alarm_bytes"], machine_no=m_no)
    if fast.get("status_bytes"):
        parsed_status = SetexFolderReader.read_status_act(
            folder_path="", ip=ip, ftp_port=ftp_port, raw_bytes=fast["status_bytes"], machine_no=m_no
        )

    decision = evaluate_fast_poll(
        prev_state=prev_state,
        parsed_status=parsed_status,
        status_act_missing=bool(fast.get("status_act_missing")),
        ftp_error=str(fast.get("error") or ""),
        status_retr_error=str(fast.get("status_retr_error") or ""),
        idle_confirm_polls=IDLE_CONFIRM_POLLS,
        failure_threshold_polls=FAILURE_THRESHOLD_POLLS,
    )

    step_no = int((parsed_status or {}).get("current_step") or 0)
    prog_no = int((parsed_status or {}).get("prog_no") or 0) if str((parsed_status or {}).get("prog_no") or "").isdigit() else int(prev_state.get("prog_no") or 0)
    prog_name = str((parsed_status or {}).get("program_name") or (parsed_status or {}).get("program_code") or prev_state.get("prog_name") or "")

    # Enqueue durable finalize job when a batch ends or is replaced
    if decision.enqueue_finalize:
        fj = decision.enqueue_finalize
        job_id = store.enqueue_finalize_job(
            machine_no=m_no,
            asset_id=asset_id,
            ip_address=ip,
            ftp_port=ftp_port,
            is_797=is_797,
            batch_no=fj["batch_no"],
            batch_ref=fj["batch_ref"],
            prog_no=fj["prog_no"],
            reason=fj["reason"],
        )
        if job_id is not None:
            logger.info(f"[{m_no}] Enqueued P0 FINALIZE job #{job_id} for batch={fj['batch_no']} ref={fj['batch_ref']} ({fj['reason']})")
            _QUEUE.enqueue(PRIORITY_FINALIZE, "FINALIZE", m_no, {"id": job_id, "batch_no": fj["batch_no"], "batch_ref": fj["batch_ref"]})

    # Publish STATUS.ACT to EMQX via durable outbox
    if decision.publish_status:
        if parsed_status is not None:
            intervention_events = detect_act_interventions(m_no, parsed_status, act_alarm=act_alarm_parsed)
            payload_status: Dict[str, Any] = {
                "timestamp": datetime.now(timezone.utc).isoformat(),
                "gateway_id": "da-batch-worker",
                "asset_id": asset_id,
                "machine_id": m_no,
                "connection_status": "ONLINE",
                "machine_state": "IDLE" if decision.next_lifecycle_state in ("IDLE", "COMPLETED") else decision.next_lifecycle_state,
                "ftp_status": decision.ftp_status,
                "batch_no": decision.active_batch_no,
                "batch_ref": decision.active_batch_ref,
                "step_no": step_no,
                "program_no": str(prog_no or 1),
                "program_code": parsed_status.get("program_code") or "",
                "program_name": prog_name,
                "is_running": 1 if decision.next_lifecycle_state == "RUNNING" else 0,
                "is_paused": 1 if decision.next_lifecycle_state == "PAUSED" else 0,
                "is_program_end": 1 if parsed_status.get("is_program_end") else 0,
                "run_mode_code": int(parsed_status.get("run_mode_code") or 0),
                "block_state": int(parsed_status.get("block_state") or 0),
                "function_code": int(parsed_status.get("function_code") or 0),
            }
            if intervention_events:
                payload_status["intervention_events"] = intervention_events
            publish_durable(m_no, f"smm/jetflow/{asset_id}/status", payload_status, qos=1, retain=True)
        else:
            _publish_ftp_fallback_status(m_no, asset_id, m.get("current_batch") or "", False, "")
    elif decision.publish_fallback_unreachable:
        err_msg = str(fast.get("error") or fast.get("status_retr_error") or "FTP gagal dibaca.")
        _publish_ftp_fallback_status(m_no, asset_id, decision.active_batch_no or m.get("current_batch") or "", True, err_msg)

    # Reset PR size/curve cursor when switching to a brand new batch
    state_updates: Dict[str, Any] = {
        "asset_id": asset_id,
        "ip_address": ip,
        "ftp_port": ftp_port,
        "is_797": 1 if is_797 else 0,
        "cached_status_dir": fast.get("status_dir") or prev_state.get("cached_status_dir") or "",
        "active_batch_no": decision.active_batch_no,
        "active_batch_ref": decision.active_batch_ref,
        "prog_no": prog_no,
        "prog_name": prog_name,
        "step_no": step_no,
        "lifecycle_state": decision.next_lifecycle_state,
        "is_program_end": 1 if (parsed_status or {}).get("is_program_end") else 0,
        "idle_streak": decision.idle_streak,
        "fail_streak": decision.fail_streak,
        "last_fast_poll_at": time.time(),
    }
    if decision.ftp_status in ("OK", "IDLE"):
        state_updates["last_success_at"] = time.time()
    if decision.is_new_batch:
        state_updates["last_pr_size"] = 0
        state_updates["last_curve_ts"] = ""
    if fast.get("alarm_bytes") and decision.active_batch_no:
        al_upd = _publish_alarms_and_events(
            m_no, asset_id, decision.active_batch_no, decision.active_batch_ref,
            None, fast.get("alarm_bytes"), None, prev_state,
        )
        state_updates.update(al_upd)
    store.save_machine_state(m_no, state_updates)

    # Persist machine_ftp_status & lifecycle reconciliation immediately per machine
    dur_ms = round((time.monotonic() - t0) * 1000.0, 1)
    can_read = decision.ftp_status in ("OK", "IDLE")
    err_detail = str(fast.get("error") or fast.get("status_retr_error") or "")
    if decision.ftp_status == "OK":
        err_detail = f"FTP normal — STATUS.ACT terbaca ({len(fast.get('status_bytes') or b'')} bytes)."
    elif decision.ftp_status == "IDLE":
        err_detail = "FTP normal — tidak ada batch aktif di kontroler."
    elif decision.ftp_status == "RETRYING":
        err_detail = f"Retry ({decision.fail_streak}/{FAILURE_THRESHOLD_POLLS}, idle_chk={decision.idle_streak}/{IDLE_CONFIRM_POLLS}): {err_detail}"

    db_res: Dict[str, Any] = {
        "machine_no": m_no,
        "ip_address": ip,
        "ftp_port": ftp_port,
        "can_read_ftp": can_read,
        "ftp_status": decision.ftp_status,
        "failure_category": decision.failure_category,
        "error_detail": err_detail,
        "status_act_readable": parsed_status is not None,
        "batch": decision.active_batch_no,
        "batch_ref": decision.active_batch_ref,
        "batch_no": decision.active_batch_no,
        "prog_no": prog_no,
        "m_state": decision.next_lifecycle_state,
        "is_running": 1 if decision.next_lifecycle_state == "RUNNING" else 0,
        "is_paused": 1 if decision.next_lifecycle_state == "PAUSED" else 0,
        "is_program_end": 1 if (parsed_status or {}).get("is_program_end") else 0,
        "step": step_no,
        "points": 0,
        "latency_ms": dur_ms,
    }
    persist_single_machine_status_to_db(db_res)

    # Trigger P2 heavy sync immediately for new/self-healed active batches
    if decision.needs_heavy_now and (decision.active_batch_no or decision.active_batch_ref):
        _QUEUE.enqueue(PRIORITY_HEAVY, "HEAVY", m_no, m, due_at=time.monotonic() + 0.5)


def handle_p2_heavy_logs(m: Dict[str, Any]) -> None:
    m_no = m["machine_no"]
    store = _get_state_store()
    state = store.get_machine_state(m_no)
    life = str(state.get("lifecycle_state") or "IDLE").upper()
    batch_no = clean_batch_token(state.get("active_batch_no"))
    batch_ref = clean_batch_token(state.get("active_batch_ref"))
    if life not in ("RUNNING", "PAUSED") or (not batch_no and not batch_ref):
        return

    ip = m["ip_address"]
    ftp_port = int(m.get("ftp_port") or 21)
    asset_id = resolve_asset_id(m_no)
    is_797 = "797" in str(m.get("controller_type", "")).upper() or m_no.upper().startswith("DA")

    logs = fetch_logs_if_grown(
        ip=ip,
        ftp_port=ftp_port,
        is_797=is_797,
        batch_candidates=unique_batch_candidates(batch_ref, batch_no),
        cached_status_dir=str(state.get("cached_status_dir") or ""),
        known_pr_size=int(state.get("last_pr_size") or 0),
        known_alarms_size=int(state.get("last_alarms_size") or 0),
        known_events_size=int(state.get("last_events_size") or 0),
        force_pr=False,
        include_status_logs=True,
        connect_timeout=SOCKET_TIMEOUT,
        read_timeout=FTP_READ_TIMEOUT,
        hard_deadline=FTP_HARD_DEADLINE,
    )

    updates: Dict[str, Any] = {"last_heavy_poll_at": time.time()}
    if logs.get("batch_log_bytes"):
        pts_cnt, new_max_ts = _publish_program_and_curve(
            m_no=m_no,
            asset_id=asset_id,
            ip=ip,
            ftp_port=ftp_port,
            is_797=is_797,
            batch_no=batch_no or batch_ref,
            batch_ref=batch_ref,
            prog_no=int(state.get("prog_no") or 0),
            prog_name=str(state.get("prog_name") or ""),
            step_no=int(state.get("step_no") or 1),
            batch_log_bytes=logs["batch_log_bytes"],
            last_curve_ts=str(state.get("last_curve_ts") or ""),
            is_final=False,
        )
        updates["last_pr_size"] = int(logs.get("pr_size") or state.get("last_pr_size") or 0)
        if new_max_ts:
            updates["last_curve_ts"] = new_max_ts
        if pts_cnt > 0:
            logger.info(f"[{m_no}] P2 synced +{pts_cnt} delta curve point(s) for batch={batch_no or batch_ref}")

    if logs.get("alarms_log_bytes") or logs.get("events_log_bytes"):
        ae_upd = _publish_alarms_and_events(
            m_no=m_no,
            asset_id=asset_id,
            batch_no=batch_no or batch_ref,
            batch_ref=batch_ref,
            alarms_log_bytes=logs.get("alarms_log_bytes"),
            alarm_act_bytes=None,
            events_log_bytes=logs.get("events_log_bytes"),
            prev_state=state,
        )
        updates.update(ae_upd)
        if logs.get("alarms_size"):
            updates["last_alarms_size"] = int(logs["alarms_size"])
        if logs.get("events_size"):
            updates["last_events_size"] = int(logs["events_size"])

    store.save_machine_state(m_no, updates)


def handle_p0_finalize(job_payload: Dict[str, Any]) -> None:
    """Pulls final PR<old_batch>.LOG with is_final=True and marks the batch COMPLETED."""
    store = _get_state_store()
    job_id = job_payload.get("id")
    due = store.fetch_due_finalize_jobs(limit=50)
    job = next((j for j in due if int(j["id"]) == int(job_id)), None) if job_id is not None else None
    if job is None:
        return

    m_no = str(job["machine_no"])
    asset_id = str(job["asset_id"] or resolve_asset_id(m_no))
    ip = str(job["ip_address"])
    ftp_port = int(job["ftp_port"] or 21)
    is_797 = bool(job["is_797"])
    batch_no = str(job["batch_no"] or "")
    batch_ref = str(job["batch_ref"] or "")
    prog_no = int(job["prog_no"] or 0)

    logs = fetch_logs_if_grown(
        ip=ip,
        ftp_port=ftp_port,
        is_797=is_797,
        batch_candidates=unique_batch_candidates(batch_ref, batch_no),
        force_pr=True,
        include_status_logs=False,
        connect_timeout=SOCKET_TIMEOUT,
        read_timeout=FTP_READ_TIMEOUT,
        hard_deadline=FTP_HARD_DEADLINE,
    )

    if logs.get("batch_log_bytes"):
        pts_cnt, _ = _publish_program_and_curve(
            m_no=m_no,
            asset_id=asset_id,
            ip=ip,
            ftp_port=ftp_port,
            is_797=is_797,
            batch_no=batch_no or batch_ref,
            batch_ref=batch_ref,
            prog_no=prog_no,
            prog_name="",
            step_no=0,
            batch_log_bytes=logs["batch_log_bytes"],
            last_curve_ts="",
            is_final=True,
        )
        # Ensure COMPLETED in JetFlow DB
        if DB_URL:
            conn = None
            try:
                conn = _db_connect(DB_URL, connect_timeout=4)
                with conn.cursor() as cur:
                    reconcile_batch_lifecycle(
                        cur,
                        [{
                            "machine_no": m_no,
                            "ftp_status": "OK",
                            "status_act_readable": True,
                            "batch_ref": batch_ref,
                            "batch_no": batch_no,
                            "prog_no": prog_no,
                            "m_state": "IDLE",
                            "is_running": 0,
                            "is_paused": 0,
                            "is_program_end": 1,
                        }],
                    )
                conn.commit()
            except Exception as e:
                logger.debug(f"[{m_no}] Finalize DB commit warning: {e}")
            finally:
                if conn:
                    try:
                        conn.close()
                    except Exception:
                        pass
        store.mark_finalize_done(int(job["id"]))
        logger.info(f"[{m_no}] P0 FINALIZE DONE for batch={batch_no} ref={batch_ref} (curve_pts={pts_cnt})")
    else:
        status = store.reschedule_finalize_job(
            int(job["id"]),
            error_msg=str(logs.get("error") or "PR<batch>.LOG not readable yet"),
            backoff_sec=20.0,
        )
        logger.info(f"[{m_no}] P0 FINALIZE retry ({status}) for batch={batch_no} ref={batch_ref}")


def _execute_task(task: ScheduledTask) -> None:
    try:
        if task.lane == "FINALIZE":
            handle_p0_finalize(task.payload)
        elif task.lane == "FAST":
            handle_p1_fast_status(task.payload)
        elif task.lane == "HEAVY":
            handle_p2_heavy_logs(task.payload)
    except Exception as e:
        logger.warning(f"[{task.machine_no}] Task {task.lane} failed: {e}", exc_info=False)
    finally:
        _QUEUE.complete(task)


def _scheduler_loop() -> None:
    """Continuously refreshes machines and enqueues fair-ordered P0/P1/P2 jobs."""
    last_refresh = 0.0
    last_outbox_drain = 0.0
    last_stats_log = 0.0
    store = _get_state_store()

    while _running:
        now_m = time.monotonic()
        now_w = time.time()

        # 1. Refresh machine list periodically
        if (now_m - last_refresh) >= MACHINE_REFRESH_INTERVAL or not _MACHINE_CACHE:
            machines = get_active_machines()
            with _MACHINE_CACHE_LOCK:
                _MACHINE_CACHE.clear()
                for m in machines:
                    _MACHINE_CACHE[m["machine_no"].upper()] = m
            last_refresh = now_m
            logger.info(f"Loaded {len(machines)} active machine(s) into 3-lane scheduler.")

        # 2. Enqueue due P0 finalize jobs (durable across restarts)
        for job in store.fetch_due_finalize_jobs(limit=20, now=now_w):
            _QUEUE.enqueue(
                PRIORITY_FINALIZE,
                "FINALIZE",
                job["machine_no"],
                {"id": job["id"], "batch_no": job["batch_no"], "batch_ref": job["batch_ref"]},
            )

        # 3. Enqueue due P1 (fast) & P2 (heavy) jobs ordered fairly by oldest poll time
        with _MACHINE_CACHE_LOCK:
            snapshot = list(_MACHINE_CACHE.values())

        machine_states = [(m, store.get_machine_state(m["machine_no"])) for m in snapshot]
        machine_states.sort(key=lambda pair: float(pair[1].get("last_fast_poll_at") or 0.0))

        for idx, (m, st) in enumerate(machine_states):
            m_no = m["machine_no"]
            last_fast = float(st.get("last_fast_poll_at") or 0.0)
            if (now_w - last_fast) >= FAST_POLL_INTERVAL:
                # Slight stagger on initial cold start to protect Windows CE switches
                stagger = (idx * 0.08) if last_fast == 0.0 else 0.0
                _QUEUE.enqueue(PRIORITY_FAST, "FAST", m_no, m, due_at=now_m + stagger)

            life = str(st.get("lifecycle_state") or "IDLE").upper()
            last_heavy = float(st.get("last_heavy_poll_at") or 0.0)
            if life in ("RUNNING", "PAUSED") and (now_w - last_heavy) >= HEAVY_POLL_INTERVAL:
                _QUEUE.enqueue(PRIORITY_HEAVY, "HEAVY", m_no, m, due_at=now_m)

        # 4. Drain MQTT outbox periodically
        if _OUTBOX_WAKE.is_set() or (now_m - last_outbox_drain) >= 5.0:
            _OUTBOX_WAKE.clear()
            drained = drain_outbox_once(limit=50)
            if drained > 0:
                logger.info(f"Drained {drained} pending message(s) from SQLite outbox to EMQX.")
            last_outbox_drain = now_m

        # 5. Periodic queue health log
        if (now_m - last_stats_log) >= 60.0:
            qs = _QUEUE.stats()
            logger.info(
                f"Scheduler health | machines={len(snapshot)} | "
                f"P0={qs['p0_finalize']} P1={qs['p1_fast']} P2={qs['p2_heavy']} in_flight={qs['in_flight']} | "
                f"finalize_db={store.count_pending_finalizations()} outbox={store.count_outbox_pending()} mqtt={'UP' if _mqtt_connected else 'DOWN'}"
            )
            last_stats_log = now_m

        time.sleep(1.0)


def handle_shutdown(signum, frame):
    """Graceful shutdown handler for 24x7 service."""
    global _running, _mqtt_client
    logger.info(f"Signal {signum} received. Stopping DA-Batch-Worker gracefully...")
    _running = False
    if _mqtt_client:
        try:
            _mqtt_client.loop_stop()
            _mqtt_client.disconnect()
        except Exception:
            pass
    if _STATE_STORE:
        _STATE_STORE.close()
    sys.exit(0)


def main():
    signal.signal(signal.SIGINT, handle_shutdown)
    signal.signal(signal.SIGTERM, handle_shutdown)

    logger.info("=" * 64)
    logger.info("DA-Batch-Worker v2.0 — 3-Lane Priority Queue & Hard-Deadline FTP")
    logger.info(f"EMQX Broker      : {EMQX_HOST}:{EMQX_PORT}")
    logger.info(f"Intervals        : P1 fast={FAST_POLL_INTERVAL}s | P2 heavy={HEAVY_POLL_INTERVAL}s | workers={MAX_WORKERS}")
    logger.info(f"FTP Guardrails   : connect={SOCKET_TIMEOUT}s | read={FTP_READ_TIMEOUT}s | deadline={FTP_HARD_DEADLINE}s")
    logger.info(f"Debounce Policy  : idle_confirm={IDLE_CONFIRM_POLLS}x | fail_threshold={FAILURE_THRESHOLD_POLLS}x")
    logger.info(f"State Store (WAL): {STATE_DB_PATH}")
    logger.info("=" * 64)

    _get_state_store()
    init_mqtt()

    scheduler_thread = threading.Thread(target=_scheduler_loop, name="queue-scheduler", daemon=True)
    scheduler_thread.start()

    with ThreadPoolExecutor(max_workers=MAX_WORKERS, thread_name_prefix="ftp-worker") as executor:
        while _running:
            task = _QUEUE.pop_ready(timeout=0.5)
            if task is None:
                continue
            executor.submit(_execute_task, task)


if __name__ == "__main__":
    main()
