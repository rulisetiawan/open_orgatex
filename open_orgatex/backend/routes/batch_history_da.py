"""
Riwayat batch mesin celup dari data Dashboard DA (pt_smm_scada), hanya baca.

Sumbernya sama dengan riwayat batch di Dashboard DA:
- daftar batch  : jetflow_batch_summary (satu baris per run batch di satu mesin)
- langkah       : payload_json.program di batch_process_run (nama, fungsi, SV, target, jam mulai/selesai,
                  isi slot + parameter), durasi aktual dari jetflow_step_stat bila ada
- tren          : telemetry_cagg_1m (rata-rata per menit) suhu bejana, pompa, level, nomor langkah
- alarm         : alarm_event pada mesin & batch itu selama batch berjalan

Isi dibuat ringkas: tanpa profil "batch normal", OEE, atau beban kain seperti di Dashboard DA.
"""

import os
import re
from urllib.parse import quote
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, HTTPException, Query
from sqlalchemy import text

from ..services.da_history_lookup import _session, machine_to_asset

router = APIRouter(prefix="/api/da-history", tags=["Riwayat batch (data DA)"])

WIB = timezone(timedelta(hours=7))
ASSET_RE = re.compile(r"^JF-L([A-Z])-(\d+)$")
CLEANING = "(CUCI|CLEAN|WASH|BILAS)"
# Alamat web dashboard DA, untuk link "Buka di dashboard DA". Kosongkan env untuk menyembunyikan link.
DA_DASHBOARD_URL = os.getenv("DA_DASHBOARD_URL", "http://192.168.100.30:8788").strip().rstrip("/")
TREND_TAGS = {
    "pv": "MAIN_TANK.TEMPERATURE_PV",
    "pump": "MAIN_MOTOR.SPEED_PV",
    "level": "MAIN_TANK.LEVEL_PV",
    "step": "PROCESS.STEP_CODE",
}


def asset_to_machine(asset_id: str) -> str:
    m = ASSET_RE.match(str(asset_id or "").upper())
    return f"{int(m.group(2))}{m.group(1)}" if m else str(asset_id or "")


def _lane(asset_id: str) -> Optional[str]:
    m = ASSET_RE.match(str(asset_id or "").upper())
    return m.group(1) if m else None


def _wib(ts: Optional[datetime]) -> Optional[str]:
    """Waktu ke jam dinding pabrik (WIB) 'YYYY-MM-DD HH:MM:SS', format yang dipakai halaman."""
    if ts is None:
        return None
    if ts.tzinfo is None:
        ts = ts.replace(tzinfo=timezone.utc)
    return ts.astimezone(WIB).strftime("%Y-%m-%d %H:%M:%S")


def _payload_ts(s: Any) -> Optional[str]:
    """Jam langkah di payload sudah WIB tanpa zona ('2026-12-18T09:59:28')."""
    if not s or not isinstance(s, str):
        return None
    return s.replace("T", " ")[:19]


def _num(v) -> Optional[float]:
    try:
        f = float(v)
        return f if f == f else None
    except (TypeError, ValueError):
        return None


def _da_url(asset_id: Optional[str], batch_no: Optional[str]) -> Optional[str]:
    """Halaman batch yang sama di dashboard DA (rute /process/jetflow/:aset/batch/:batch)."""
    if not (DA_DASHBOARD_URL and asset_id and batch_no):
        return None
    return f"{DA_DASHBOARD_URL}/process/jetflow/{quote(asset_id, safe='')}/batch/{quote(str(batch_no), safe='')}"


def _run_row(r) -> Dict[str, Any]:
    started, ended = r["started_at"], r["ended_at"]
    end_for_dur = None if r["running"] else ended
    dur = int((end_for_dur - started).total_seconds()) if (started and end_for_dur) else (
        int((datetime.now(timezone.utc) - started).total_seconds()) if started and r["running"] else None)
    return {
        "run_id": str(r["process_run_id"]),
        "asset_id": r["asset_id"],
        "machine_no": asset_to_machine(r["asset_id"]),
        "lane": _lane(r["asset_id"]),
        "batch_no": r["batch_no"],
        "da_url": _da_url(r["asset_id"], r["batch_no"]),
        "program_name": (r["program_name"] or "").strip() or None,
        "customer": r["customer_name"],
        "fabric_type": r["fabric_type"],
        "color_name": r["color_name"],
        "order_no": r["order_no"],
        "fabric_kg": _num(r["batch_weight_kg"]) or _num(r["machine_kg"]),
        "started_at": _wib(started),
        "ended_at": None if r["running"] else _wib(ended),
        "running": bool(r["running"]),
        "duration_seconds": dur,
        "target_minutes": _num(r["program_min"]) or None,
        "alarm_count": int(r["alarm_count"] or 0) if "alarm_count" in r.keys() else None,
    }


_COLS = """s.process_run_id, s.asset_id, s.batch_no, s.started_at, s.ended_at, s.running, s.program_code,
           s.program_name, s.program_min, s.customer_name, s.fabric_type, s.color_name, s.order_no,
           s.batch_weight_kg, s.machine_kg"""


@router.get("/batches")
def list_batches(
    days: int = Query(30, ge=0, le=3650, description="Batch yang mulai dalam N hari terakhir; 0 = semua"),
    machine_no: Optional[str] = Query(None),
    search: Optional[str] = Query(None),
    include_cleaning: bool = Query(False, description="Sertakan cuci mesin"),
    status: str = Query("finished", pattern="^(finished|running|all)$", description="finished = sudah selesai saja"),
    limit: int = Query(100, ge=1, le=500),
    offset: int = Query(0, ge=0),
):
    asset = machine_to_asset(machine_no) if machine_no and machine_no.upper() not in ("ALL", "SEMUA") else None
    if machine_no and machine_no.upper() not in ("ALL", "SEMUA") and not asset:
        return {"batches": [], "has_more": False}
    needle = (search or "").strip()
    s = None
    try:
        s = _session()
        s.execute(text("SET LOCAL statement_timeout = 8000"))
        rows = s.execute(text(f"""
            SELECT {_COLS},
                   (SELECT count(*) FROM alarm_event a
                     WHERE a.asset_id = s.asset_id AND a.batch_no = s.batch_no
                       AND a.occurred_at >= s.started_at AND a.occurred_at <= COALESCE(s.ended_at, now())) AS alarm_count
              FROM jetflow_batch_summary s
             WHERE s.asset_id LIKE 'JF-%'
               AND (CAST(:days AS int) = 0 OR s.started_at >= now() - make_interval(days => CAST(:days AS int)))
               AND (CAST(:asset AS text) IS NULL OR s.asset_id = CAST(:asset AS text))
               AND (CAST(:st AS text) = 'all' OR s.running = (CAST(:st AS text) = 'running'))
               AND (CAST(:clean AS boolean) OR NOT (COALESCE(s.batch_no, '') ~* :cl OR COALESCE(s.program_code, '') ~* :cl
                                                    OR COALESCE(s.program_name, '') ~* :cl))
               AND (CAST(:q AS text) IS NULL OR s.batch_no ILIKE :q OR s.program_name ILIKE :q OR s.customer_name ILIKE :q
                    OR s.fabric_type ILIKE :q OR s.color_name ILIKE :q OR s.order_no ILIKE :q)
             ORDER BY s.started_at DESC
             OFFSET :off LIMIT :lim
        """), {
            "days": days, "asset": asset, "st": status, "clean": include_cleaning, "cl": CLEANING,
            "q": f"%{needle}%" if needle else None, "off": offset, "lim": limit + 1,
        }).mappings().all()
    except Exception as e:
        raise HTTPException(status_code=503, detail=f"Data riwayat DA tidak bisa dibaca: {e.__class__.__name__}")
    finally:
        if s is not None:
            s.rollback()
            s.close()
    return {"batches": [_run_row(r) for r in rows[:limit]], "has_more": len(rows) > limit, "source": "pt_smm_scada"}


@router.get("/running/{machine_no}")
def running_batch(machine_no: str, batch_no: Optional[str] = Query(None)):
    """Batch yang sedang jalan di satu mesin menurut DA (termasuk cuci mesin)."""
    asset = machine_to_asset(machine_no)
    if not asset:
        raise HTTPException(status_code=404, detail=f"Mesin {machine_no} tidak terpetakan ke aset DA.")
    s = None
    try:
        s = _session()
        r = s.execute(text(f"""
            SELECT {_COLS} FROM jetflow_batch_summary s
             WHERE s.asset_id = :a AND s.running AND s.started_at >= now() - interval '4 days'
             ORDER BY (s.batch_no = CAST(:b AS text)) DESC NULLS LAST, s.started_at DESC
             LIMIT 1
        """), {"a": asset, "b": (batch_no or "").strip() or None}).mappings().first()
    except Exception as e:
        raise HTTPException(status_code=503, detail=f"Data DA tidak bisa dibaca: {e.__class__.__name__}")
    finally:
        if s is not None:
            s.rollback()
            s.close()
    if not r:
        raise HTTPException(status_code=404, detail=f"DA tidak mencatat batch yang sedang jalan di mesin {machine_no}.")
    return _run_row(r)


@router.get("/batches/{run_id}")
def batch_detail(run_id: str):
    if not re.fullmatch(r"[0-9a-fA-F-]{36}", run_id or ""):
        raise HTTPException(status_code=400, detail="ID batch tidak valid.")
    s = None
    try:
        s = _session()
        s.execute(text("SET LOCAL statement_timeout = 8000"))
        r = s.execute(text(f"SELECT {_COLS} FROM jetflow_batch_summary s WHERE s.process_run_id = CAST(:id AS uuid)"),
                      {"id": run_id}).mappings().first()
        if not r:
            raise HTTPException(status_code=404, detail="Batch tidak ditemukan di data DA.")
        batch = _run_row(r)
        asset = r["asset_id"]
        started = r["started_at"]
        ended = None if r["running"] else r["ended_at"]
        until = ended or datetime.now(timezone.utc)

        payload = s.execute(text("SELECT payload_json FROM batch_process_run WHERE process_run_id = CAST(:id AS uuid)"),
                            {"id": run_id}).scalar() or {}
        stats = {
            int(x["step_no"]): x
            for x in s.execute(text(
                "SELECT step_no, step_name, func_id, sv, program_min, actual_min FROM jetflow_step_stat "
                "WHERE process_run_id = CAST(:id AS uuid)"), {"id": run_id}).mappings().all()
            if x["step_no"] is not None
        }

        # Langkah: dari program di payload (lengkap dengan isi slot); durasi aktual dari jetflow_step_stat
        steps: List[Dict[str, Any]] = []
        prog = payload.get("program") if isinstance(payload, dict) else None
        if isinstance(prog, list) and prog:
            for p in prog:
                no = p.get("no")
                if not isinstance(no, int):
                    continue
                st = stats.get(no) or {}
                actual = _num(st.get("actual_min"))
                if actual is None:
                    actual = _num(p.get("actual_min"))
                slots = []
                for sl in p.get("slots") or []:
                    slots.append({
                        "slot": sl.get("slot"),
                        "resource": sl.get("resource"),
                        "function": sl.get("func"),
                        "func_id": sl.get("func_id"),
                        "main": bool(sl.get("main")),
                        "params": [
                            {"name": pr.get("name"), "value": pr.get("value")}
                            for pr in (sl.get("params") or []) if pr.get("name")
                        ],
                    })
                steps.append({
                    "no": no,
                    "name": p.get("step") or st.get("step_name"),
                    "func_id": p.get("func_id") or st.get("func_id"),
                    "sv": _num(p.get("sv")) if p.get("sv") is not None else _num(st.get("sv")),
                    "target_minutes": _num(p.get("min")),
                    "actual_minutes": actual,
                    "started_at": _payload_ts(p.get("started_at")),
                    "ended_at": _payload_ts(p.get("ended_at")),
                    "comment": p.get("comment"),
                    "slots": slots,
                })
        else:
            for no, st in sorted(stats.items()):
                steps.append({
                    "no": no, "name": st["step_name"], "func_id": st["func_id"], "sv": _num(st["sv"]),
                    "target_minutes": _num(st["program_min"]), "actual_minutes": _num(st["actual_min"]),
                    "started_at": None, "ended_at": None, "comment": None, "slots": [],
                })

        # Tren per menit dari agregat telemetri DA
        tags = {f"SMM.{asset}.{t}": key for key, t in TREND_TAGS.items()}
        trend_rows = s.execute(text("""
            SELECT bucket_start, tag_code, avg_value, last_value
              FROM telemetry_cagg_1m
             WHERE asset_id = :a AND tag_code = ANY(:tags) AND bucket_start >= :f AND bucket_start <= :t
             ORDER BY bucket_start
        """), {"a": asset, "tags": list(tags), "f": started - timedelta(minutes=1), "t": until}).mappings().all()
        series: Dict[str, Dict[str, Any]] = {}
        for tr in trend_rows:
            key = tags.get(tr["tag_code"])
            ts = _wib(tr["bucket_start"])
            row = series.setdefault(ts, {})
            row[key] = _num(tr["last_value"] if key == "step" else tr["avg_value"])
        trend = [{"timestamp": ts, **vals} for ts, vals in series.items()]

        alarms = [
            {
                "id": str(a["alarm_event_id"]),
                "timestamp": _wib(a["occurred_at"]),
                "cleared_at": _wib(a["cleared_at"]),
                "alarm_code": a["alarm_code"],
                # Teks dari DA kadang berisi karakter rusak di tempat tanda pisah
                "alarm_title": (a["title"] or "").replace("\ufffd", "–") or None,
                "alarm_detail": (a["detail"] or "").replace("\ufffd", "–") or None,
                "severity": a["severity"],
            }
            for a in s.execute(text("""
                SELECT alarm_event_id, occurred_at, cleared_at, alarm_code, title, detail, severity
                  FROM alarm_event
                 WHERE asset_id = :a AND batch_no = :b AND occurred_at >= :f AND occurred_at <= :t
                 ORDER BY occurred_at
                 LIMIT 500
            """), {"a": asset, "b": r["batch_no"], "f": started, "t": until}).mappings().all()
        ]
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=503, detail=f"Data riwayat DA tidak bisa dibaca: {e.__class__.__name__}")
    finally:
        if s is not None:
            s.rollback()
            s.close()

    # Langkah sebuah alarm: langkah yang sedang berjalan pada jam alarm itu
    def step_at(ts: Optional[str]) -> Optional[int]:
        if not ts:
            return None
        hit = None
        for st in steps:
            if st["started_at"] and st["started_at"] <= ts:
                hit = st["no"]
        return hit

    for a in alarms:
        a["step_no"] = step_at(a["timestamp"])

    return {
        **batch,
        "program_file": payload.get("program_file") if isinstance(payload, dict) else None,
        "program_no": payload.get("program_no") if isinstance(payload, dict) else None,
        "intervention_count": payload.get("intervention_count") if isinstance(payload, dict) else None,
        "steps": steps,
        "trend": trend,
        "alarms": alarms,
        "source": "pt_smm_scada",
    }
