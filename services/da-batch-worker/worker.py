"""
DA-Batch-Worker (24x7 Dedicated Background File Ingestion Daemon)
Continuously polls factory dyeing controllers (SECOM 777 / 797) via FTP port 21:
- Reads STATUS.ACT  -> Decodes live batch, step, program & publishes to EMQX
- Reads PR<batch>.LOG -> Decodes cyclic process curve points & publishes to EMQX
- Reads ALARM.ACT & ALARMS.LOG -> Decodes active/historical alarms & publishes to EMQX

All data is strictly published to EMQX Message Broker (QoS 1).
Database persistence is decoupled and handled by the da-db-writer service.
"""

import os
import re
import sys
import time
import json
import yaml
import socket
import signal
import struct
import logging
import threading
from datetime import datetime, timezone, timedelta
from concurrent.futures import ThreadPoolExecutor, as_completed
from typing import Dict, Any, List, Optional

import psycopg2
import paho.mqtt.client as mqtt

from reader import SetexFolderReader

# Setup Logging
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    handlers=[logging.StreamHandler(sys.stdout)]
)
logger = logging.getLogger("da-batch-worker")

# Load Configuration
CONFIG_PATH = os.getenv("CONFIG_PATH", "config.yaml")
if not os.path.exists(CONFIG_PATH) and os.path.exists(os.path.join(os.path.dirname(__file__), "config.yaml")):
    CONFIG_PATH = os.path.join(os.path.dirname(__file__), "config.yaml")

try:
    with open(CONFIG_PATH, "r", encoding="utf-8") as f:
        CFG = yaml.safe_load(f)
except Exception as e:
    logger.warning(f"Could not load {CONFIG_PATH}, using defaults: {e}")
    CFG = {
        "worker": {"poll_interval_sec": 60, "max_workers": 6, "socket_timeout_sec": 0.35},
        "emqx": {"host": "192.168.100.30", "port": 1883, "username": "admin", "password": "sensorSMM!"},
        "database": {"url": "postgresql://postgres:sensorSMM!@192.168.100.30:5433/pt_smm_jetflow"}
    }

EMQX_HOST = os.getenv("EMQX_HOST", CFG["emqx"].get("host", "192.168.100.30"))
EMQX_PORT = int(os.getenv("EMQX_PORT", CFG["emqx"].get("port", 1883)))
EMQX_USER = os.getenv("EMQX_USER", CFG["emqx"].get("username", "admin"))
EMQX_PASS = os.getenv("EMQX_PASS", CFG["emqx"].get("password", "sensorSMM!"))
POLL_INTERVAL = int(os.getenv("POLL_INTERVAL_SEC", CFG["worker"].get("poll_interval_sec", 60)))
MAX_WORKERS = int(os.getenv("MAX_WORKERS", CFG["worker"].get("max_workers", 6)))
SOCKET_TIMEOUT = float(os.getenv("SOCKET_TIMEOUT_SEC", CFG["worker"].get("socket_timeout_sec", 0.35)))
AUTO_DISABLE_FTP_FAILURES = int(os.getenv("AUTO_DISABLE_FTP_FAILURES", CFG["worker"].get("auto_disable_ftp_failures", 0)))
DB_URL = os.getenv("DATABASE_URL", CFG["database"].get("url", ""))
SCADA_DB_URL = os.getenv(
    "SCADA_DATABASE_URL",
    re.sub(r"/pt_smm_jetflow(\?|$)", r"/pt_smm_scada\1", DB_URL) if DB_URL else "",
)

# Global State
_running = True
_mqtt_client: Optional[mqtt.Client] = None
_mqtt_connected = False
_LAST_EVENT_SIG_BY_MACHINE: Dict[str, str] = {}
_LAST_ALARM_SIG_BY_MACHINE: Dict[str, str] = {}
_LAST_ACT_ALARM_BY_MACHINE: Dict[str, Tuple[str, str]] = {}


def _db_connect(dsn: str, connect_timeout: int = 3, statement_timeout_ms: int = 8000):
    """Connects to PostgreSQL with bounded connect and statement timeouts to prevent worker hangs."""
    return psycopg2.connect(dsn, connect_timeout=connect_timeout, options=f"-c statement_timeout={statement_timeout_ms}")


def _ensure_mqtt_client() -> Optional[mqtt.Client]:
    """Returns active MQTT client, attempting reconnect if disconnected."""
    global _mqtt_client, _mqtt_connected
    if _mqtt_client is None:
        return init_mqtt()
    if not _mqtt_connected:
        try:
            _mqtt_client.reconnect()
        except Exception as e:
            logger.debug(f"EMQX reconnect attempt notice: {e}")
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


def resolve_asset_id(machine_no: str) -> str:
    """Standardizes asset code (e.g. 10B -> JF-LB-10, 10C -> JF-LC-10, 1A -> JF-LA-01)."""
    clean = (machine_no or '').strip().upper()
    digits = re.sub(r'[^0-9]', '', clean)
    letters = re.sub(r'[^A-Z]', '', clean)
    if digits:
        line = letters if len(letters) == 1 else 'B'
        return f"JF-L{line}-{int(digits):02d}"
    return f"JF-LB-{clean}"


def build_scada_program_steps(raw_steps: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Converts parsed PRG steps into the exact JSON format expected by pt_smm_scada Tabel proses."""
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
                if temp_sv is None and not bool(sub.get("is_sub")) and ("temperature ma" in p_name.lower() or "suhu" in p_name.lower() or "°c" in p_unit.lower()):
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
    Looks up program & all its steps from PostgreSQL (program_components + steps +
    step_functions + step_function_parameters). Returns None if not found or has 0 steps,
    so the caller knows to fall back to downloading .PRG via FTP and inserting it into DB.
    """
    if not DB_URL:
        return None
    clean_m = (machine_no or "").strip().upper()
    clean_name = re.sub(r"\s+", " ", (program_name or "").strip()).upper()
    clean_code = (program_code or "").strip().upper()
    p_no_str = str(int(prog_no)) if prog_no and int(prog_no) > 0 else ""

    conn = None
    try:
        conn = _db_connect(DB_URL, connect_timeout=3)
        cur = conn.cursor()

        row = None
        # 1. Exact match on same machine by number or normalized name
        if p_no_str:
            cur.execute("""
                SELECT pc.id, pc.number, pc.name
                FROM program_components pc
                WHERE pc.level = 1
                  AND UPPER(pc.machine_code) = %s
                  AND pc.number = %s
                  AND EXISTS (SELECT 1 FROM steps s WHERE s.parent_component_id = pc.id)
                LIMIT 1
            """, (clean_m, p_no_str))
            row = cur.fetchone()

        if not row and clean_name:
            cur.execute("""
                SELECT pc.id, pc.number, pc.name
                FROM program_components pc
                WHERE pc.level = 1
                  AND UPPER(pc.machine_code) = %s
                  AND UPPER(REGEXP_REPLACE(TRIM(pc.name), '\\s+', ' ', 'g')) = %s
                  AND EXISTS (SELECT 1 FROM steps s WHERE s.parent_component_id = pc.id)
                LIMIT 1
            """, (clean_m, clean_name))
            row = cur.fetchone()

        if not row and clean_code:
            cur.execute("""
                SELECT pc.id, pc.number, pc.name
                FROM program_components pc
                WHERE pc.level = 1
                  AND UPPER(pc.machine_code) = %s
                  AND (UPPER(TRIM(pc.number)) = %s OR UPPER(TRIM(pc.name)) = %s)
                  AND EXISTS (SELECT 1 FROM steps s WHERE s.parent_component_id = pc.id)
                LIMIT 1
            """, (clean_m, clean_code, clean_code))
            row = cur.fetchone()

        if not row:
            return None

        comp_id, db_prog_no, db_prog_name = row

        cur.execute("""
            SELECT s.id, s.position, s.label, s.summary_temp, s.summary_time_min,
                   sf.id, sf.resource_number, sf.function_number, sf.function_name, sf.comment,
                   sfp.function_parameter_number, sfp.value
            FROM steps s
            LEFT JOIN step_functions sf ON sf.step_id = s.id
            LEFT JOIN step_function_parameters sfp ON sfp.step_function_id = sf.id
            WHERE s.parent_component_id = %s
            ORDER BY s.position, sf.resource_number, sf.id, sfp.function_parameter_number
        """, (comp_id,))

        m_data = SetexFolderReader.load_machine_catalog(clean_m)
        func_cat = (m_data.get("functions") if m_data else None) or SetexFolderReader.get_function_catalog() or {}
        res_cat = (m_data.get("resources") if m_data else None) or SetexFolderReader._RESOURCES_CATALOG or {}

        steps_map: Dict[int, Dict[str, Any]] = {}
        funcs_map: Dict[int, Dict[str, Any]] = {}

        for (s_id, pos, lbl, s_temp, s_min, sf_id, res_no, func_no, func_name, sf_comment, p_num, p_val) in cur.fetchall():
            if s_id not in steps_map:
                steps_map[s_id] = {
                    "no": int(pos),
                    "label": lbl or "",
                    "summary_temp": float(s_temp) if s_temp is not None else None,
                    "summary_time_min": float(s_min) if s_min is not None else 0.0,
                    "func_ids": [],
                }
            if sf_id is not None:
                if sf_id not in funcs_map:
                    steps_map[s_id]["func_ids"].append(sf_id)
                    funcs_map[sf_id] = {
                        "slot": int(res_no or 1),
                        "func_id": int(func_no or 0),
                        "func_name": func_name or "",
                        "comment": sf_comment or "",
                        "params": [],
                    }
                if p_num is not None:
                    funcs_map[sf_id]["params"].append((int(p_num), float(p_val) if p_val is not None else 0.0))

        scada_steps = []
        for s_id in sorted(steps_map.keys(), key=lambda k: steps_map[k]["no"]):
            s_info = steps_map[s_id]
            slots = []
            main_func_id = 0
            main_step_name = ""
            temp_sv = s_info["summary_temp"]
            min_val = int(round(s_info["summary_time_min"] or 0))

            for sf_id in s_info["func_ids"]:
                fn = funcs_map[sf_id]
                fid = fn["func_id"]
                slot_no = fn["slot"]
                f_meta = func_cat.get(str(fid), {})
                fname = fn["func_name"] or f_meta.get("name") or SetexFolderReader.FALLBACK_FUNCTION_NAMES.get(fid) or f"Func {fid}"
                res_name = (res_cat.get(str(slot_no), {}) or {}).get("name") or ("main tank" if slot_no == 1 else f"Resource {slot_no}")

                if slot_no == 1:
                    main_func_id = fid
                    main_step_name = fname

                # Format parameters
                p_list = sorted(fn["params"], key=lambda x: x[0])
                p_specs = f_meta.get("params") or []
                params_out = []
                for p_idx, (_, pv) in enumerate(p_list):
                    if p_idx < len(p_specs):
                        ps = p_specs[p_idx]
                        p_name = ps.get("name") or f"P{p_idx + 1}"
                        p_unit = ps.get("unit") or ""
                    else:
                        if pv == 0.0:
                            continue
                        p_name = f"P{p_idx + 1}"
                        p_unit = ""
                    val_fmt = f"{int(pv)}" if float(pv).is_integer() else f"{pv:.1f}"
                    params_out.append({"name": p_name, "value": f"{val_fmt} {p_unit}".strip()})

                    if slot_no == 1 and temp_sv is None and ("temperature ma" in p_name.lower() or "suhu" in p_name.lower() or "°c" in p_unit.lower()):
                        if pv > 0:
                            temp_sv = int(pv) if float(pv).is_integer() else pv
                    if slot_no == 1 and min_val == 0 and ("time" in p_name.lower() or "waktu" in p_name.lower() or p_unit.lower() == "min"):
                        if pv > 0:
                            min_val = int(round(pv))

                slots.append({
                    "func": fname,
                    "main": slot_no == 1,
                    "slot": slot_no,
                    "params": params_out,
                    "func_id": fid,
                    "resource": res_name,
                })

            lbl = s_info["label"]
            comment = lbl if (lbl and not lbl.lower().startswith("langkah ")) else None
            scada_steps.append({
                "no": s_info["no"],
                "sv": int(temp_sv) if (temp_sv is not None and float(temp_sv).is_integer()) else temp_sv,
                "min": min_val,
                "step": main_step_name or lbl or f"Step #{s_info['no']}",
                "slots": slots,
                "comment": comment,
                "func_id": main_func_id,
                "hold_min": 0,
                "protect_min": 0,
            })

        if not scada_steps:
            return None

        return {
            "program_no": str(db_prog_no),
            "program_name": db_prog_name or program_name,
            "scada_steps": scada_steps,
        }
    except Exception as e:
        logger.debug(f"load_program_from_db error for {clean_m}: {e}")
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
    Persists a newly downloaded .PRG program and all its steps/functions/parameters into
    PostgreSQL (program_components + steps + step_functions + step_function_parameters)
    so future cycles read directly from DB without downloading .PRG over FTP again.
    """
    if not DB_URL or not raw_steps:
        return False
    clean_m = (machine_no or "").strip().upper()
    p_no_str = str(int(prog_no)) if prog_no and int(prog_no) > 0 else "0"
    p_name = (program_name or f"M_{int(prog_no or 0):04d}").strip()[:255]

    conn = None
    try:
        conn = _db_connect(DB_URL, connect_timeout=4)
        cur = conn.cursor()

        # Upsert ProgramComponent (Level 1) per machine_code + number
        cur.execute("""
            SELECT id FROM program_components
            WHERE level = 1 AND UPPER(machine_code) = %s AND number = %s
            LIMIT 1
        """, (clean_m, p_no_str))
        existing = cur.fetchone()
        if existing:
            comp_id = existing[0]
            cur.execute("""
                UPDATE program_components
                SET name = %s, modification_time = NOW()
                WHERE id = %s
            """, (p_name, comp_id))
            # Clear old steps before re-inserting
            cur.execute("""
                DELETE FROM step_function_parameters
                WHERE step_function_id IN (
                    SELECT sf.id FROM step_functions sf
                    JOIN steps s ON s.id = sf.step_id
                    WHERE s.parent_component_id = %s
                )
            """, (comp_id,))
            cur.execute("""
                DELETE FROM step_functions
                WHERE step_id IN (SELECT id FROM steps WHERE parent_component_id = %s)
            """, (comp_id,))
            cur.execute("DELETE FROM steps WHERE parent_component_id = %s", (comp_id,))
        else:
            cur.execute("""
                INSERT INTO program_components (level, type, number, name, hidden, machine_code, content_type, creation_time, modification_time)
                VALUES (1, 1, %s, %s, FALSE, %s, 0, NOW(), NOW())
                RETURNING id
            """, (p_no_str, p_name, clean_m))
            comp_id = cur.fetchone()[0]

        for st in raw_steps:
            step_no = int(st.get("no") or 1)
            label = str(st.get("comment") or st.get("name") or f"Langkah {step_no}")[:100]
            set_time = float(st.get("set_time") or 0.0)
            temp_sv = None
            water_l = 0.0

            sub_steps = st.get("sub_steps") or []
            for sub in sub_steps:
                if not sub.get("is_sub"):
                    for p in sub.get("params") or []:
                        pn = str(p.get("name") or "").lower()
                        pu = str(p.get("unit") or "").lower()
                        pv = p.get("value")
                        try:
                            fv = float(pv)
                        except Exception:
                            continue
                        if temp_sv is None and ("temperature ma" in pn or "suhu" in pn or "°c" in pu) and fv > 0:
                            temp_sv = fv
                        if water_l == 0.0 and ("fill quantity" in pn or "volume" in pn or pu == "l") and fv > 0:
                            water_l = fv

            cur.execute("""
                INSERT INTO steps (position, parent_component_id, label, summary_temp, summary_time_min, summary_water_l)
                VALUES (%s, %s, %s, %s, %s, %s)
                RETURNING id
            """, (step_no, comp_id, label, temp_sv, set_time, water_l))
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

                for p_idx, p in enumerate(sub.get("params") or []):
                    try:
                        fv = float(p.get("value") or 0.0)
                    except Exception:
                        fv = 0.0
                    cur.execute("""
                        INSERT INTO step_function_parameters (step_function_id, function_parameter_number, attribute, value)
                        VALUES (%s, %s, 0, %s)
                    """, (sf_id, p_idx + 1, fv))

        # Sinkronkan status batch (QUEUED -> RUNNING -> COMPLETED) berdasarkan STATUS.ACT & Program End
        sync_batch_lifecycle_in_db(cur, results)

        conn.commit()
        logger.info(
            f"Auto-synced program #{p_no_str} ({p_name}, {len(raw_steps)} steps) for {clean_m} into PostgreSQL "
            f"— future cycles will read from DB without downloading .PRG."
        )
        return True
    except Exception as e:
        if conn:
            try:
                conn.rollback()
            except Exception:
                pass
        logger.warning(f"Failed to auto-save PRG program #{p_no_str} for {clean_m} to PostgreSQL: {e}")
        return False
    finally:
        if conn:
            try:
                conn.close()
            except Exception:
                pass


def load_program_from_db(
    machine_no: str,
    prog_no: int = 0,
    program_name: str = "",
    program_code: str = "",
) -> Optional[Dict[str, Any]]:
    """
    Looks up program & steps in PostgreSQL (program_components + steps + step_functions + step_function_parameters).
    Returns SCADA-ready program dict if found with steps, else None (triggering one-time FTP .PRG download & DB insert).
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
        # 1. Exact match on same machine_code ONLY (by number AND/OR name) — never match across different machines!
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
            # Guard: if STATUS.ACT also reports a program_name, verify DB program name matches it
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

        # Load function/resource catalog for human-readable names & units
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

            ordered_funcs = sorted(st["funcs"].values(), key=lambda x: x["slot"])
            for f_obj in ordered_funcs:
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
    Inserts a newly downloaded .PRG program and all its steps/functions/parameters into PostgreSQL
    (program_components, steps, step_functions, step_function_parameters) so future cycles read from DB.
    """
    if not DB_URL or not raw_steps:
        return False
    clean_m = (machine_no or "").strip().upper().replace("MESIN_", "")
    p_no_str = str(prog_no) if prog_no and prog_no > 0 else "0"
    p_name = (program_name or f"PROGRAM #{p_no_str}").strip()[:255]

    conn = None
    try:
        conn = _db_connect(DB_URL, connect_timeout=4)
        cur = conn.cursor()

        # Check existing ProgramComponent on this machine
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
            # Delete old child rows cleanly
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
            label = (st.get("comment") or f"Langkah {step_no}")[:100]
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

        # Sinkronkan status batch (QUEUED -> RUNNING -> COMPLETED) berdasarkan STATUS.ACT & Program End
        sync_batch_lifecycle_in_db(cur, results)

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


def is_controller_online(ip: str, port: int = 21, timeout: float = SOCKET_TIMEOUT) -> bool:
    """Rapid non-blocking socket check to prevent waiting on offline machines."""
    if not ip or ip in ("127.0.0.1", "0.0.0.0", "localhost"):
        return False
    try:
        with socket.create_connection((ip, port), timeout=timeout):
            return True
    except Exception:
        return False


def get_active_machines() -> List[Dict[str, Any]]:
    """Retrieves list of factory machines from DB, with fallback to local config workspace."""
    machines = []
    # 1. Try PostgreSQL machines table
    if DB_URL:
        try:
            conn = _db_connect(DB_URL, connect_timeout=3)
            cur = conn.cursor()
            cur.execute("ALTER TABLE machines ADD COLUMN IF NOT EXISTS scan_ftp BOOLEAN DEFAULT TRUE;")
            conn.commit()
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
                    "current_batch": str(row[4]) if row[4] else ""
                })
            conn.close()
        except Exception as e:
            logger.debug(f"DB query notice (using fallback if any): {e}")

    # 2. Fallback to scanning WORKSPACE_PROGRAM_MESIN
    if not machines:
        workspace_dirs = [
            "WORKSPACE_PROGRAM_MESIN",
            "../../WORKSPACE_PROGRAM_MESIN",
            os.path.join(os.path.dirname(__file__), "..", "..", "WORKSPACE_PROGRAM_MESIN")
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
                                        "current_batch": ""
                                    })
                        except Exception:
                            pass
                if machines:
                    break

    # Default fallback
    if not machines:
        machines = [{"machine_no": "10B", "ip_address": "172.16.110.160", "ftp_port": 21, "controller_type": "SETEX SECOM 777", "current_batch": "072162"}]

    # Filter target machines jika ditentukan di config (misal: hanya 10B)
    target_env = os.getenv("TARGET_MACHINES", "")
    target_list = [x.strip() for x in target_env.split(",") if x.strip()] if target_env else CFG.get("worker", {}).get("target_machines", [])
    if target_list:
        machines = [m for m in machines if m["machine_no"] in target_list]

    return machines


_WIB_TZ = timezone(timedelta(hours=7))
_LAST_STATUS_ACT_STATE: Dict[str, Dict[str, Any]] = {}
_LAST_STATUS_ACT_LOCK = threading.Lock()


def detect_act_interventions(
    machine_no: str,
    st: Dict[str, Any],
    act_alarm: Optional[Dict[str, Any]] = None,
    now_wib: Optional[datetime] = None,
) -> List[Dict[str, Any]]:
    """
    Detects operator interventions from STATUS.ACT by checking:
    1. Live parameter diff (val_b changed vs previous poll on same batch + step + func_id)
    2. Recipe override within STATUS.ACT (val_a != val_b on first observation of a step)
    3. Step jump back or skip forward on the same batch
    Returns a non-empty list ONLY when an operator change actually occurs.
    """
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
    same_step_func = bool(
        same_batch
        and prev.get("step_no") == step_no
        and prev.get("func_id") == func_id
    )

    # 1. Step jump / skip on same batch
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

    # 2. Parameter changes (live diff or override val_a != val_b)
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
            # First time observing this (batch, step, func): check direct recipe override val_a != val_b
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
    """
    Checks last known machine/batch state in PostgreSQL when FTP is unreachable.
    Returns whether there is an active batch and whether its last known step was Program End.
    """
    info: Dict[str, Any] = {
        "batch_no": "",
        "batch_ref": "",
        "step_no": 0,
        "machine_status": "",
        "is_program_end": False,
        "has_active_batch": False,
    }
    fb = (fallback_batch or "").strip()
    if fb.upper() in ("", "000000", "UNKNOWN", "-"):
        fb = ""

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
                    cb = (row[0] or "").strip()
                    if cb.upper() not in ("", "000000", "UNKNOWN", "-"):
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
                            s_num = int(st_item.get("step_no") or st_item.get("step") or 0)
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

                cur.execute(
                    """
                    SELECT tag_code, value_number
                    FROM tag_latest
                    WHERE asset_id = %s
                      AND tag_code IN (%s, %s);
                    """,
                    (
                        asset_id,
                        f"SMM.{asset_id}.MACHINE.PROGRAM_END_ST",
                        f"SMM.{asset_id}.MACHINE.ACTIVE_FUNCTION_CODE",
                    ),
                )
                for tc, val in cur.fetchall():
                    if tc.endswith("PROGRAM_END_ST") and val is not None and int(val) > 0:
                        info["is_program_end"] = True
                    elif tc.endswith("ACTIVE_FUNCTION_CODE") and val is not None and int(val) == 2:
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
    """Publishes IDLE, COMPLETED, or FTP_UNREACHABLE status to EMQX when STATUS.ACT is unavailable."""
    global _mqtt_client
    _mqtt_client = _ensure_mqtt_client()
    if not _mqtt_client:
        return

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
        _mqtt_client.publish(topic_status, json.dumps(payload), qos=1, retain=True)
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
    _mqtt_client.publish(topic_status, json.dumps(payload), qos=1, retain=True)


def process_single_machine(m: Dict[str, Any]) -> Dict[str, Any]:
    """Worker task: connects to machine FTP, parses binary structures, publishes to EMQX."""
    m_no = m["machine_no"]
    ip = m["ip_address"]
    ftp_port = m.get("ftp_port", 21)
    asset_id = resolve_asset_id(m_no)
    is_797 = "797" in str(m.get("controller_type", "")).upper() or m_no.upper().startswith("DA")
    t0 = time.time()

    if not is_controller_online(ip, ftp_port):
        err_msg = f"Port FTP {ftp_port} tidak merespons (offline atau timeout {SOCKET_TIMEOUT}s)."
        _publish_ftp_fallback_status(m_no, asset_id, m.get("current_batch") or "", True, err_msg)
        return {
            "machine_no": m_no,
            "ip_address": ip,
            "ftp_port": ftp_port,
            "status": "offline",
            "can_read_ftp": False,
            "ftp_status": "FAILED",
            "failure_category": "FTP_OFFLINE_OR_TIMEOUT",
            "error_detail": err_msg,
            "status_act_readable": False,
            "batch": "",
            "step": 0,
            "points": 0,
            "latency_ms": round((time.time() - t0) * 1000, 1),
        }

    bundle = None
    try:
        bundle = SetexFolderReader.fetch_live_controller_bundle(
            ip=ip,
            ftp_port=ftp_port,
            is_797=is_797,
            batch_no_hint=m.get("current_batch") or "",
            timeout=3.5,
            db_program_loader=lambda p_no, p_name, p_code: load_program_from_db(m_no, p_no, p_name, p_code),
        )
    except Exception as e:
        err_msg = f"Error saat koneksi/baca FTP: {str(e).strip() or type(e).__name__}"
        _publish_ftp_fallback_status(m_no, asset_id, m.get("current_batch") or "", True, err_msg)
        return {
            "machine_no": m_no,
            "ip_address": ip,
            "ftp_port": ftp_port,
            "status": "error",
            "can_read_ftp": False,
            "ftp_status": "FAILED",
            "failure_category": "FTP_ERROR",
            "error_detail": err_msg,
            "status_act_readable": False,
            "batch": "",
            "step": 0,
            "points": 0,
            "latency_ms": round((time.time() - t0) * 1000, 1),
        }

    if not bundle:
        err_msg = "Port FTP terbuka, tetapi gagal login atau tidak ada data yang terbaca dari kontroler."
        _publish_ftp_fallback_status(m_no, asset_id, m.get("current_batch") or "", True, err_msg)
        return {
            "machine_no": m_no,
            "ip_address": ip,
            "ftp_port": ftp_port,
            "status": "no_data",
            "can_read_ftp": False,
            "ftp_status": "FAILED",
            "failure_category": "FTP_NO_DATA",
            "error_detail": err_msg,
            "status_act_readable": False,
            "batch": "",
            "step": 0,
            "points": 0,
            "latency_ms": round((time.time() - t0) * 1000, 1),
        }

    global _mqtt_client
    _mqtt_client = _ensure_mqtt_client()
    if not _mqtt_client:
        return {
            "machine_no": m_no,
            "ip_address": ip,
            "ftp_port": ftp_port,
            "status": "mqtt_unavailable",
            "can_read_ftp": bool(bundle.get("status_bytes")) or bool(bundle.get("status_act_missing")),
            "ftp_status": "OK" if bundle.get("status_bytes") else ("IDLE" if bundle.get("status_act_missing") else "PARTIAL"),
            "failure_category": "OK" if bundle.get("status_bytes") else ("NO_ACTIVE_BATCH" if bundle.get("status_act_missing") else "STATUS_ACT_NOT_FOUND"),
            "error_detail": "FTP terbaca, namun EMQX broker sedang tidak tersedia.",
            "status_act_readable": bool(bundle.get("status_bytes")),
            "batch": "",
            "step": 0,
            "points": 0,
            "latency_ms": round((time.time() - t0) * 1000, 1),
        }

    # 1. Parse STATUS.ACT & ALARM.ACT
    batch_no = ""
    batch_ref = ""
    step_no = 1
    prog_no = "1"
    prog_name = ""
    m_state = "ONLINE"
    is_running_flag = 0
    is_paused_flag = 0
    is_program_end_flag = 0
    act_alarm_parsed = None
    if bundle.get("alarm_bytes"):
        act_alarm_parsed = SetexFolderReader.read_alarm_act(raw_bytes=bundle["alarm_bytes"], machine_no=m_no)

    if bundle.get("status_bytes"):
        st = SetexFolderReader.read_status_act(folder_path="", ip=ip, ftp_port=ftp_port, raw_bytes=bundle["status_bytes"], machine_no=m_no)
        raw_cur = st.get("current_batch") or ""
        batch_ref = st.get("batch_ref") or ("" if raw_cur == "UNKNOWN" else raw_cur)
        batch_no = st.get("batch_no") or batch_ref
        if not batch_no or batch_no == "000000":
            m_state = "IDLE"
        else:
            m_state = st.get("status") or "RUNNING"
        step_no = st.get("current_step") or 1
        prog_no = st.get("prog_no") or "1"
        prog_name = st.get("program_name") or st.get("program_code") or ""
        is_running_flag = int(st.get("is_running") or 0)
        is_paused_flag = int(st.get("is_paused") or 0)
        is_program_end_flag = int(st.get("is_program_end") or 0)
        intervention_events = detect_act_interventions(m_no, st, act_alarm=act_alarm_parsed)

        # Publish lean Status + Machine Run-State indicators from STATUS.ACT to EMQX
        topic_status = f"smm/jetflow/{asset_id}/status"
        payload_status: Dict[str, Any] = {
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "gateway_id": "da-batch-worker",
            "asset_id": asset_id,
            "machine_id": m_no,
            "connection_status": "ONLINE" if m_state in ("RUNNING", "PAUSED", "IDLE", "ONLINE") else "OFFLINE",
            "machine_state": m_state,
            "batch_no": batch_no,
            "batch_ref": batch_ref,
            "step_no": step_no,
            "program_no": str(prog_no),
            "program_code": st.get("program_code") or "",
            "program_name": prog_name,
            "is_running": int(st.get("is_running") or 0),
            "is_paused": int(st.get("is_paused") or 0),
            "is_program_end": int(st.get("is_program_end") or 0),
            "run_mode_code": int(st.get("run_mode_code") or 0),
            "block_state": int(st.get("block_state") or 0),
            "function_code": int(st.get("function_code") or 0),
        }
        if intervention_events:
            payload_status["intervention_events"] = intervention_events
        _mqtt_client.publish(topic_status, json.dumps(payload_status), qos=1, retain=True)

    # 1a. Extract Batch Production Metadata, Per-Step Actuals, Operator Timeline, Alarms, Overrides & Summary from PR<batch>.LOG
    pr_meta = {
        "batch_info": {},
        "step_actuals": {},
        "operator_timeline": [],
        "batch_alarms": [],
        "setpoint_overrides": [],
        "batch_summary": {},
        "intervent_active": 0,
    }
    base_recipe_steps = (bundle.get("db_program") or {}).get("scada_steps") or None
    if bundle.get("batch_log_bytes"):
        try:
            pr_meta = SetexFolderReader.parse_pr_log_metadata_and_steps(
                bundle["batch_log_bytes"],
                recipe_steps=base_recipe_steps,
                machine_no=m_no,
            )
        except Exception as me:
            logger.debug(f"PR metadata parse notice for {m_no}: {me}")

    def _enrich_steps_with_actuals(steps_list: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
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

    # 1b. Publish Recipe Steps + Operator Audit Intelligence for SCADA & Open OrgaTEX
    #     Prioritas #1: .PRG asli dari controller (FTP / cache per mesin+batch+prog_no) agar nama program & step selalu akurat.
    #     Fallback #2: DB program_components hanya jika .PRG tidak tersedia di FTP.
    if bundle.get("prg_bytes") and batch_no:
        try:
            pb = bundle["prg_bytes"]
            real_prog_no = struct.unpack_from("<H", pb, 8)[0] if len(pb) >= 10 else 0
            real_prog_name = pb[10:31].split(b"\0")[0].decode("cp1252", errors="ignore").strip() if len(pb) >= 31 else ""
            effective_prog_no = real_prog_no if 1 <= real_prog_no <= 9999 else (int(prog_no) if str(prog_no).isdigit() else 0)
            effective_prog_name = real_prog_name or prog_name

            raw_steps = SetexFolderReader.parse_prg_steps(pb, machine_no=m_no)
            if raw_steps:
                # Auto-sync ke PostgreSQL saat pertama kali download .PRG untuk batch ini
                if not bundle.get("prg_from_cache"):
                    save_prg_steps_to_db(m_no, effective_prog_no, effective_prog_name, raw_steps)

                built_steps = build_scada_program_steps(raw_steps)
                # Re-run setpoint override detection now that we have recipe steps
                if bundle.get("batch_log_bytes") and not base_recipe_steps:
                    try:
                        pr_meta = SetexFolderReader.parse_pr_log_metadata_and_steps(
                            bundle["batch_log_bytes"],
                            recipe_steps=built_steps,
                            machine_no=m_no,
                        )
                    except Exception:
                        pass

                scada_steps = _enrich_steps_with_actuals(built_steps)
                topic_prog = f"smm/jetflow/{asset_id}/batch_program"
                payload_prog = {
                    "gateway_id": "da-batch-worker",
                    "asset_id": asset_id,
                    "machine_no": m_no,
                    "batch_no": batch_no,
                    "batch_ref": batch_ref,
                    "program_no": str(effective_prog_no),
                    "program_name": effective_prog_name,
                    "program_file": f"M_{effective_prog_no:04d}.PRG" if effective_prog_no > 0 else "",
                    "program_source": "SETEX_FTP_PRG",
                    "current_step": int(step_no),
                    "total_steps": len(scada_steps),
                    "batch_info": pr_meta.get("batch_info") or {},
                    "operator_timeline": pr_meta.get("operator_timeline") or [],
                    "setpoint_overrides": pr_meta.get("setpoint_overrides") or [],
                    "batch_alarms": pr_meta.get("batch_alarms") or [],
                    "batch_summary": pr_meta.get("batch_summary") or {},
                    "has_pr_log": bool(bundle.get("batch_log_bytes") and pr_meta.get("batch_summary")),
                    "intervent_active": int(pr_meta.get("intervent_active") or 0),
                    "program": scada_steps,
                }
                _mqtt_client.publish(topic_prog, json.dumps(payload_prog), qos=1)
        except Exception as pe:
            logger.debug(f"PRG parse notice for {m_no}: {pe}")
    elif batch_no and bundle.get("db_program"):
        db_p = bundle["db_program"]
        scada_steps = _enrich_steps_with_actuals(list(db_p.get("scada_steps") or []))
        if scada_steps:
            db_pno_str = str(db_p.get("program_no") or prog_no)
            prog_int = int(db_pno_str) if db_pno_str.isdigit() else 0
            topic_prog = f"smm/jetflow/{asset_id}/batch_program"
            payload_prog = {
                "gateway_id": "da-batch-worker",
                "asset_id": asset_id,
                "machine_no": m_no,
                "batch_no": batch_no,
                "batch_ref": batch_ref,
                "program_no": db_pno_str,
                "program_name": db_p.get("program_name") or prog_name,
                "program_file": f"M_{prog_int:04d}.PRG" if prog_int > 0 else "",
                "program_source": "DATABASE_PROGRAM_STUDIO",
                "current_step": int(step_no),
                "total_steps": len(scada_steps),
                "batch_info": pr_meta.get("batch_info") or {},
                "operator_timeline": pr_meta.get("operator_timeline") or [],
                "setpoint_overrides": pr_meta.get("setpoint_overrides") or [],
                "batch_alarms": pr_meta.get("batch_alarms") or [],
                "batch_summary": pr_meta.get("batch_summary") or {},
                "has_pr_log": bool(bundle.get("batch_log_bytes") and pr_meta.get("batch_summary")),
                "intervent_active": int(pr_meta.get("intervent_active") or 0),
                "program": scada_steps,
            }
            _mqtt_client.publish(topic_prog, json.dumps(payload_prog), qos=1)

    # 2. Parse PR<batch>.LOG
    points_count = 0
    if bundle.get("batch_log_bytes"):
        pts = SetexFolderReader.parse_cyclic_log_bytes(bundle["batch_log_bytes"])
        if pts:
            points_count = len(pts)
            topic_curve = f"smm/jetflow/{asset_id}/batch_curve"
            payload_curve = {
                "gateway_id": "da-batch-worker",
                "asset_id": asset_id,
                "machine_no": m_no,
                "batch_no": batch_no,
                "batch_ref": batch_ref,
                "points": [
                    {
                        "log_timestamp": pt["timestamp"].isoformat() if isinstance(pt["timestamp"], datetime) else str(pt["timestamp"]),
                        "machine_no": m_no,
                        "batch_ref_no": batch_ref or batch_no,
                        "temp_pv": float(pt.get("temp_pv", 0.0) or 0.0),
                        "temp_sp": float(pt.get("temp_sp", 0.0) or 0.0),
                        "temp_pt100_t2": float(pt.get("temp_pt100_t2", 0.0) or 0.0),
                        "pump_speed_percent": float(pt.get("pump_speed_percent", 85.0) or 85.0),
                        "reel_speed_mpm": float(pt.get("reel_speed_mpm", 240.0) or 240.0),
                        "vessel_pressure_bar": float(pt.get("vessel_pressure_bar", 0.0) or 0.0),
                        "step_no": int(pt.get("step_no", 1) or 1),
                        "raw_digital_bits": int(pt.get("raw_digital_bits", 0) or 0)
                    }
                    for pt in pts
                ]
            }
            _mqtt_client.publish(topic_curve, json.dumps(payload_curve), qos=1)

    # 3. Parse ALARM.ACT & ALARMS.LOG (only latest/new alarms, never re-send old history every poll)
    alarms_list = []
    from_alarms_log = False
    if bundle.get("alarms_log_bytes"):
        from_alarms_log = True
        alarms_list = SetexFolderReader.read_alarms_log(raw_bytes=bundle["alarms_log_bytes"], limit=30, machine_no=m_no)
    elif bundle.get("alarm_bytes"):
        act_alarm = SetexFolderReader.read_alarm_act(raw_bytes=bundle["alarm_bytes"], machine_no=m_no)
        if act_alarm.get("is_alarm_active") and act_alarm.get("active_alarms"):
            alarms_list = act_alarm["active_alarms"]
        else:
            _LAST_ACT_ALARM_BY_MACHINE.pop(m_no, None)

    if alarms_list:
        now_dt = datetime.now()
        cutoff_dt = now_dt - timedelta(hours=24)
        enriched_alarms = []
        for al in alarms_list:
            code_str = str(al.get("alarm_code") or "").strip()
            if code_str in ("", "0", "65535"):
                continue
            ts_raw = str(al.get("alarm_timestamp") or al.get("timestamp") or "").strip()
            if not ts_raw:
                continue
            if not from_alarms_log:
                prev_act = _LAST_ACT_ALARM_BY_MACHINE.get(m_no)
                if prev_act and prev_act[0] == code_str:
                    ts_raw = prev_act[1]
                else:
                    _LAST_ACT_ALARM_BY_MACHINE[m_no] = (code_str, ts_raw)
            if "T" not in ts_raw and " " in ts_raw:
                ts_raw = ts_raw.replace(" ", "T")
            ts_naive_str = ts_raw.split("+", 1)[0].replace("Z", "")
            try:
                al_dt = datetime.strptime(ts_naive_str, "%Y-%m-%dT%H:%M:%S")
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
            enriched_alarms.append(item)

        if enriched_alarms:
            top_al = enriched_alarms[0]
            top_alarm_sig = f"{top_al['alarm_timestamp']}|{top_al['alarm_code']}"
            prev_alarm_sig = _LAST_ALARM_SIG_BY_MACHINE.get(m_no)
            if top_alarm_sig != prev_alarm_sig:
                _LAST_ALARM_SIG_BY_MACHINE[m_no] = top_alarm_sig
                to_send = enriched_alarms
                if prev_alarm_sig:
                    prev_ts = prev_alarm_sig.split("|", 1)[0]
                    newer = [a for a in enriched_alarms if a["alarm_timestamp"] > prev_ts]
                    if newer:
                        to_send = newer
                topic_alarm = f"smm/jetflow/{asset_id}/alarms"
                payload_alarms = {
                    "asset_id": asset_id,
                    "machine_id": m_no,
                    "alarms": to_send,
                }
                _mqtt_client.publish(topic_alarm, json.dumps(payload_alarms), qos=1)

    # 4. Parse EVENTS.LOG (latest 100 records: Intervent, Operator Call, Alarm lifecycle)
    if bundle.get("events_log_bytes"):
        events_list = SetexFolderReader.read_events_log(
            raw_bytes=bundle["events_log_bytes"], limit=100, machine_no=m_no
        )
        if events_list:
            top_ev = events_list[0]
            top_sig = f"{top_ev.get('timestamp')}|{top_ev.get('seq_no')}|{top_ev.get('category')}|{top_ev.get('code')}|{top_ev.get('state')}"
            prev_sig = _LAST_EVENT_SIG_BY_MACHINE.get(m_no)
            if top_sig != prev_sig:
                _LAST_EVENT_SIG_BY_MACHINE[m_no] = top_sig
                events_to_send = events_list
                if prev_sig:
                    prev_ev_ts = prev_sig.split("|", 1)[0]
                    events_to_send = [ev for ev in events_list if str(ev.get("timestamp") or "") >= prev_ev_ts] or events_list[:5]
                topic_events = f"smm/jetflow/{asset_id}/events"
                payload_events = {
                    "asset_id": asset_id,
                    "machine_id": m_no,
                    "batch_no": batch_no or (top_ev.get("batch_no") or ""),
                    "events": events_to_send,
                }
                _mqtt_client.publish(topic_events, json.dumps(payload_events), qos=1)

    dur = time.time() - t0
    has_status_act = bool(bundle.get("status_bytes"))
    bundle_err = str(bundle.get("error") or "").strip()

    if has_status_act:
        ftp_status = "OK"
        fail_cat = "OK"
        err_detail = f"FTP normal — STATUS.ACT terbaca ({len(bundle['status_bytes'])} bytes), {points_count} titik kurva."
    elif bundle_err:
        ftp_status = "FAILED"
        low_err = bundle_err.lower()
        if "429" in bundle_err:
            fail_cat = "FTP_429_TOO_MANY_CONN"
        elif "421" in bundle_err or "cool-down" in low_err or "too many" in low_err:
            fail_cat = "FTP_421_TOO_MANY_CONN"
        elif "530" in bundle_err or "login" in low_err:
            fail_cat = "FTP_LOGIN_FAILED"
        elif "refused" in low_err:
            fail_cat = "FTP_REFUSED"
        elif "timed out" in low_err or "timeout" in low_err:
            fail_cat = "FTP_TIMEOUT"
        else:
            fail_cat = "FTP_ERROR"
        err_detail = bundle_err
    elif bundle.get("status_act_missing"):
        # Folder STATUS terbaca, tetapi STATUS.ACT tidak ada -> kontroler tidak sedang menjalankan batch.
        ftp_status = "IDLE"
        fail_cat = "NO_ACTIVE_BATCH"
        err_detail = (
            f"FTP normal — folder {bundle.get('status_dir') or 'STATUS'} terbaca, "
            "STATUS.ACT tidak ada karena tidak ada batch aktif di mesin."
        )
    else:
        ftp_status = "PARTIAL"
        fail_cat = "STATUS_ACT_NOT_FOUND"
        retr_err = str(bundle.get("status_retr_error") or "").strip()
        if not bundle.get("status_dir"):
            err_detail = "FTP terhubung, tetapi folder STATUS tidak ditemukan di kontroler."
        else:
            err_detail = "FTP terhubung, tetapi file STATUS.ACT tidak terbaca."
        if retr_err:
            err_detail += f" ({retr_err})"

    is_idle = ftp_status == "IDLE"
    ftp_readable = has_status_act or is_idle

    if not has_status_act:
        if bundle_err:
            _publish_ftp_fallback_status(m_no, asset_id, m.get("current_batch") or "", True, err_detail)
        elif is_idle:
            _publish_ftp_fallback_status(m_no, asset_id, m.get("current_batch") or "", False, err_detail)

    return {
        "machine_no": m_no,
        "ip_address": ip,
        "ftp_port": ftp_port,
        "status": "success" if has_status_act else ("idle" if is_idle else ("error" if bundle_err else "partial")),
        "can_read_ftp": ftp_readable,
        "ftp_status": ftp_status,
        "failure_category": fail_cat,
        "error_detail": err_detail,
        "status_act_readable": has_status_act,
        "batch": batch_no,
        "batch_ref": batch_ref,
        "batch_no": batch_no,
        "m_state": m_state,
        "is_running": is_running_flag,
        "is_paused": is_paused_flag,
        "is_program_end": is_program_end_flag,
        "step": step_no,
        "points": points_count,
        "alarms": len(alarms_list),
        "duration_sec": round(dur, 2),
        "latency_ms": round(dur * 1000, 1),
    }


def sync_batch_lifecycle_in_db(cur, results: List[Dict[str, Any]]) -> None:
    """
    Sinkronisasi otomatis status batch_headers & machine_queues berdasarkan STATUS.ACT:
    - Batch aktif diproses (is_running / is_paused, bukan Program End) -> status menjadi 'RUNNING'
      dan batch lain pada mesin yang sama yang sebelumnya 'RUNNING' menjadi 'COMPLETED'.
    - Program End (is_program_end == 1) atau mesin IDLE -> batch 'RUNNING' pada mesin tsb menjadi 'COMPLETED'.
    """
    for r in results:
        m_no = str(r.get("machine_no") or "").strip().upper()
        if not m_no:
            continue

        ftp_status = str(r.get("ftp_status") or "").strip().upper()
        has_status_act = bool(r.get("status_act_readable", False))
        is_idle = ftp_status == "IDLE"
        is_program_end = bool(r.get("is_program_end"))
        is_running = bool(r.get("is_running"))
        is_paused = bool(r.get("is_paused"))
        m_state = str(r.get("m_state") or "").strip().upper()

        b_ref = str(r.get("batch_ref") or "").strip()
        if b_ref.upper() in ("", "000000", "UNKNOWN", "-"):
            b_ref = ""
        b_no = str(r.get("batch_no") or "").strip()
        if b_no.upper().startswith("LOT-"):
            b_no = b_no[4:].strip()
        if b_no.upper() in ("", "000000", "UNKNOWN", "-"):
            b_no = ""

        if is_idle or (has_status_act and (is_program_end or (not b_ref and not b_no))):
            cur.execute(
                "UPDATE batch_headers SET status = 'COMPLETED' WHERE UPPER(machine_no) = %s AND UPPER(status) = 'RUNNING';",
                (m_no,),
            )
            cur.execute(
                "UPDATE machine_queues SET status = 'COMPLETED' WHERE UPPER(machine_no) = %s AND UPPER(status) = 'RUNNING';",
                (m_no,),
            )
            if is_program_end and (b_ref or b_no):
                if b_ref:
                    cur.execute(
                        "UPDATE batch_headers SET status = 'COMPLETED' WHERE batch_ref_no = %s AND UPPER(status) IN ('QUEUED', 'RUNNING', 'WAITING_LA');",
                        (b_ref,),
                    )
                    cur.execute(
                        "UPDATE machine_queues SET status = 'COMPLETED' WHERE batch_ref_no = %s AND UPPER(status) IN ('QUEUED', 'RUNNING', 'WAITING_LA');",
                        (b_ref,),
                    )
                if b_no:
                    cur.execute(
                        "UPDATE batch_headers SET status = 'COMPLETED' WHERE UPPER(machine_no) = %s AND UPPER(REPLACE(batch_no, 'LOT-', '')) = %s AND UPPER(status) IN ('QUEUED', 'RUNNING', 'WAITING_LA');",
                        (m_no, b_no.upper()),
                    )
                    cur.execute(
                        "UPDATE machine_queues SET status = 'COMPLETED' WHERE UPPER(machine_no) = %s AND UPPER(REPLACE(batch_no, 'LOT-', '')) = %s AND UPPER(status) IN ('QUEUED', 'RUNNING', 'WAITING_LA');",
                        (m_no, b_no.upper()),
                    )
            continue

        if has_status_act and (b_ref or b_no) and not is_program_end and (is_running or is_paused or m_state in ("RUNNING", "PAUSED")):
            active_id = None
            active_ref = None
            if b_ref:
                cur.execute(
                    "SELECT id, batch_ref_no FROM batch_headers WHERE batch_ref_no = %s LIMIT 1;",
                    (b_ref,),
                )
                row = cur.fetchone()
                if row:
                    active_id, active_ref = row[0], row[1]
            if active_id is None and b_no:
                cur.execute(
                    "SELECT id, batch_ref_no FROM batch_headers WHERE UPPER(machine_no) = %s AND UPPER(REPLACE(batch_no, 'LOT-', '')) = %s ORDER BY id DESC LIMIT 1;",
                    (m_no, b_no.upper()),
                )
                row = cur.fetchone()
                if row:
                    active_id, active_ref = row[0], row[1]

            if active_id is not None:
                cur.execute(
                    "UPDATE batch_headers SET status = 'RUNNING' WHERE id = %s AND UPPER(status) IN ('PLANNING', 'QUEUED', 'WAITING_LA');",
                    (active_id,),
                )
                if active_ref:
                    cur.execute(
                        "UPDATE machine_queues SET status = 'RUNNING' WHERE batch_ref_no = %s AND UPPER(status) IN ('PLANNING', 'QUEUED', 'WAITING_LA');",
                        (active_ref,),
                    )
                # Ganti batch: batch lain di mesin yang sama yang sebelumnya RUNNING otomatis jadi COMPLETED
                cur.execute(
                    "UPDATE batch_headers SET status = 'COMPLETED' WHERE UPPER(machine_no) = %s AND UPPER(status) = 'RUNNING' AND id <> %s;",
                    (m_no, active_id),
                )
                if active_ref:
                    cur.execute(
                        "UPDATE machine_queues SET status = 'COMPLETED' WHERE UPPER(machine_no) = %s AND UPPER(status) = 'RUNNING' AND batch_ref_no <> %s;",
                        (m_no, active_ref),
                    )


def save_ftp_cycle_status_to_db(results: List[Dict[str, Any]]) -> None:
    """
    Persists per-machine FTP read status from the current da-batch-worker sweep
    into PostgreSQL table `machine_ftp_status` (single batch upsert, zero extra FTP traffic).
    """
    if not DB_URL or not results:
        return

    worker_name = str(CFG.get("worker", {}).get("name", "DA-Batch-Worker-24x7"))[:100]
    checked_at = datetime.now(timezone.utc)
    conn = None
    try:
        conn = _db_connect(DB_URL, connect_timeout=4)
        cur = conn.cursor()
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

        for r in results:
            m_no = str(r.get("machine_no") or "").strip()
            if not m_no:
                continue
            can_read = bool(r.get("can_read_ftp", False))
            ftp_status = str(r.get("ftp_status") or ("OK" if can_read else "FAILED"))[:20]
            fail_cat = str(r.get("failure_category") or ("OK" if can_read else "UNKNOWN"))[:50]
            err_detail = str(r.get("error_detail") or "")
            status_act_ok = bool(r.get("status_act_readable", False))
            active_batch = str(r.get("batch") or "")[:50] or None
            curr_step = int(r.get("step") or 0) or None
            pts = int(r.get("points") or 0)
            lat_ms = float(r.get("latency_ms") or 0.0)
            ip_addr = str(r.get("ip_address") or "")[:50]
            f_port = int(r.get("ftp_port") or 21)

            cur.execute("""
                INSERT INTO machine_ftp_status (
                    machine_no, ip_address, ftp_port, can_read_ftp, ftp_status,
                    failure_category, error_detail, status_act_readable,
                    active_batch, current_step, curve_points, latency_ms,
                    consecutive_failures, last_checked_at, last_success_at, worker_name
                )
                VALUES (
                    %s, %s, %s, %s, %s,
                    %s, %s, %s,
                    %s, %s, %s, %s,
                    %s, %s, %s, %s
                )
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
                    curve_points = EXCLUDED.curve_points,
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

        # Auto-disable scan_ftp = FALSE dinonaktifkan agar mesin yang offline sementara tetap dipantau FTP-nya.

        # Sinkronkan status batch (QUEUED -> RUNNING -> COMPLETED) berdasarkan STATUS.ACT & Program End
        sync_batch_lifecycle_in_db(cur, results)

        conn.commit()
    except Exception as e:
        if conn:
            try:
                conn.rollback()
            except Exception:
                pass
        logger.warning(f"Failed to persist machine_ftp_status to PostgreSQL: {e}")
    finally:
        if conn:
            try:
                conn.close()
            except Exception:
                pass


def run_cycle():
    """Executes single full parallel sweep across all factory machines."""
    t_start = time.time()
    machines = get_active_machines()
    if not machines:
        logger.warning("No machines found to poll")
        return

    online_count = 0
    failed_count = 0
    total_points = 0
    success_machines = []
    all_results: List[Dict[str, Any]] = []

    cycle_timeout = max(45.0, float(POLL_INTERVAL) - 15.0)
    executor = ThreadPoolExecutor(max_workers=MAX_WORKERS)
    futures = {executor.submit(process_single_machine, m): m for m in machines}
    completed_machines = set()
    try:
        for fut in as_completed(futures, timeout=cycle_timeout):
            m = futures[fut]
            try:
                res = fut.result(timeout=5.0)
                all_results.append(res)
                completed_machines.add(m["machine_no"])
                if res.get("can_read_ftp"):
                    online_count += 1
                    total_points += res.get("points", 0)
                    success_machines.append(res["machine_no"])
                else:
                    failed_count += 1
            except Exception as exc:
                logger.warning(f"Worker task error for machine {m['machine_no']}: {exc}")
                failed_count += 1
                completed_machines.add(m["machine_no"])
    except TimeoutError:
        stalled = [m["machine_no"] for fut, m in futures.items() if m["machine_no"] not in completed_machines]
        logger.warning(f"Cycle timeout after {cycle_timeout:.0f}s; stalled machine(s): {', '.join(stalled)}")
        for fut in futures:
            fut.cancel()
        failed_count += len(stalled)
    finally:
        executor.shutdown(wait=False, cancel_futures=True)

    # Simpan status baca FTP seluruh mesin ke DB (untuk menu Monitor FTP di OpenOrgaTEX)
    save_ftp_cycle_status_to_db(all_results)

    total_dur = time.time() - t_start
    logger.info(
        f"Cycle completed in {total_dur:.2f}s | "
        f"Total: {len(machines)}, FTP OK: {online_count}, FTP Gagal: {failed_count}, Curve Points: {total_points} | "
        f"Active: {', '.join(success_machines[:8])}{'...' if len(success_machines) > 8 else ''}"
    )


def handle_shutdown(signum, frame):
    """Graceful shutdown handler for 24x7 service."""
    global _running, _mqtt_client
    logger.info(f"Signal {signum} received. Stopping DA-Batch-Worker gracefully...")
    _running = False
    if _mqtt_client:
        _mqtt_client.loop_stop()
        _mqtt_client.disconnect()
    sys.exit(0)


def main():
    signal.signal(signal.SIGINT, handle_shutdown)
    signal.signal(signal.SIGTERM, handle_shutdown)

    logger.info("=" * 60)
    logger.info("DA-Batch-Worker 24x7 Dedicated Background Ingestion Service")
    logger.info(f"EMQX Broker: {EMQX_HOST}:{EMQX_PORT}")
    logger.info(f"Poll Interval: {POLL_INTERVAL} seconds | Max Workers: {MAX_WORKERS}")
    logger.info("=" * 60)

    init_mqtt()

    while _running:
        t_cycle_start = time.time()
        try:
            run_cycle()
        except Exception as e:
            logger.error(f"Error during ingestion cycle: {e}", exc_info=True)

        # Hitung waktu istirahat agar interval antar siklus tepat 60 detik (1 menit)
        elapsed = time.time() - t_cycle_start
        sleep_needed = max(1.0, float(POLL_INTERVAL) - elapsed)
        logger.info(f"Istirahat {sleep_needed:.1f}s sebelum siklus 1 menit berikutnya...")

        sleep_end = time.time() + sleep_needed
        while _running and time.time() < sleep_end:
            time.sleep(min(1.0, max(0.1, sleep_end - time.time())))


if __name__ == "__main__":
    main()
