"""
Logs & Telemetry Route
Handles On-The-Fly Reading and Permanent PostgreSQL Ingestion
"""

from fastapi import APIRouter, HTTPException, Depends, Query
from typing import Optional, List, Any
from datetime import datetime, timedelta
from sqlalchemy.orm import Session
from sqlalchemy import desc, func, or_

from ..database import get_db
from ..models.schema_pg import Machine, DatalogCyclicRecord, DatalogAlarm, BatchHeader, OperatorIntervention, BatchConsumption
from ..services.ingestion import LogIngestionService
from ..services.reader import SetexFolderReader
from ..services.setex_tcp_client import SetexTcpClient
from ..services.alarm_catalog_service import explain_alarm, get_alarm_text
from ..services import da_history_lookup

router = APIRouter(prefix="/api/logs", tags=["Logs & Ingestion"])


def _resolve_alarm_fields(alarm_code: Any, raw_text: Optional[str], raw_severity: Optional[str], machine_no: str, lang: str = "en") -> dict:
    """Resolve alarm title, detail, full text, and severity via explain_alarm & get_alarm_text."""
    info = explain_alarm(alarm_code, machine_no=machine_no, lang=lang)
    full_text = get_alarm_text(alarm_code, machine_no=machine_no, lang=lang, include_detail=True)
    raw_clean = (raw_text or "").strip()
    is_generic_raw = (not raw_clean) or raw_clean.lower().startswith("alarm code #")

    resolved_text = full_text if info.get("found") else (raw_clean if not is_generic_raw else full_text)
    resolved_title = info.get("title") if info.get("found") else (raw_clean if not is_generic_raw else info.get("title", resolved_text))
    resolved_detail = info.get("detail") or ""
    resolved_severity = info.get("severity") if info.get("found") else (raw_severity or ("INFO" if str(alarm_code) == "0" else "WARNING"))

    return {
        "alarm_text": resolved_text,
        "alarm_title": resolved_title,
        "alarm_detail": resolved_detail,
        "alarm_found": bool(info.get("found")),
        "alarm_source": info.get("source") or "unknown",
        "severity": resolved_severity,
    }

_RECIPE_CACHE: dict = {}
_RECIPE_TTL_SEC = 300


def _step_from_orgatex_program(db: Session, machine_no: str, prog_no: Optional[int], step_no: Optional[int]):
    """Nama + fungsi langkah dari program di database Orgatex (tanpa FTP), disimpan 5 menit per program."""
    if not prog_no or not step_no:
        return None
    import time as _t
    key = (machine_no, int(prog_no))
    hit = _RECIPE_CACHE.get(key)
    if not hit or _t.monotonic() - hit[0] > _RECIPE_TTL_SEC:
        try:
            steps = LogIngestionService.load_recipe_steps_from_db(db, machine_no=machine_no, prog_no=prog_no, auto_download=False)
        except Exception:
            steps = []
        hit = (_t.monotonic(), {int(st.get("no") or 0): st for st in steps})
        _RECIPE_CACHE[key] = hit
    st = hit[1].get(int(step_no))
    if not st:
        return None
    name = str(st.get("name") or "").strip()
    if not name or name.lower().startswith("langkah"):
        return None
    return {"name": name, "func_id": int(st.get("func_id") or 0) or None}


@router.get("/live-overview")
def get_live_overview(db: Session = Depends(get_db)):
    """
    Ringkasan live semua mesin untuk Process Picture dalam beberapa query, tanpa FTP:
    batch & langkah dari tabel Orgatex (machine_ftp_status / machines), program dari batch_headers,
    nama langkah + suhu dari snapshot DA (asset_snapshot, hanya baca) dengan program Orgatex sebagai
    cadangan, dan alarm aktif (belum clear) milik batch yang sedang jalan.
    """
    from ..models.schema_pg import MachineFtpStatus
    from datetime import timezone as _tz

    machines = db.query(Machine).all()
    ftp_rows = {}
    try:
        ftp_rows = {str(r.machine_no or "").upper(): r for r in db.query(MachineFtpStatus).all()}
    except Exception:
        db.rollback()

    base = {}
    for m in machines:
        no = str(m.machine_no or "").upper()
        f = ftp_rows.get(no)
        fresh = bool(f and f.can_read_ftp)
        batch = ((f.active_batch or "").strip() if fresh else "") or (m.current_batch or "").strip() or None
        if batch and batch.upper() == "UNKNOWN":
            batch = None
        step = f.current_step if fresh and f.current_step is not None else m.current_step
        base[no] = {"m": m, "batch": batch, "step": int(step) if step is not None else None}

    batches = {b["batch"] for b in base.values() if b["batch"]}
    headers = {}
    if batches:
        for bh in db.query(BatchHeader).filter(or_(BatchHeader.batch_ref_no.in_(batches), BatchHeader.batch_no.in_(batches))).all():
            if bh.batch_no:
                headers.setdefault(bh.batch_no, bh)
            headers[bh.batch_ref_no] = bh

    now = datetime.now(_tz.utc)
    _fmt = lambda ts: ts.astimezone().strftime("%Y-%m-%d %H:%M:%S") if ts and ts.tzinfo else (ts.strftime("%Y-%m-%d %H:%M:%S") if ts else None)

    def _alarm(code, raw_title, severity, no, ts, step_no=None, detail=None, ident=None):
        res = _resolve_alarm_fields(code, raw_title, severity, machine_no=no)
        return {
            "id": ident, "alarm_code": code, "timestamp": _fmt(ts), "step_no": step_no,
            "alarm_title": res["alarm_title"], "alarm_detail": res["alarm_detail"] or (detail or ""),
            "severity": res["severity"],
        }

    # Alarm aktif: datalog_alarms Orgatex tidak pernah diberi waktu clear, jadi status ACTIVE diambil
    # dari alarm_event DA. Bila DA tidak terbaca, cadangannya alarm batch berjalan 30 menit terakhir.
    alarms_by_machine = {}
    da_alarms = da_history_lookup.active_alarms(base.keys())
    alarm_source = "da" if da_alarms is not None else "orgatex_recent"
    if da_alarms is not None:
        for no, items in da_alarms.items():
            seen = set()
            for a in items:
                if a["alarm_code"] in seen:
                    continue  # kode sama tercatat ganda dengan nomor batch berbeda
                seen.add(a["alarm_code"])
                alarms_by_machine.setdefault(no, []).append(
                    _alarm(a["alarm_code"], a["title"], a["severity"], no, a["occurred_at"], detail=a["detail"], ident=a["id"]))
    elif batches:
        alarm_rows = (
            db.query(DatalogAlarm)
            .filter(DatalogAlarm.machine_no.in_(list(base)), DatalogAlarm.batch_ref_no.in_(batches),
                    DatalogAlarm.alarm_timestamp >= func.now() - timedelta(minutes=30))
            .order_by(desc(DatalogAlarm.alarm_timestamp))
            .limit(500)
            .all()
        )
        for a in alarm_rows:
            no_a = str(a.machine_no or "").upper()
            b = base.get(no_a)
            if b and a.batch_ref_no == b["batch"] and str(a.alarm_code) not in ("0", "20", "256", "5899"):
                alarms_by_machine.setdefault(no_a, []).append(
                    _alarm(a.alarm_code, a.alarm_text, a.severity, no_a, a.alarm_timestamp, step_no=a.step_no, ident=a.id))

    snaps = da_history_lookup.live_snapshots(base.keys())

    out = {}
    for no, b in base.items():
        m, batch, step = b["m"], b["batch"], b["step"]
        bh = headers.get(batch) if batch else None
        snap = snaps.get(no) or {}
        snap_fresh = bool(snap.get("updated_at") and (now - snap["updated_at"]).total_seconds() < 300)
        same_batch = bool(snap and batch and str(snap.get("batch_no") or "").strip() == batch)

        prog_no = int(bh.program_no) if bh and bh.program_no else (snap.get("program_no") if same_batch else None)
        prog_name = (bh.recipe_name.strip() if bh and bh.recipe_name else None) or (snap.get("program_name") if same_batch else None)

        step_name = func_id = step_sv = None
        step_source = None
        if same_batch and snap.get("current_step") == step and snap.get("step_name"):
            step_name, func_id, step_sv, step_source = snap["step_name"], snap.get("func_id"), snap.get("step_sv"), "da"
        else:
            hit = _step_from_orgatex_program(db, no, prog_no, step)
            if hit:
                step_name, func_id, step_source = hit["name"], hit["func_id"], "orgatex"

        temp = snap.get("main_temp") if snap_fresh and same_batch and snap.get("main_temp") is not None else (
            float(m.current_temp) if m.current_temp is not None else None)

        alarms = alarms_by_machine.get(no, [])
        out[m.machine_no] = {
            "status": m.status,
            "batch_no": batch,
            "program_no": prog_no,
            "program_code": f"M_{int(prog_no):04d}" if prog_no else None,
            "program_name": prog_name,
            "customer": (bh.customer if bh and bh.customer and bh.customer.strip() not in ("", "-") else None),
            "current_step": step,
            "total_steps": snap.get("total_steps") if same_batch else None,
            "progress_percent": snap.get("progress_percent") if same_batch else None,
            "current_step_name": step_name,
            "current_func_id": func_id,
            "current_step_sv": step_sv,
            "step_source": step_source,
            "current_temp": round(temp, 1) if temp is not None else None,
            "is_alarm_active": len(alarms) > 0,
            "alarm_count": len(alarms),
            "active_alarms": alarms[:20],
        }
    return {"generated_at": now.isoformat(), "da_snapshot": bool(snaps), "alarm_source": alarm_source, "machines": out}


@router.get("/live/{machine_no}")
def get_live_machine_telemetry(
    machine_no: str,
    db: Session = Depends(get_db)
):
    """
    On-The-Fly Data Acquisition:
    Reads machine shared folder / HMI FTP directly, persists new telemetry permanently to PostgreSQL,
    and returns real-time curve, current temperature, and active alarm states.
    """
    mach_clean = machine_no.upper()

    m = db.query(Machine).filter(Machine.machine_no == mach_clean).first()
    if not m:
        raise HTTPException(status_code=404, detail=f"Mesin '{mach_clean}' tidak ditemukan di database.")

    # Selalu baca dari database (diisi oleh da-batch-worker & da-setex-collector), tanpa koneksi FTP/TCP langsung
    return LogIngestionService.get_machine_live_from_db(db, m)

@router.post("/sync/{machine_no}")
def sync_all_logs(machine_no: str, db: Session = Depends(get_db)):
    """
    Membaca ulang status terbaru dari database (sinkronisasi FTP dikelola oleh da-batch-worker).
    """
    m = db.query(Machine).filter(Machine.machine_no == machine_no.upper()).first()
    if not m:
        raise HTTPException(status_code=404, detail="Mesin tidak ditemukan")

    res = LogIngestionService.get_machine_live_from_db(db, m)
    return {
        "status": "db_refreshed",
        "machine_no": m.machine_no,
        "new_points_persisted": 0,
        "new_alarms_persisted": 0,
        "total_points_in_session": len(res.get("curve") or []),
        "storage": "PostgreSQL (da-batch-worker & da-setex-collector)"
    }

@router.get("/history/{machine_no}")
def get_historical_telemetry(
    machine_no: str, 
    batch_no: Optional[str] = None,
    limit: int = Query(default=500, le=2000),
    db: Session = Depends(get_db)
):
    """
    Queries permanently stored telemetry curves from PostgreSQL.
    """
    query = db.query(DatalogCyclicRecord).filter(
        DatalogCyclicRecord.machine_no == machine_no.upper()
    )

    if batch_no:
        query = query.filter(DatalogCyclicRecord.batch_ref_no == batch_no)

    records = query.order_by(DatalogCyclicRecord.log_timestamp.asc()).limit(limit).all()

    return {
        "machine_no": machine_no.upper(),
        "total_records": len(records),
        "records": [
            {
                "timestamp": r.log_timestamp.strftime("%Y-%m-%d %H:%M:%S") if r.log_timestamp else "",
                "batch_no": r.batch_ref_no,
                "temp_pv": float(r.temp_pv) if r.temp_pv else 0.0,
                "temp_sp": float(r.temp_sp) if r.temp_sp else 0.0,
                "temp_pt100_t2": float(r.temp_pt100_t2) if r.temp_pt100_t2 else 0.0,
                "pump_speed_percent": float(r.pump_speed_percent) if r.pump_speed_percent else 0.0,
                "reel_speed_mpm": float(r.reel_speed_mpm) if r.reel_speed_mpm else 0.0,
                "step_no": r.step_no
            }
            for r in records
        ]
    }

def _duration_text(sec: int) -> str:
    if sec < 60:
        return f"{sec} dtk"
    if sec < 3600:
        return f"{sec // 60} mnt"
    return f"{sec // 3600} jam {(sec % 3600) // 60} mnt"


def _fmt_ts(ts) -> Optional[str]:
    return ts.strftime("%Y-%m-%d %H:%M:%S") if ts else None


@router.get("/batch-history")
def get_batch_history(
    machine_no: Optional[str] = Query(None, description="Filter kode mesin (misal: 1A, DA01, SEMUA)"),
    search: Optional[str] = Query(None, description="Pencarian nomor batch, referensi, mesin, resep, customer, artikel, warna"),
    days: int = Query(default=30, ge=0, description="Hanya batch yang berakhir dalam N hari terakhir; 0 = semua"),
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    db: Session = Depends(get_db)
):
    """
    Daftar batch yang sudah tercatat di datalog (riwayat batch), terbaru dulu.
    Rentang tanggal dan pencarian dikerjakan di database sebelum dibatasi, supaya
    hasil pencarian tidak hilang hanya karena berada di luar 100 baris pertama.
    Nilai yang tidak diketahui dikirim sebagai null, bukan diisi nilai contoh.
    """
    cyc = DatalogCyclicRecord
    agg = db.query(
        cyc.batch_ref_no.label("ref"),
        cyc.machine_no.label("mach"),
        func.min(cyc.log_timestamp).label("start_time"),
        func.max(cyc.log_timestamp).label("end_time"),
        func.count(cyc.log_timestamp).label("total_points"),
        func.max(cyc.temp_pv).label("max_temp"),
    ).filter(cyc.log_timestamp <= func.now())
    if days > 0:
        # Hypertable: batas waktu ini membuat database hanya membaca chunk yang relevan
        agg = agg.filter(cyc.log_timestamp >= func.now() - timedelta(days=days))
    if machine_no and machine_no.upper() not in ("SEMUA", "ALL", ""):
        agg = agg.filter(cyc.machine_no == machine_no.upper())
    agg = agg.group_by(cyc.batch_ref_no, cyc.machine_no).subquery()

    q = db.query(agg, BatchHeader).outerjoin(BatchHeader, BatchHeader.batch_ref_no == agg.c.ref)
    needle = (search or "").strip()
    if needle:
        like = f"%{needle}%"
        q = q.filter(or_(
            agg.c.ref.ilike(like), agg.c.mach.ilike(like),
            BatchHeader.batch_no.ilike(like), BatchHeader.recipe_name.ilike(like),
            BatchHeader.customer.ilike(like), BatchHeader.article.ilike(like),
            BatchHeader.color_name.ilike(like),
        ))
    rows = q.order_by(desc(agg.c.end_time)).offset(offset).limit(limit + 1).all()
    has_more = len(rows) > limit
    rows = rows[:limit]

    refs = list({r.ref for r in rows if r.ref})
    alarm_counts = {}
    if refs:
        alarm_counts = {
            (mach, ref): int(cnt)
            for ref, mach, cnt in (
                db.query(
                    DatalogAlarm.batch_ref_no,
                    DatalogAlarm.machine_no,
                    func.count(DatalogAlarm.id),
                )
                .filter(DatalogAlarm.batch_ref_no.in_(refs))
                .group_by(DatalogAlarm.batch_ref_no, DatalogAlarm.machine_no)
                .all()
            )
        }
    names = {m.machine_no: m.display_name for m in db.query(Machine.machine_no, Machine.display_name).all()}

    results = []
    for r in rows:
        bh = r.BatchHeader
        duration_sec = int((r.end_time - r.start_time).total_seconds()) if (r.start_time and r.end_time) else 0
        results.append({
            "batch_ref_no": r.ref,
            "batch_no": (bh.batch_no if bh and bh.batch_no else None) or r.ref,
            "machine_no": r.mach,
            "machine_name": names.get(r.mach),
            "recipe_name": bh.recipe_name if bh else None,
            "program_no": bh.program_no if bh and bh.program_no else None,
            "program_code": f"M_{bh.program_no:04d}" if bh and bh.program_no else None,
            "customer": bh.customer if bh else None,
            "article": bh.article if bh else None,
            "color_code": bh.color_code if bh else None,
            "color_name": bh.color_name if bh else None,
            "fabric_weight_kg": float(bh.fabric_weight_kg) if bh and bh.fabric_weight_kg is not None else None,
            "has_header": bh is not None,
            "info_source": "orgatex" if bh else None,
            "start_time": _fmt_ts(r.start_time),
            "end_time": _fmt_ts(r.end_time),
            "date": r.end_time.strftime("%Y-%m-%d") if r.end_time else None,
            "duration_seconds": duration_sec,
            "duration_text": _duration_text(duration_sec),
            "total_points": r.total_points or 0,
            "max_temp": float(r.max_temp) if r.max_temp is not None else None,
            "alarm_count": int(alarm_counts.get((r.mach, r.ref), 0)),
        })

    return {"total": len(results), "has_more": has_more, "batches": results}

@router.get("/batch-detail/{machine_no}/{batch_ref_no}")
def get_batch_history_detail(
    machine_no: str,
    batch_ref_no: str,
    db: Session = Depends(get_db)
):
    """
    Mengambil data detail lengkap batch yang sudah dikerjakan (riwayat),
    menghasilkan format data yang identik dengan /api/logs/live/ (active batch):
    - Curve telemetri lengkap (PV, SP, T2)
    - Timeline resep program beserta durasi aktual setiap langkah
    - Daftar alarm & intervensi operator
    """
    mach_clean = machine_no.upper()
    ref_clean = batch_ref_no.strip()

    m_obj = db.query(Machine).filter(Machine.machine_no == mach_clean).first()
    bh = db.query(BatchHeader).filter(BatchHeader.batch_ref_no == ref_clean).first()

    # Ambil kurva telemetri dari database
    records = db.query(DatalogCyclicRecord).filter(
        DatalogCyclicRecord.machine_no == mach_clean,
        DatalogCyclicRecord.batch_ref_no == ref_clean
    ).order_by(DatalogCyclicRecord.log_timestamp.asc()).all()

    if not records:
        # Fallback jika record dicatat tanpa filter machine_no tertentu
        records = db.query(DatalogCyclicRecord).filter(
            DatalogCyclicRecord.batch_ref_no == ref_clean
        ).order_by(DatalogCyclicRecord.log_timestamp.asc()).all()

    curve = [
        {
            "timestamp": r.log_timestamp.strftime("%Y-%m-%d %H:%M:%S") if r.log_timestamp else "",
            "vessel_pressure_bar": float(r.vessel_pressure_bar) if r.vessel_pressure_bar is not None else None,
            "temp_pv": float(r.temp_pv) if r.temp_pv is not None else 0.0,
            "temp_sp": float(r.temp_sp) if r.temp_sp is not None else 0.0,
            "temp_pt100_t2": float(r.temp_pt100_t2) if r.temp_pt100_t2 is not None else 0.0,
            "pump_speed_percent": float(r.pump_speed_percent) if r.pump_speed_percent is not None else 0.0,
            "reel_speed_mpm": float(r.reel_speed_mpm) if r.reel_speed_mpm is not None else 0.0,
            "step_no": r.step_no or 1
        }
        for r in records
    ]

    # Waktu dan titik per langkah, dikelompokkan sekali (bukan menyaring seluruh kurva untuk tiap langkah)
    step_times = {}
    points_by_step = {}
    for r, pt in zip(records, curve):
        s_no = r.step_no or 1
        ts = r.log_timestamp
        points_by_step.setdefault(s_no, []).append(pt)
        if s_no not in step_times:
            step_times[s_no] = {"start": ts, "end": ts}
        else:
            if ts < step_times[s_no]["start"]:
                step_times[s_no]["start"] = ts
            if ts > step_times[s_no]["end"]:
                step_times[s_no]["end"] = ts

    # Ambil langkah resep program langsung dari database (tanpa baca FTP)
    recipe_steps = []
    try:
        recipe_steps = LogIngestionService.load_recipe_steps_from_db(
            db,
            machine_no=mach_clean,
            prog_no=bh.program_no if bh else None,
            program_name=bh.recipe_name if bh else None,
            # Riwayat hanya membaca database; tidak membuka FTP ke mesin saat halaman dibuka
            auto_download=False,
        )
    except Exception:
        pass

    recipe_found = bool(recipe_steps)
    steps_source = "program" if recipe_found else "telemetry"

    if not recipe_steps and step_times:
        for s_no in sorted(step_times.keys()):
            recipe_steps.append({
                "no": s_no,
                "func_id": None,
                "name": "",
                "set_time": 0,
                "program_sv": None,
                "icon": "",
                "type": "PROCESS",
                "comment": "",
                "params": [],
                "p1": "0", "p2": "0", "p3": "0",
                "sub_steps": []
            })

    # Perkualitasi info langkah resep dengan timing aktual
    max_step = max(step_times.keys()) if step_times else len(recipe_steps)
    for st in recipe_steps:
        s_no = st.get("no", 1)
        st_info = step_times.get(s_no)
        if st_info:
            s_start = st_info["start"]
            s_end = st_info["end"]
            st["start_time"] = s_start.strftime("%Y-%m-%d %H:%M:%S")
            st["end_time"] = s_end.strftime("%Y-%m-%d %H:%M:%S")
            dur = max(0, int((s_end - s_start).total_seconds()))
            st["duration_seconds"] = dur
            st["duration_text"] = _duration_text(dur)
            st["time_status"] = "ON_TRACK"
            st["delta_text"] = "✓ Selesai"
        else:
            st["time_status"] = "ON_TRACK"
            st["delta_text"] = "✓ Selesai"

        # Attach telemetry data and determine if this step has temperature setpoint
        step_pts = points_by_step.get(s_no, [])
        if step_pts:
            pv_vals = [float(p["temp_pv"]) for p in step_pts if p.get("temp_pv") is not None]
            sp_vals = [float(p["temp_sp"]) for p in step_pts if p.get("temp_sp") is not None]
            t2_vals = [float(p["temp_pt100_t2"]) for p in step_pts if p.get("temp_pt100_t2") is not None]
            pump_vals = [float(p["pump_speed_percent"]) for p in step_pts if p.get("pump_speed_percent") is not None]
            reel_vals = [float(p["reel_speed_mpm"]) for p in step_pts if p.get("reel_speed_mpm") is not None]

            has_temp_target = False
            st_type = str(st.get("type") or "").upper()
            if st_type in ("HEAT", "COOL", "HOLD", "TEMP"):
                has_temp_target = True
            elif st.get("func_id") in (140, 141, 142, 145, 146, 121, 131, 150):
                has_temp_target = True
            else:
                for sub in st.get("sub_steps", []):
                    sub_type = str(sub.get("type") or "").upper()
                    if sub_type in ("HEAT", "COOL", "HOLD", "TEMP") or sub.get("func_id") in (140, 141, 142, 145, 146, 121, 131, 150):
                        has_temp_target = True
                        break
                    if any(p.get("unit") == "°C" for p in sub.get("params", [])):
                        has_temp_target = True
                        break
                    if "°C" in str(sub.get("p1") or "") or "°C" in str(sub.get("p2") or ""):
                        has_temp_target = True
                        break
            if not has_temp_target:
                if "°C" in str(st.get("p1") or "") or "°C" in str(st.get("p2") or ""):
                    has_temp_target = True
                elif any(p.get("unit") == "°C" for p in st.get("params", [])):
                    has_temp_target = True

            st["has_temp_target"] = has_temp_target
            st["telemetry"] = {
                "point_count": len(step_pts),
                "pv_start": round(pv_vals[0], 1) if pv_vals else None,
                "pv_end": round(pv_vals[-1], 1) if pv_vals else None,
                "pv_min": round(min(pv_vals), 1) if pv_vals else None,
                "pv_max": round(max(pv_vals), 1) if pv_vals else None,
                "pv_avg": round(sum(pv_vals) / len(pv_vals), 1) if pv_vals else None,
                "sp": (round(sp_vals[-1], 1) if sp_vals else None) if has_temp_target else None,
                "t2_avg": round(sum(t2_vals) / len(t2_vals), 1) if t2_vals else None,
                "pump_avg": round(sum(pump_vals) / len(pump_vals), 1) if pump_vals else None,
                "reel_avg": round(sum(reel_vals) / len(reel_vals), 1) if reel_vals else None,
            }
        else:
            st["has_temp_target"] = False
            st["telemetry"] = None

    # Ambil alarm untuk batch ini
    alarms_db = db.query(DatalogAlarm).filter(
        DatalogAlarm.batch_ref_no == ref_clean
    ).order_by(DatalogAlarm.alarm_timestamp.asc()).all()

    formatted_alarms = []
    for a in alarms_db:
        resolved = _resolve_alarm_fields(a.alarm_code, a.alarm_text, a.severity, machine_no=mach_clean, lang="en")
        formatted_alarms.append({
            "id": a.id,
            "timestamp": a.alarm_timestamp.strftime("%Y-%m-%d %H:%M:%S") if a.alarm_timestamp else "",
            "date": a.alarm_timestamp.strftime("%Y-%m-%d") if a.alarm_timestamp else "",
            "time": a.alarm_timestamp.strftime("%H:%M:%S") if a.alarm_timestamp else "",
            "alarm_code": a.alarm_code,
            "alarm_text": resolved["alarm_text"],
            "alarm_title": resolved["alarm_title"],
            "alarm_detail": resolved["alarm_detail"],
            "alarm_found": resolved["alarm_found"],
            "alarm_source": resolved["alarm_source"],
            "severity": resolved["severity"],
            "step_no": a.step_no,
            "batch_no": a.batch_ref_no,
            "is_intervention": str(a.alarm_code) in ("0", "20", "256", "5899"),
            "category": "INTERVENTION" if str(a.alarm_code) in ("0", "20", "256", "5899") else "ALARM"
        })

    # Ambil intervensi untuk batch ini
    interventions_db = db.query(OperatorIntervention).filter(
        OperatorIntervention.batch_no == ref_clean
    ).order_by(OperatorIntervention.timestamp.asc()).all()

    formatted_interventions = [
        {
            "id": i.id,
            "timestamp": i.timestamp.strftime("%Y-%m-%d %H:%M:%S") if i.timestamp else "",
            "batch_no": i.batch_no,
            "step_no": i.step_no,
            "parameter_name": i.parameter_name,
            "unit": i.unit,
            "value_before": float(i.value_before) if i.value_before else 0.0,
            "value_after": float(i.value_after) if i.value_after else 0.0,
            "delta": float(i.delta) if i.delta else 0.0,
            "notes": i.notes
        }
        for i in interventions_db
    ]

    last_pv = curve[-1]["temp_pv"] if curve else 0.0
    last_sp = curve[-1]["temp_sp"] if curve else 0.0
    start_str = curve[0]["timestamp"] if curve else "-"
    end_str = curve[-1]["timestamp"] if curve else "-"

    # Ambil data konsumsi utilitas batch (Object 1035) jika ada
    consumption_db = db.query(BatchConsumption).filter(
        BatchConsumption.batch_ref_no == ref_clean
    ).order_by(desc(BatchConsumption.recorded_at)).first()

    consumption_data = {
        "water_liters": float(consumption_db.water_liters) if consumption_db and consumption_db.water_liters is not None else 0.0,
        "power_kwh": float(consumption_db.power_kwh) if consumption_db and consumption_db.power_kwh is not None else 0.0,
        "steam_kg": float(consumption_db.steam_kg) if consumption_db and consumption_db.steam_kg is not None else 0.0,
        "runtime_minutes": float(consumption_db.runtime_minutes) if consumption_db and consumption_db.runtime_minutes is not None else 0.0
    } if consumption_db else None

    batch_display = bh.batch_no if bh and bh.batch_no else ref_clean
    recipe_display = bh.recipe_name if bh and bh.recipe_name else None
    start_ts = records[0].log_timestamp if records else None
    end_ts = records[-1].log_timestamp if records else None
    total_sec = int((end_ts - start_ts).total_seconds()) if (start_ts and end_ts) else 0

    is_797 = mach_clean in ("DA01", "M_95") or "797" in mach_clean

    return {
        "machine_no": mach_clean,
        "batch_no": batch_display,
        "batch_ref_no": ref_clean,
        "status": "COMPLETED",
        "controller_type": "SETEX 797CE (Windows CE)" if is_797 else (m_obj.controller_type if m_obj else "SECOM 777 (Windows CE)"),
        "controller_name": "SETEX Secom 797CE" if is_797 else "SETEX Secom 777",
        "database_mode": "POSTGRES",
        "is_live_hmi": False,
        "is_archive": True,
        "machine_name": m_obj.display_name if m_obj else None,
        "has_header": bh is not None,
        "recipe_found": recipe_found,
        "steps_source": steps_source,
        "info_source": "orgatex" if bh else None,
        "da_asset_id": None,
        "order_no": None,
        "prog_no": bh.program_no if bh and bh.program_no else None,
        "program_code": f"M_{bh.program_no:04d}" if bh and bh.program_no else None,
        "program_name": recipe_display,
        "recipe_name": recipe_display,
        "customer": bh.customer if bh else None,
        "article": bh.article if bh else None,
        "color_code": bh.color_code if bh else None,
        "color_name": bh.color_name if bh else None,
        "color_hex": f"#{bh.color_rgb & 0xFF:02x}{(bh.color_rgb >> 8) & 0xFF:02x}{(bh.color_rgb >> 16) & 0xFF:02x}" if bh and bh.color_rgb is not None else None,
        "fabric_weight_kg": float(bh.fabric_weight_kg) if bh and bh.fabric_weight_kg is not None else None,
        "duration_seconds": total_sec,
        "duration_text": _duration_text(total_sec),
        "current_step": max_step,
        "current_temp": last_pv,
        "current_sp": last_sp,
        "start_time": start_str,
        "end_time": end_str,
        "is_alarm_active": False,
        "total_points": len(curve),
        "curve": curve,
        "steps": recipe_steps,
        "alarms": formatted_alarms,
        "interventions": formatted_interventions,
        "consumption": consumption_data
    }

@router.get("/alarms/{machine_no}")
def get_stored_alarms(
    machine_no: str,
    date: Optional[str] = Query(None, description="Filter tanggal spesifik (format: YYYY-MM-DD)"),
    start_date: Optional[str] = Query(None, description="Filter rentang awal tanggal (format: YYYY-MM-DD)"),
    end_date: Optional[str] = Query(None, description="Filter rentang akhir tanggal (format: YYYY-MM-DD)"),
    order_by: str = Query("datetime", description="Kolom sorting: 'datetime' / 'alarm_timestamp'"),
    order: str = Query("desc", description="Arah urutan: 'desc' (terbaru) atau 'asc' (terlama)"),
    category: Optional[str] = Query(None, description="Filter kategori: 'ALL', 'ALARM', atau 'INTERVENTION'"),
    lang: str = Query(default="en", description="Bahasa penjelasan alarm: en atau de"),
    limit: int = Query(default=200, le=2000),
    db: Session = Depends(get_db)
):
    """
    Mengambil data riwayat alarm & intervensi operator HMI berdasarkan tanggal,
    diurutkan strictly dengan ORDER BY date time (DatalogAlarm.alarm_timestamp).
    """
    m_no = machine_no.upper()
    query = db.query(DatalogAlarm).filter(DatalogAlarm.machine_no == m_no)

    # Filter berdasarkan tanggal spesifik (YYYY-MM-DD)
    if isinstance(date, str) and date.strip():
        try:
            d_str = date.strip()
            d_start = datetime.strptime(f"{d_str} 00:00:00", "%Y-%m-%d %H:%M:%S")
            d_end = datetime.strptime(f"{d_str} 23:59:59", "%Y-%m-%d %H:%M:%S")
            query = query.filter(DatalogAlarm.alarm_timestamp >= d_start, DatalogAlarm.alarm_timestamp <= d_end)
        except ValueError:
            pass

    # Filter rentang tanggal awal
    if isinstance(start_date, str) and start_date.strip():
        try:
            s_dt = datetime.strptime(f"{start_date.strip()} 00:00:00", "%Y-%m-%d %H:%M:%S")
            query = query.filter(DatalogAlarm.alarm_timestamp >= s_dt)
        except ValueError:
            pass

    # Filter rentang tanggal akhir
    if isinstance(end_date, str) and end_date.strip():
        try:
            e_dt = datetime.strptime(f"{end_date.strip()} 23:59:59", "%Y-%m-%d %H:%M:%S")
            query = query.filter(DatalogAlarm.alarm_timestamp <= e_dt)
        except ValueError:
            pass

    # ORDER BY Date Time (DatalogAlarm.alarm_timestamp)
    is_asc = isinstance(order, str) and order.strip().lower() == "asc"
    if is_asc:
        query = query.order_by(DatalogAlarm.alarm_timestamp.asc(), DatalogAlarm.id.asc())
    else:
        query = query.order_by(DatalogAlarm.alarm_timestamp.desc(), DatalogAlarm.id.desc())

    limit_val = limit if isinstance(limit, int) else 200
    alarms = query.limit(limit_val).all()

    INTERVENTION_CODES = {"0", "20", "256", "5899"}
    INTERVENTION_KEYWORDS = ("OPERATOR", "INTERVENSI", "INTERVENTION", "CONFIRMATION", "CALL-OFF", "HOLD", "PAUSE", "MANUAL", "CLEARED")

    formatted = []
    for a in alarms:
        code_str = str(a.alarm_code)
        resolved = _resolve_alarm_fields(a.alarm_code, a.alarm_text, a.severity, machine_no=m_no, lang=lang)
        text_upper = (resolved["alarm_text"] or "").upper()
        is_intervention = code_str in INTERVENTION_CODES or any(k in text_upper for k in INTERVENTION_KEYWORDS)
        cat = "INTERVENTION" if is_intervention else "ALARM"

        if isinstance(category, str) and category.upper() not in ("ALL", "") and category.upper() != cat:
            continue

        formatted.append({
            "id": a.id,
            "timestamp": a.alarm_timestamp.strftime("%Y-%m-%d %H:%M:%S") if a.alarm_timestamp else "",
            "date": a.alarm_timestamp.strftime("%Y-%m-%d") if a.alarm_timestamp else "",
            "time": a.alarm_timestamp.strftime("%H:%M:%S") if a.alarm_timestamp else "",
            "alarm_code": a.alarm_code,
            "alarm_text": resolved["alarm_text"],
            "alarm_title": resolved["alarm_title"],
            "alarm_detail": resolved["alarm_detail"],
            "alarm_found": resolved["alarm_found"],
            "alarm_source": resolved["alarm_source"],
            "severity": resolved["severity"],
            "step_no": a.step_no,
            "batch_no": a.batch_ref_no,
            "is_intervention": is_intervention,
            "category": cat,
            "cleared_at": a.cleared_at.strftime("%Y-%m-%d %H:%M:%S") if a.cleared_at else None
        })

    # Available distinct dates for this machine to ease navigation
    date_rows = db.query(DatalogAlarm.alarm_timestamp).filter(
        DatalogAlarm.machine_no == m_no
    ).all()
    available_dates = sorted(list({r[0].strftime("%Y-%m-%d") for r in date_rows if r[0]}), reverse=True)

    return {
        "machine_no": m_no,
        "filter_date": date,
        "order_by": "datetime",
        "order": "asc" if is_asc else "desc",
        "total_alarms": len(formatted),
        "available_dates": available_dates,
        "alarms": formatted
    }

@router.get("/parse")
def parse_direct_log_file(filepath: str):
    """Direct read-only parser for arbitrary log file paths."""
    pts = SetexFolderReader.read_cyclic_log_file(filepath)
    return {"total_records": len(pts), "records": pts}

@router.get("/interventions/{machine_no}")
def get_recorded_interventions(
    machine_no: str,
    batch_no: Optional[str] = None,
    limit: int = Query(default=100, le=500),
    db: Session = Depends(get_db)
):
    """
    Mengambil data riwayat modifikasi parameter & intervensi operator
    dari database PostgreSQL (tabel operator_interventions).
    """
    m_no = machine_no.upper()
    query = db.query(OperatorIntervention).filter(OperatorIntervention.machine_no == m_no)
    if batch_no:
        query = query.filter(OperatorIntervention.batch_no == batch_no)

    records = query.order_by(desc(OperatorIntervention.timestamp)).limit(limit).all()

    return {
        "machine_no": m_no,
        "total_records": len(records),
        "interventions": [
            {
                "id": r.id,
                "timestamp": r.timestamp.strftime("%Y-%m-%d %H:%M:%S") if r.timestamp else "",
                "batch_no": r.batch_no,
                "step_no": r.step_no,
                "parameter_name": r.parameter_name,
                "unit": r.unit,
                "value_before": float(r.value_before) if r.value_before else 0.0,
                "value_after": float(r.value_after) if r.value_after else 0.0,
                "delta": float(r.delta) if r.delta else 0.0,
                "notes": r.notes
            }
            for r in records
        ]
    }

@router.get("/iw/{machine_no}")
def get_live_machine_iw(
    machine_no: str,
    count: int = Query(default=200, le=240, description="Jumlah register IW (1..240)"),
    all_objects: bool = Query(default=True, description="Ambil seluruh objek kontroler (1025 IW, 1009 SET, 1010 ACT, 1035 BATCH, Objek 6 FUNCTION)"),
    db: Session = Depends(get_db)
):
    """
    Mengambil data live register IW (Info Words / Objek 1025) serta seluruh objek kontroler
    (SET 1009, ACT 1010, BATCH 1035, FUNCTION 6) langsung dari Controller SETEX via TCP Port 50000.
    """
    mach_clean = machine_no.upper()
    m = db.query(Machine).filter(Machine.machine_no == mach_clean).first()
    if not m or not m.ip_address:
        raise HTTPException(status_code=404, detail=f"Konfigurasi IP mesin '{mach_clean}' tidak ditemukan di database.")
    host = m.ip_address
    port = (m.tcp_port if m and m.tcp_port else 50000)

    if all_objects:
        complete_data = SetexTcpClient.read_all_objects_snapshot(host, port, machine_no=mach_clean, timeout=2.5)
        return {
            "status": "success" if complete_data.get("online") else "error",
            "machine_no": mach_clean,
            "controller_ip": host,
            "controller_port": port,
            **complete_data
        }

    iw_data = SetexTcpClient.read_iw_telemetry(host, port, count=count, machine_no=mach_clean, timeout=2.5)
    return {
        "status": "success" if iw_data.get("online") else "error",
        "machine_no": mach_clean,
        "controller_ip": host,
        "controller_port": port,
        **iw_data
    }


@router.get("/alarm-explain/{alarm_code}")
def get_alarm_explanation(
    alarm_code: int,
    machine_no: Optional[str] = Query(None, description="Opsional: nomor mesin (misal 1A) untuk memakai CONFTEXT khusus mesin"),
    lang: str = Query(default="en", description="Bahasa penjelasan: en atau de")
):
    """
    Mengembalikan penjelasan lengkap kode alarm berdasarkan CONFTEXT.CNF (conftext_aligned.json -> Cat_8_Grp_0).
    """
    from ..services.alarm_catalog_service import explain_alarm
    return explain_alarm(alarm_code=alarm_code, machine_no=machine_no, lang=lang)
