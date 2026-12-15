"""
DA-Step-Program-Sync: Servis ringan & terpisah khusus sinkronisasi SETEX FTP
(STATUS.ACT -> STEP_CODE, .PRG + PR<batch>.LOG -> program & started_at, batch_curve).

Dirancang untuk dijalankan manual (CLI / Windows batch) maupun via Docker, dengan:
- Hard timeout per-mesin (socket/FTP hang tidak akan membekukan seluruh siklus)
- Tidak pernah mengubah scan_ftp = FALSE
- Selalu menyertakan gateway_id ("da-step-program-sync") ke EMQX -> telemetry_sample
"""

import argparse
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
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

import paho.mqtt.client as mqtt
import psycopg2
import yaml

# Resolve reader.py from local dir (Docker) or ../da-batch-worker (manual run)
_THIS_DIR = os.path.dirname(os.path.abspath(__file__))
_BATCH_WORKER_DIR = os.path.abspath(os.path.join(_THIS_DIR, "..", "da-batch-worker"))
if os.path.exists(os.path.join(_THIS_DIR, "reader.py")):
    sys.path.insert(0, _THIS_DIR)
elif os.path.exists(os.path.join(_BATCH_WORKER_DIR, "reader.py")):
    sys.path.insert(0, _BATCH_WORKER_DIR)

from reader import SetexFolderReader  # noqa: E402

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    handlers=[logging.StreamHandler(sys.stdout)],
)
logger = logging.getLogger("da-step-program-sync")


def load_cfg() -> Dict[str, Any]:
    cfg_path = os.getenv("CONFIG_PATH", os.path.join(_THIS_DIR, "config.yaml"))
    if os.path.exists(cfg_path):
        with open(cfg_path, "r", encoding="utf-8") as f:
            return yaml.safe_load(f) or {}
    return {}


CFG = load_cfg()
WORKER_CFG = CFG.get("worker", {})
EMQX_CFG = CFG.get("emqx", {})
DB_CFG = CFG.get("database", {})

EMQX_HOST = os.getenv("EMQX_HOST", EMQX_CFG.get("host", "192.168.100.30"))
EMQX_PORT = int(os.getenv("EMQX_PORT", EMQX_CFG.get("port", 1883)))
EMQX_USER = os.getenv("EMQX_USER", EMQX_CFG.get("username", "admin"))
EMQX_PASS = os.getenv("EMQX_PASS", EMQX_CFG.get("password", "sensorSMM!"))
GATEWAY_ID = os.getenv("GATEWAY_ID", EMQX_CFG.get("gateway_id", "da-step-program-sync"))

DB_URL = os.getenv("DATABASE_URL", DB_CFG.get("url", "postgresql://postgres:sensorSMM!@192.168.100.30:5433/pt_smm_jetflow"))
POLL_INTERVAL = int(os.getenv("POLL_INTERVAL_SEC", WORKER_CFG.get("poll_interval_sec", 60)))
MAX_WORKERS = int(os.getenv("MAX_WORKERS", WORKER_CFG.get("max_workers", 6)))
SOCKET_TIMEOUT = float(os.getenv("SOCKET_TIMEOUT_SEC", WORKER_CFG.get("socket_timeout_sec", 0.5)))
FTP_TIMEOUT = float(os.getenv("FTP_TIMEOUT_SEC", WORKER_CFG.get("ftp_timeout_sec", 3.5)))
PER_MACHINE_TIMEOUT = float(os.getenv("PER_MACHINE_TIMEOUT_SEC", WORKER_CFG.get("per_machine_timeout_sec", 12.0)))
INCLUDE_SCAN_FTP_FALSE = bool(WORKER_CFG.get("include_scan_ftp_false", True))

_running = True
_mqtt_client: Optional[mqtt.Client] = None
_mqtt_connected = False


def db_connect(connect_timeout: int = 3, statement_timeout_ms: int = 8000):
    return psycopg2.connect(
        DB_URL,
        connect_timeout=connect_timeout,
        options=f"-c statement_timeout={statement_timeout_ms}",
    )


def resolve_asset_id(machine_no: str) -> str:
    clean = (machine_no or "").strip().upper()
    digits = re.sub(r"[^0-9]", "", clean)
    letters = re.sub(r"[^A-Z]", "", clean)
    if digits:
        line = letters if len(letters) == 1 else "B"
        return f"JF-L{line}-{int(digits):02d}"
    return f"JF-LB-{clean}"


def is_port_open(ip: str, port: int = 21, timeout: float = SOCKET_TIMEOUT) -> bool:
    if not ip or ip in ("127.0.0.1", "0.0.0.0", "localhost"):
        return False
    try:
        with socket.create_connection((ip, port), timeout=timeout):
            return True
    except Exception:
        return False


def init_mqtt() -> Optional[mqtt.Client]:
    global _mqtt_client, _mqtt_connected
    client_id = f"da_step_sync_{os.getpid()}"
    client = mqtt.Client(client_id=client_id, clean_session=True)
    if EMQX_USER:
        client.username_pw_set(EMQX_USER, EMQX_PASS)

    def on_connect(_c, _u, _f, rc):
        global _mqtt_connected
        _mqtt_connected = rc == 0
        if rc == 0:
            logger.info(f"Connected to EMQX {EMQX_HOST}:{EMQX_PORT} (gateway_id={GATEWAY_ID})")
        else:
            logger.warning(f"EMQX connect failed rc={rc}")

    def on_disconnect(_c, _u, rc):
        global _mqtt_connected
        _mqtt_connected = False
        if rc != 0:
            logger.debug(f"EMQX disconnected rc={rc}")

    client.on_connect = on_connect
    client.on_disconnect = on_disconnect
    client.connect_async(EMQX_HOST, EMQX_PORT, keepalive=30)
    client.loop_start()
    _mqtt_client = client
    return client


def get_machines(filter_machines: Optional[List[str]] = None) -> List[Dict[str, Any]]:
    conn = db_connect()
    try:
        cur = conn.cursor()
        scan_clause = "" if INCLUDE_SCAN_FTP_FALSE else "AND COALESCE(scan_ftp, TRUE) = TRUE"
        cur.execute(
            f"""
            SELECT machine_no, ip_address, COALESCE(ftp_port, 21), COALESCE(controller_type, 'SETEX SECOM 777'), COALESCE(current_batch, '')
            FROM machines
            WHERE COALESCE(is_active, TRUE) = TRUE
              {scan_clause}
              AND ip_address IS NOT NULL AND ip_address != ''
              AND ip_address NOT IN ('127.0.0.1', 'localhost', '0.0.0.0')
            ORDER BY machine_no;
            """
        )
        rows = [
            {
                "machine_no": str(r[0]),
                "ip_address": str(r[1]),
                "ftp_port": int(r[2] or 21),
                "controller_type": str(r[3]),
                "current_batch": str(r[4]),
            }
            for r in cur.fetchall()
        ]
    finally:
        conn.close()

    if filter_machines:
        wanted = {m.strip().upper() for m in filter_machines if m.strip()}
        rows = [r for r in rows if r["machine_no"].upper() in wanted]
    return rows


def build_scada_program_steps(raw_steps: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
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
                "code": int(sub.get("code") or 0),
            })
        item = {
            "no": int(st.get("step_no") or 0),
            "slots": slots,
            "est_min": int(st.get("est_min") or 0),
            "func_id": int(st.get("func_id") or 0),
            "func_name": st.get("main_func") or st.get("name") or "",
        }
        if temp_sv is not None:
            item["temp_sv"] = temp_sv
        out.append(item)
    return out


def _sync_single_machine_impl(m: Dict[str, Any], dry_run: bool) -> Dict[str, Any]:
    m_no = m["machine_no"]
    ip = m["ip_address"]
    ftp_port = m["ftp_port"]
    asset_id = resolve_asset_id(m_no)
    is_797 = "797" in m["controller_type"].upper() or m_no.upper().startswith("DA")

    if not is_port_open(ip, ftp_port):
        return {"machine_no": m_no, "status": "offline", "ok": False}

    bundle = SetexFolderReader.fetch_live_controller_bundle(
        ip=ip,
        ftp_port=ftp_port,
        is_797=is_797,
        batch_no_hint=m.get("current_batch") or "",
        timeout=FTP_TIMEOUT,
    )
    if not bundle:
        return {"machine_no": m_no, "status": "no_data", "ok": False}

    if not bundle.get("status_bytes"):
        if bundle.get("status_act_missing"):
            if not dry_run and _mqtt_client:
                _mqtt_client.publish(
                    f"smm/jetflow/{asset_id}/status",
                    json.dumps({
                        "timestamp": datetime.now(timezone.utc).isoformat(),
                        "gateway_id": GATEWAY_ID,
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
                    }),
                    qos=1,
                    retain=True,
                )
            return {"machine_no": m_no, "status": "idle", "ok": True}
        return {"machine_no": m_no, "status": "no_status_act", "ok": False}

    st = SetexFolderReader.read_status_act(
        folder_path="",
        ip=ip,
        ftp_port=ftp_port,
        raw_bytes=bundle["status_bytes"],
        machine_no=m_no,
    )
    raw_cur = st.get("current_batch") or ""
    batch_ref = st.get("batch_ref") or ("" if raw_cur == "UNKNOWN" else raw_cur)
    batch_no = st.get("batch_no") or batch_ref
    step_no = int(st.get("current_step") or 1)
    prog_no = str(st.get("prog_no") or "1")
    prog_name = st.get("program_name") or st.get("program_code") or ""
    m_state = "IDLE" if (not batch_no or batch_no == "000000") else (st.get("status") or "RUNNING")

    status_payload = {
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "gateway_id": GATEWAY_ID,
        "asset_id": asset_id,
        "machine_id": m_no,
        "connection_status": "ONLINE",
        "machine_state": m_state,
        "batch_no": batch_no,
        "batch_ref": batch_ref,
        "step_no": step_no,
        "program_no": prog_no,
        "program_code": st.get("program_code") or "",
        "program_name": prog_name,
        "is_running": int(st.get("is_running") or 0),
        "is_paused": int(st.get("is_paused") or 0),
        "is_program_end": int(st.get("is_program_end") or 0),
        "run_mode_code": int(st.get("run_mode_code") or 0),
        "block_state": int(st.get("block_state") or 0),
        "function_code": int(st.get("function_code") or 0),
    }

    if not dry_run and _mqtt_client:
        _mqtt_client.publish(f"smm/jetflow/{asset_id}/status", json.dumps(status_payload), qos=1, retain=True)

    pr_meta = {
        "batch_info": {},
        "step_actuals": {},
        "operator_timeline": [],
        "batch_alarms": [],
        "setpoint_overrides": [],
        "batch_summary": {},
        "intervent_active": 0,
    }
    if bundle.get("batch_log_bytes"):
        try:
            pr_meta = SetexFolderReader.parse_pr_log_metadata_and_steps(bundle["batch_log_bytes"], machine_no=m_no)
        except Exception:
            pass

    if bundle.get("prg_bytes") and batch_no and batch_no != "000000":
        pb = bundle["prg_bytes"]
        real_prog_no = struct.unpack_from("<H", pb, 8)[0] if len(pb) >= 10 else 0
        real_prog_name = pb[10:31].split(b"\0")[0].decode("cp1252", errors="ignore").strip() if len(pb) >= 31 else ""
        eff_prog_no = real_prog_no if 1 <= real_prog_no <= 9999 else (int(prog_no) if prog_no.isdigit() else 0)
        eff_prog_name = real_prog_name or prog_name
        raw_steps = SetexFolderReader.parse_prg_steps(pb, machine_no=m_no)
        if raw_steps:
            scada_steps = build_scada_program_steps(raw_steps)
            if bundle.get("batch_log_bytes"):
                try:
                    pr_meta = SetexFolderReader.parse_pr_log_metadata_and_steps(
                        bundle["batch_log_bytes"], recipe_steps=scada_steps, machine_no=m_no
                    )
                except Exception:
                    pass
            step_actuals = pr_meta.get("step_actuals") or {}
            for st_item in scada_steps:
                act = step_actuals.get(int(st_item.get("no") or 0))
                if not act:
                    continue
                st_item["started_at"] = act.get("started_at")
                if act.get("ended_at") is not None:
                    act_min = act.get("actual_min", 0.0)
                    st_item["actual_min"] = int(round(act_min)) if act_min >= 1.0 else round(act_min, 1)
                    st_item["ended_at"] = act.get("ended_at")

            prog_payload = {
                "gateway_id": GATEWAY_ID,
                "asset_id": asset_id,
                "machine_no": m_no,
                "batch_no": batch_no,
                "batch_ref": batch_ref,
                "program_no": str(eff_prog_no),
                "program_name": eff_prog_name,
                "program_file": f"M_{eff_prog_no:04d}.PRG" if eff_prog_no > 0 else "",
                "program_source": "SETEX_FTP_PRG",
                "current_step": step_no,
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
            if not dry_run and _mqtt_client:
                _mqtt_client.publish(f"smm/jetflow/{asset_id}/batch_program", json.dumps(prog_payload), qos=1)

    pts_count = 0
    if bundle.get("batch_log_bytes") and batch_no and batch_no != "000000":
        pts = SetexFolderReader.parse_cyclic_log_bytes(bundle["batch_log_bytes"])
        if pts:
            pts_count = len(pts)
            curve_payload = {
                "gateway_id": GATEWAY_ID,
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
                        "vessel_pressure_bar": float(pt.get("vessel_pressure_bar", 1.8) or 1.8),
                        "step_no": int(pt.get("step_no", 1) or 1),
                        "raw_digital_bits": int(pt.get("raw_digital_bits", 0) or 0),
                    }
                    for pt in pts
                ],
            }
            if not dry_run and _mqtt_client:
                _mqtt_client.publish(f"smm/jetflow/{asset_id}/batch_curve", json.dumps(curve_payload), qos=1)

    return {
        "machine_no": m_no,
        "status": m_state,
        "batch": batch_no,
        "step": step_no,
        "points": pts_count,
        "ok": True,
    }


def sync_single_machine(m: Dict[str, Any], dry_run: bool) -> Dict[str, Any]:
    """Runs _sync_single_machine_impl inside a daemon thread with hard join timeout."""
    holder: Dict[str, Any] = {}

    def _runner():
        try:
            holder["res"] = _sync_single_machine_impl(m, dry_run)
        except Exception as exc:
            holder["res"] = {"machine_no": m["machine_no"], "status": f"error: {exc}", "ok": False}

    t = threading.Thread(target=_runner, daemon=True)
    t.start()
    t.join(timeout=PER_MACHINE_TIMEOUT)
    if t.is_alive():
        return {"machine_no": m["machine_no"], "status": "timeout", "ok": False}
    return holder.get("res", {"machine_no": m["machine_no"], "status": "unknown", "ok": False})


def run_cycle(filter_machines: Optional[List[str]], dry_run: bool) -> None:
    t0 = time.time()
    machines = get_machines(filter_machines)
    if not machines:
        logger.warning("Tidak ada mesin aktif untuk diproses.")
        return

    ok_cnt = 0
    fail_cnt = 0
    ex = ThreadPoolExecutor(max_workers=MAX_WORKERS)
    try:
        results = list(ex.map(lambda m: sync_single_machine(m, dry_run), machines))
    finally:
        ex.shutdown(wait=False, cancel_futures=True)

    for r in results:
        if r.get("ok"):
            ok_cnt += 1
        else:
            fail_cnt += 1

    logger.info(
        f"Sync selesai dalam {time.time() - t0:.2f}s | Total: {len(machines)}, OK: {ok_cnt}, Gagal/Offline: {fail_cnt}"
    )


def handle_shutdown(signum, _frame):
    global _running
    logger.info(f"Signal {signum} diterima, menghentikan servis...")
    _running = False
    if _mqtt_client:
        _mqtt_client.loop_stop()
        _mqtt_client.disconnect()
    sys.exit(0)


def main():
    parser = argparse.ArgumentParser(description="DA-Step-Program-Sync (Manual / Standalone SETEX FTP Sync)")
    parser.add_argument("--once", action="store_true", help="Jalankan 1 siklus saja lalu keluar")
    parser.add_argument("--machine", type=str, default="", help="Filter mesin dipisah koma, mis. 1A,2B")
    parser.add_argument("--interval", type=int, default=POLL_INTERVAL, help="Interval polling detik (default 60)")
    parser.add_argument("--dry-run", action="store_true", help="Baca FTP tanpa publish ke EMQX")
    args = parser.parse_args()

    signal.signal(signal.SIGINT, handle_shutdown)
    signal.signal(signal.SIGTERM, handle_shutdown)

    filter_list = [x.strip() for x in args.machine.split(",") if x.strip()] or None
    if not args.dry_run:
        init_mqtt()
        time.sleep(0.5)

    if args.once:
        run_cycle(filter_list, args.dry_run)
        time.sleep(1.0)
        if _mqtt_client:
            _mqtt_client.loop_stop()
            _mqtt_client.disconnect()
        return

    while _running:
        t_start = time.time()
        try:
            run_cycle(filter_list, args.dry_run)
        except Exception as exc:
            logger.error(f"Error siklus sync: {exc}", exc_info=True)
        sleep_s = max(1.0, float(args.interval) - (time.time() - t_start))
        end_at = time.time() + sleep_s
        while _running and time.time() < end_at:
            time.sleep(min(1.0, max(0.1, end_at - time.time())))


if __name__ == "__main__":
    main()
