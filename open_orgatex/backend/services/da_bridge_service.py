"""
Jembatan OpenOrgaTEX -> Digital Automation Dashboard (DA).

Orgatex adalah sumber setting & planning; DA hanya menampilkan. Data mengalir satu arah:
  1. production batch  -> POST {DA}/api/v1/batch/production-batches
  2. process run       -> POST {DA}/api/v1/batch/process-runs   (status jalan/selesai, progres, air aktual)
  3. nilai live        -> POST {DA}/api/v1/ingestion/live-values (suhu PV/SV, step)

Service ini hanya membaca database Orgatex dan tidak pernah mengirim perintah ke mesin.

Konfigurasi (environment variable):
  DA_BRIDGE_ENABLED          true untuk menjalankan push periodik (default false)
  DA_BASE_URL                contoh http://192.168.100.30:8788
  DA_INGEST_API_KEY          sama dengan INGEST_API_KEY di .env Dashboard DA
  DA_BRIDGE_INTERVAL_SEC     jeda antar push (default 15)
  DA_BRIDGE_STALE_MIN        data mesin lebih tua dari ini dianggap tidak diketahui (default 10)
  DA_BRIDGE_LOG_TZ_OFFSET    offset jam zona waktu log controller (default 7 = WIB)
  DA_BRIDGE_ASSET_MAP_FILE   file JSON override pemetaan mesin -> asset DA
"""

import hashlib
import json
import logging
import os
import re
import threading
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple

import requests
from sqlalchemy import func

from .. import database
from ..models.schema_pg import BatchConsumption, BatchHeader, DatalogCyclicRecord, Machine, ProgramHeader, ProgramStep
from .da_program_reader import PROGRAM_READER

logger = logging.getLogger("orgatex.da_bridge")

DATA_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "data"))
DEFAULT_MAP_PATH = os.path.join(DATA_DIR, "da_asset_mapping.json")

SOURCE_SYSTEM = "ORGATEX"
GATEWAY_ID = "ORGATEX-BRIDGE"
# Nomor batch yang diisi ingestion Orgatex saat batch mesin tidak diketahui; bukan batch nyata.
PLACEHOLDER_BATCHES = {"063127", "UNKNOWN", ""}
MACHINE_PATTERN = re.compile(r"^(\d{1,2})([A-F])$")
DA_BATCH_PATTERN = re.compile(r"^[A-Z0-9][A-Z0-9._/-]*$")
CANCELLED_STATUSES = {"CANCELLED", "DELETED"}


def _env_bool(name: str, default: bool = False) -> bool:
    return os.getenv(name, str(default)).strip().lower() in ("1", "true", "yes", "on")


def _env_float(name: str, default: float) -> float:
    try:
        return float(os.getenv(name, default))
    except (TypeError, ValueError):
        return default


class BridgeConfig:
    def __init__(self):
        self.enabled = _env_bool("DA_BRIDGE_ENABLED")
        self.base_url = os.getenv("DA_BASE_URL", "http://localhost:8788").rstrip("/")
        self.api_key = os.getenv("DA_INGEST_API_KEY", "").strip()
        # Default 15 detik: heartbeat di DA dianggap basi setelah 30 detik.
        self.interval_sec = max(5.0, _env_float("DA_BRIDGE_INTERVAL_SEC", 15))
        self.stale_minutes = max(1.0, _env_float("DA_BRIDGE_STALE_MIN", 10))
        self.log_tz = timezone(timedelta(hours=_env_float("DA_BRIDGE_LOG_TZ_OFFSET", 7)))
        self.map_path = os.getenv("DA_BRIDGE_ASSET_MAP_FILE", DEFAULT_MAP_PATH)
        # Catatan kiriman dipisah per alamat DA supaya DA uji dan DA asli tidak saling mengira sudah terkirim.
        target = re.sub(r"[^A-Za-z0-9]+", "_", re.sub(r"^https?://", "", self.base_url)).strip("_")
        self.state_path = os.getenv("DA_BRIDGE_STATE_FILE") or os.path.join(DATA_DIR, f"da_bridge_state.{target}.json")
        # Baca program asli dari controller lewat FTP (hanya baca) untuk nama step di DA.
        self.read_programs = _env_bool("DA_BRIDGE_READ_PROGRAMS", True)
        # 'localhost' di Windows dicoba lewat IPv6 dulu (~2 detik per request) padahal DA hanya mendengarkan IPv4.
        self.request_url = re.sub(r"^(https?://)localhost(?=[:/]|$)", r"\g<1>127.0.0.1", self.base_url)

    def public(self) -> Dict[str, Any]:
        return {
            "enabled": self.enabled,
            "base_url": self.base_url,
            "api_key_set": bool(self.api_key),
            "interval_sec": self.interval_sec,
            "stale_minutes": self.stale_minutes,
            "log_tz_offset_hours": self.log_tz.utcoffset(None).total_seconds() / 3600,
            "asset_map_file": self.map_path,
            "state_file": self.state_path,
        }


# ---------------------------------------------------------------------------
# Pemetaan mesin & normalisasi nilai
# ---------------------------------------------------------------------------

def load_asset_overrides(path: str) -> Dict[str, Optional[str]]:
    try:
        with open(path, "r", encoding="utf-8") as f:
            raw = json.load(f)
    except FileNotFoundError:
        return {}
    except Exception as e:
        logger.warning(f"File mapping DA tidak bisa dibaca ({path}): {e}")
        return {}
    mapping = raw.get("overrides", raw) if isinstance(raw, dict) else {}
    return {str(k).upper(): (str(v).upper() if v else None) for k, v in mapping.items() if not str(k).startswith("_")}


def map_machine_to_asset(machine_no: str, overrides: Dict[str, Optional[str]]) -> Optional[str]:
    """'1A' -> 'JF-LA-01', '10B' -> 'JF-LB-10'. Override JSON menang; nilai null = jangan dikirim."""
    key = str(machine_no or "").strip().upper()
    if key in overrides:
        return overrides[key]
    match = MACHINE_PATTERN.match(key)
    if not match:
        return None
    return f"JF-L{match.group(2)}-{int(match.group(1)):02d}"


def _as_utc(value: Optional[datetime], assume_tz: timezone) -> Optional[datetime]:
    if value is None:
        return None
    if isinstance(value, str):
        try:
            value = datetime.fromisoformat(value)
        except ValueError:
            return None
    if value.tzinfo is None:
        value = value.replace(tzinfo=assume_tz)
    return value.astimezone(timezone.utc)


def _log_time(value: Optional[datetime], log_tz: timezone) -> Optional[datetime]:
    """Waktu log controller -> UTC. Orgatex menyimpan jam dinding controller (WIB) tanpa zona; PostgreSQL
    memberinya zona sesi (di server UTC). Jam dindingnya yang benar, jadi zonanya diganti dengan log_tz."""
    if value is None:
        return None
    if isinstance(value, str):
        try:
            value = datetime.fromisoformat(value)
        except ValueError:
            return None
    return value.replace(tzinfo=log_tz).astimezone(timezone.utc)


def _iso(value: Optional[datetime]) -> Optional[str]:
    return value.isoformat().replace("+00:00", "Z") if value else None


def _num(value: Any) -> Optional[float]:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return round(number, 2) if number == number and abs(number) != float("inf") else None


def _batch_key(batch: BatchHeader) -> Optional[str]:
    ref = str(batch.batch_ref_no or "").strip().upper()
    return ref if ref and DA_BATCH_PATTERN.match(ref) and len(ref) <= 64 else None


def map_batch_status(orgatex_status: Optional[str], is_running: bool, is_completed: bool) -> str:
    """Status Orgatex 'RUNNING' artinya sudah dikirim ke mesin, belum tentu sedang diproses."""
    if is_running:
        return "IN_PROCESS"
    if is_completed:
        return "COMPLETED"
    if str(orgatex_status or "").upper() in CANCELLED_STATUSES:
        return "CANCELLED"
    return "PLANNED"


# ---------------------------------------------------------------------------
# State lokal (apa yang sudah dikirim ke DA)
# ---------------------------------------------------------------------------

class BridgeState:
    def __init__(self, path: str):
        self.path = path
        self.data: Dict[str, Any] = {"batches": {}, "runs": {}}
        try:
            with open(path, "r", encoding="utf-8") as f:
                loaded = json.load(f)
            if isinstance(loaded, dict):
                self.data["batches"] = loaded.get("batches", {}) or {}
                self.data["runs"] = loaded.get("runs", {}) or {}
        except FileNotFoundError:
            pass
        except Exception as e:
            logger.warning(f"State jembatan DA rusak, mulai dari kosong: {e}")

    def save(self):
        tmp = self.path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(self.data, f, indent=2, ensure_ascii=False)
        os.replace(tmp, self.path)


# ---------------------------------------------------------------------------
# Penyusunan payload (tanpa efek samping, dipakai juga untuk preview)
# ---------------------------------------------------------------------------

def _program_progress(db, program_no: Optional[int], step: Optional[int], started_at: Optional[datetime], now: datetime) -> Tuple[Optional[float], Optional[int], str]:
    total_steps = None
    if program_no is not None:
        total_steps = db.query(func.max(ProgramStep.step_no)).filter(ProgramStep.program_no == program_no).scalar()
    if total_steps and step:
        return min(99.0, round(100.0 * step / total_steps, 1)), int(total_steps), "STEP"
    header = db.query(ProgramHeader).filter(ProgramHeader.program_no == program_no).first() if program_no is not None else None
    duration = int(header.estimated_duration_min or 0) if header else 0
    if duration > 0 and started_at:
        elapsed = (now - started_at).total_seconds() / 60.0
        return max(0.0, min(99.0, round(100.0 * elapsed / duration, 1))), None, "WAKTU"
    return None, None, "TIDAK_DIKETAHUI"


def build_plan(db, cfg: BridgeConfig, state: BridgeState, now: Optional[datetime] = None, read_programs: bool = True) -> Dict[str, Any]:
    """Menyusun semua payload untuk satu siklus tanpa mengirim apa pun."""
    now = now or datetime.now(timezone.utc)
    overrides = load_asset_overrides(cfg.map_path)
    stale_limit = now - timedelta(minutes=cfg.stale_minutes)

    batches = db.query(BatchHeader).all()
    batch_by_ref = {str(b.batch_ref_no).upper(): b for b in batches if b.batch_ref_no}
    machines = db.query(Machine).all()

    running: Dict[str, Dict[str, Any]] = {}   # external_run_id -> info
    seen_machines: Dict[str, Dict[str, Any]] = {}  # machine_no -> info mesin yang datanya segar
    skipped: List[Dict[str, Any]] = []
    live_payloads: List[Dict[str, Any]] = []

    for m in machines:
        asset_id = map_machine_to_asset(m.machine_no, overrides)
        if not asset_id:
            continue
        ping = _as_utc(m.last_ping_time, timezone.utc)
        if not ping or ping < stale_limit:
            skipped.append({"machine_no": m.machine_no, "asset_id": asset_id, "alasan": "Data mesin tidak segar (last_ping lebih lama dari batas)."})
            continue
        current = str(m.current_batch or "").strip().upper()
        seen_machines[m.machine_no] = {"asset_id": asset_id, "current_batch": current}

        latest = None
        if current and current not in PLACEHOLDER_BATCHES:
            latest = (db.query(DatalogCyclicRecord)
                      .filter(DatalogCyclicRecord.machine_no == m.machine_no, DatalogCyclicRecord.batch_ref_no == current)
                      .order_by(DatalogCyclicRecord.log_timestamp.desc()).first())

        values = []
        # PV & step dari status mesin: ditulis Orgatex tiap pembacaan (prioritas register IW realtime).
        temp_pv = _num(m.current_temp)
        if temp_pv is None and latest is not None:
            temp_pv = _num(latest.temp_pv)
        if temp_pv is not None:
            values.append({"tag_code": f"SMM.{asset_id}.MAIN_TANK.TEMPERATURE_PV", "value_number": temp_pv, "source_ts": _iso(ping)})
        if latest is not None and _num(latest.temp_sp) is not None:
            values.append({"tag_code": f"SMM.{asset_id}.MAIN_TANK.TEMPERATURE_SV", "value_number": _num(latest.temp_sp), "source_ts": _iso(ping)})
        # Step dari STATUS.ACT (machines.current_step), sama dengan yang ditampilkan Orgatex. Diverifikasi
        # pada 7 controller: fungsi aktif di STATUS.ACT = fungsi step tsb. di PRG. Kolom step di log siklik
        # PR<batch>.LOG tertinggal/berbeda (1A: log 4, STATUS.ACT & PRG 10), jadi hanya cadangan.
        step = m.current_step if m.current_step is not None else (latest.step_no if latest is not None else None)
        if step is not None:
            values.append({"tag_code": f"SMM.{asset_id}.MACHINE.PROCESS_STEP_CODE", "value_number": int(step), "source_ts": _iso(ping)})

        # Nilai live hanya dikirim untuk mesin yang batch-nya terverifikasi: beberapa mesin di master
        # Orgatex memakai IP controller yang sama sehingga angkanya bisa milik mesin lain.
        if not current or current in PLACEHOLDER_BATCHES:
            continue
        batch = batch_by_ref.get(current)
        if batch is None:
            skipped.append({"machine_no": m.machine_no, "asset_id": asset_id, "batch": current, "alasan": "Batch dari mesin tidak ada di planning Orgatex."})
            continue
        if str(batch.machine_no).upper() != m.machine_no.upper():
            skipped.append({"machine_no": m.machine_no, "asset_id": asset_id, "batch": current, "alasan": f"Batch direncanakan untuk mesin {batch.machine_no}, bukan {m.machine_no}."})
            continue
        if not _batch_key(batch):
            skipped.append({"machine_no": m.machine_no, "batch": current, "alasan": "Format nomor batch tidak diterima DA."})
            continue

        first_ts = (db.query(func.min(DatalogCyclicRecord.log_timestamp))
                    .filter(DatalogCyclicRecord.machine_no == m.machine_no, DatalogCyclicRecord.batch_ref_no == current).scalar())
        run_id = f"{SOURCE_SYSTEM}:{m.machine_no}:{current}"
        prev = state.data["runs"].get(run_id, {})
        started_at = _log_time(first_ts, cfg.log_tz) or _as_utc(prev.get("started_at"), timezone.utc) or now
        if started_at > now:  # jam controller salah (ada log bertanggal 2028)
            started_at = _as_utc(prev.get("started_at"), timezone.utc) or now
        progress, total_steps, progress_basis = _program_progress(db, batch.program_no, step, started_at, now)
        # Program asli dari controller (dibaca di latar belakang; preview hanya memakai cache).
        program = None
        if cfg.read_programs:
            program = PROGRAM_READER.get(m.machine_no, m.ip_address, m.ftp_port, current, schedule=read_programs)
        if program and step:
            steps_list = program["steps"]
            done = sum(1 for s in steps_list if (s.get("no") or 0) < int(step))
            progress = min(99.0, round(100.0 * done / max(1, len(steps_list)), 1))
            total_steps, progress_basis = len(steps_list), "STEP_PROGRAM_CONTROLLER"
        if progress is None and not prev:
            # DA mempertahankan progres lama di asset_snapshot bila nilainya null, sehingga batch baru
            # mewarisi 100% dari batch sebelumnya. Run baru dengan progres tak diketahui dikirim 0.
            progress = 0.0
        # Heartbeat komunikasi: DA menganggap mesin online bila tag ini bernilai 1 dan umurnya < 30 detik.
        # Waktunya = saat jembatan memastikan data mesin masih segar (<= DA_BRIDGE_STALE_MIN).
        values.append({"tag_code": f"SMM.{asset_id}.COMMUNICATION.HEARTBEAT", "value_number": 1, "source_ts": _iso(now)})
        live_payloads.append({"asset_id": asset_id, "gateway_id": GATEWAY_ID, "values": values})
        running[run_id] = {
            "machine_no": m.machine_no, "asset_id": asset_id, "batch": batch,
            "started_at": started_at, "step": step, "total_steps": total_steps,
            "progress": progress, "progress_basis": progress_basis,
            "program": program, "prev_program_key": prev.get("program_key"),
        }

    # Run yang sebelumnya RUNNING dan mesinnya kini (dengan data segar) menjalankan batch lain -> selesai.
    completed: Dict[str, Dict[str, Any]] = {}
    for run_id, prev in state.data["runs"].items():
        if prev.get("status") != "RUNNING" or run_id in running:
            continue
        machine_info = seen_machines.get(prev.get("machine_no"))
        if machine_info is None or machine_info["current_batch"] == prev.get("batch_ref"):
            continue  # status mesin belum diketahui / masih batch yang sama
        batch = batch_by_ref.get(prev.get("batch_ref"))
        last_ts = (db.query(func.max(DatalogCyclicRecord.log_timestamp))
                   .filter(DatalogCyclicRecord.machine_no == prev["machine_no"], DatalogCyclicRecord.batch_ref_no == prev["batch_ref"]).scalar())
        consumption = (db.query(BatchConsumption)
                       .filter(BatchConsumption.batch_ref_no == prev["batch_ref"], BatchConsumption.machine_no == prev["machine_no"])
                       .order_by(BatchConsumption.recorded_at.desc()).first())
        completed[run_id] = {
            "machine_no": prev["machine_no"], "asset_id": prev["asset_id"], "batch": batch, "batch_ref": prev["batch_ref"],
            "started_at": _as_utc(prev.get("started_at"), timezone.utc),
            "ended_at": _log_time(last_ts, cfg.log_tz) or now,
            "water_l": _num(consumption.water_liters) if consumption is not None else None,
            "power_kwh": _num(consumption.power_kwh) if consumption is not None else None,
            "steam_kg": _num(consumption.steam_kg) if consumption is not None else None,
        }

    running_refs = {info["batch"].batch_ref_no.upper() for info in running.values()}
    completed_refs = {info["batch_ref"].upper() for info in completed.values()}
    done_refs = {r.get("batch_ref", "").upper() for r in state.data["runs"].values() if r.get("status") == "COMPLETED"}

    # Kirim production batch hanya bila isinya berubah sejak push terakhir.
    batch_payloads = []
    for b in batches:
        key = _batch_key(b)
        if not key:
            continue
        if not map_machine_to_asset(b.machine_no, overrides) and key not in running_refs:
            continue
        status = map_batch_status(b.status, key in running_refs, key in completed_refs or key in done_refs)
        payload = {
            "batch_no": key,
            "customer_name": (b.customer or None),
            "fabric_type": (b.article or None),
            "target_output_kg": _num(b.fabric_weight_kg),
            "batch_status": status,
            "source_system": SOURCE_SYSTEM,
            "external_reference": (b.batch_no or None),
            "metadata": {
                "orgatex_status": b.status,
                "lot_no": b.batch_no,
                "machine_no": b.machine_no,
                "asset_id": map_machine_to_asset(b.machine_no, overrides),
                "program_no": b.program_no,
                "recipe_name": b.recipe_name,
                "color_code": b.color_code,
                "color_name": b.color_name,
                "liquor_ratio": _num(b.liquor_ratio),
                "planned_water_liters": _num(b.total_water_l),
                "queue_position": b.position,
            },
        }
        digest = hashlib.sha1(json.dumps(payload, sort_keys=True, default=str).encode()).hexdigest()
        if state.data["batches"].get(key) != digest:
            batch_payloads.append({"payload": payload, "digest": digest})

    run_payloads = []
    for run_id, info in running.items():
        b = info["batch"]
        meta = {"machine_no": info["machine_no"], "batch_ref": b.batch_ref_no.upper(), "asset_id": info["asset_id"],
                "started_at": _iso(info["started_at"]), "program_key": info["prev_program_key"]}
        program = info["program"]
        program_meta = {}
        if program:
            program_key = f"{program.get('program_file')}@{program.get('read_at')}"
            program_meta = {"program_no": program.get("program_no"), "program_file": program.get("program_file"),
                            "program_source": program.get("source")}
            # Daftar step (bisa >100 baris) dikirim sekali per run; DA menyimpannya di payload_json.
            if program_key != info["prev_program_key"]:
                program_meta.update({"program": program["steps"], "program_read_at": program.get("read_at")})
                meta["program_key"] = program_key
        run_payloads.append({"run_id": run_id, "meta": meta, "status": "RUNNING", "payload": {
            "batch_no": b.batch_ref_no.upper(),
            "asset_id": info["asset_id"],
            "process_type": "jetflow",
            "source_system": SOURCE_SYSTEM,
            "external_run_id": run_id,
            "run_status": "RUNNING",
            "started_at": _iso(info["started_at"]),
            "progress_percent": info["progress"],
            "recipe_code": (b.recipe_name or f"PRG {b.program_no}")[:120],
            "source_updated_at": _iso(now),
            "metadata": {
                "orgatex_machine_no": info["machine_no"],
                "program_no": b.program_no,
                "program_no_planning": b.program_no,
                **program_meta,
                "current_step": info["step"],
                "total_steps": info["total_steps"],
                "progress_basis": info["progress_basis"],
                "planned_water_liters": _num(b.total_water_l),
                "fabric_weight_kg": _num(b.fabric_weight_kg),
                "liquor_ratio": _num(b.liquor_ratio),
            },
        }})
    for run_id, info in completed.items():
        b = info["batch"]
        metadata = {
            "orgatex_machine_no": info["machine_no"],
            "planned_water_liters": _num(b.total_water_l) if b is not None else None,
            "actual_power_kwh": info["power_kwh"],
            "actual_steam_kg": info["steam_kg"],
        }
        if info["water_l"]:
            metadata["actual_water_liters"] = info["water_l"]
        run_payloads.append({"run_id": run_id, "meta": {"machine_no": info["machine_no"], "batch_ref": info["batch_ref"], "asset_id": info["asset_id"], "started_at": _iso(info["started_at"])}, "status": "COMPLETED", "payload": {
            "batch_no": info["batch_ref"].upper(),
            "asset_id": info["asset_id"],
            "process_type": "jetflow",
            "source_system": SOURCE_SYSTEM,
            "external_run_id": run_id,
            "run_status": "COMPLETED",
            "started_at": _iso(info["started_at"]),
            "ended_at": _iso(max(info["ended_at"], info["started_at"]) if info["started_at"] else info["ended_at"]),
            "progress_percent": 100,
            "source_updated_at": _iso(now),
            "metadata": metadata,
        }})

    # COMPLETED dikirim lebih dulu supaya DA tidak menolak RUNNING baru di asset yang sama.
    run_payloads.sort(key=lambda r: 0 if r["status"] == "COMPLETED" else 1)
    return {
        "generated_at": _iso(now),
        "production_batches": batch_payloads,
        "process_runs": run_payloads,
        "live_values": live_payloads,
        "skipped": skipped,
    }


# ---------------------------------------------------------------------------
# Pengiriman ke DA
# ---------------------------------------------------------------------------

class DABridgeService:
    _lock = threading.Lock()
    _session = requests.Session()  # koneksi dipakai ulang antar request
    last_result: Dict[str, Any] = {"status": "BELUM_JALAN"}

    @classmethod
    def _post(cls, cfg: BridgeConfig, path: str, payload: Dict[str, Any]) -> Tuple[bool, int, str]:
        headers = {"Content-Type": "application/json"}
        if cfg.api_key:
            headers["X-API-Key"] = cfg.api_key
        try:
            resp = cls._session.post(f"{cfg.request_url}{path}", json=payload, headers=headers, timeout=10)
        except requests.RequestException as e:
            return False, 0, f"DA tidak bisa dihubungi: {e.__class__.__name__}"
        if resp.ok:
            return True, resp.status_code, ""
        try:
            detail = resp.json().get("message") or resp.text
        except ValueError:
            detail = resp.text
        return False, resp.status_code, str(detail)[:300]

    @classmethod
    def preview(cls) -> Dict[str, Any]:
        cfg = BridgeConfig()
        for db in database.get_db():
            plan = build_plan(db, cfg, BridgeState(cfg.state_path), read_programs=False)
            break
        return {
            "config": cfg.public(),
            "generated_at": plan["generated_at"],
            "counts": {k: len(plan[k]) for k in ("production_batches", "process_runs", "live_values", "skipped")},
            "production_batches": [item["payload"] for item in plan["production_batches"]],
            "process_runs": [item["payload"] for item in plan["process_runs"]],
            "live_values": plan["live_values"],
            "skipped": plan["skipped"],
        }

    @classmethod
    def run_once(cls) -> Dict[str, Any]:
        if not cls._lock.acquire(blocking=False):
            return {"status": "SEDANG_JALAN"}
        try:
            cfg = BridgeConfig()
            state = BridgeState(cfg.state_path)
            for db in database.get_db():
                plan = build_plan(db, cfg, state)
                break
            result = {"started_at": plan["generated_at"], "base_url": cfg.base_url,
                      "sent": {"production_batches": 0, "process_runs": 0, "live_values": 0},
                      "errors": [], "skipped": len(plan["skipped"])}

            def record_error(kind: str, ref: str, code: int, message: str):
                result["errors"].append({"jenis": kind, "ref": ref, "http": code, "pesan": message})

            for item in plan["production_batches"]:
                ok, code, msg = cls._post(cfg, "/api/v1/batch/production-batches", item["payload"])
                if ok:
                    state.data["batches"][item["payload"]["batch_no"]] = item["digest"]
                    result["sent"]["production_batches"] += 1
                else:
                    record_error("production_batch", item["payload"]["batch_no"], code, msg)
                    if code == 0:
                        break

            if not any(e["http"] == 0 for e in result["errors"]):
                for item in plan["process_runs"]:
                    ok, code, msg = cls._post(cfg, "/api/v1/batch/process-runs", item["payload"])
                    if ok:
                        meta = item["meta"]
                        state.data["runs"][item["run_id"]] = {**meta, "status": item["status"], "updated_at": plan["generated_at"]}
                        result["sent"]["process_runs"] += 1
                    else:
                        record_error("process_run", item["run_id"], code, msg)
                        if code == 0:
                            break

            if not any(e["http"] == 0 for e in result["errors"]):
                for item in plan["live_values"]:
                    ok, code, msg = cls._post(cfg, "/api/v1/ingestion/live-values", item)
                    if ok:
                        result["sent"]["live_values"] += 1
                    else:
                        record_error("live_values", item["asset_id"], code, msg)
                        if code == 0:
                            break

            state.save()
            result["status"] = "OK" if not result["errors"] else ("DA_OFFLINE" if any(e["http"] == 0 for e in result["errors"]) else "SEBAGIAN_GAGAL")
            result["errors"] = result["errors"][:50]
            cls.last_result = result
            return result
        except Exception as e:
            logger.exception("Jembatan DA gagal")
            cls.last_result = {"status": "ERROR", "pesan": str(e)}
            return cls.last_result
        finally:
            cls._lock.release()

    @classmethod
    def status(cls) -> Dict[str, Any]:
        cfg = BridgeConfig()
        state = BridgeState(cfg.state_path)
        runs = state.data["runs"].values()
        return {
            "config": cfg.public(),
            "last_result": cls.last_result,
            "tracked_batches": len(state.data["batches"]),
            "tracked_runs": {"RUNNING": sum(1 for r in runs if r.get("status") == "RUNNING"),
                             "COMPLETED": sum(1 for r in runs if r.get("status") == "COMPLETED")},
        }
