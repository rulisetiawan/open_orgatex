"""
Cadangan data riwayat batch dari database DA (pt_smm_scada), hanya baca.

Banyak batch di datalog Orgatex tidak punya batch_headers dan programnya tidak ada di
program_components, sehingga nama langkah tidak diketahui. DA menghitung ringkasan per
langkah (jetflow_step_stat: nama fungsi, func_id, setpoint, target menit) dan per batch
(jetflow_batch_summary: customer, kain, warna, order). Modul ini membaca keduanya.

Semua query dijalankan dalam transaksi READ ONLY dengan batas waktu pendek; kegagalan apa
pun (tabel tidak ada di DB lokal, server tidak terjangkau) menghasilkan data kosong.
"""

import logging
import os
import re
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Iterable, List, Optional, Tuple

from sqlalchemy import text

logger = logging.getLogger(__name__)

_MACHINE_PATTERN = re.compile(r"^(\d{1,2})([A-Z])$")
_WIB = timezone(timedelta(hours=7))


def machine_to_asset(machine_no: str) -> Optional[str]:
    """'3F' -> 'JF-LF-03'. Mengikuti file override jembatan DA bila ada."""
    key = str(machine_no or "").strip().upper()
    try:
        from .da_bridge_service import DEFAULT_MAP_PATH, load_asset_overrides
        overrides = load_asset_overrides(os.getenv("DA_BRIDGE_ASSET_MAP_FILE", DEFAULT_MAP_PATH))
        if key in overrides:
            return overrides[key]
    except Exception:
        pass
    m = _MACHINE_PATTERN.match(key)
    return f"JF-L{m.group(2)}-{int(m.group(1)):02d}" if m else None


def _session():
    from .. import database
    if database.ScadaSessionLocal is None:
        database.init_scada_db()
    s = database.ScadaSessionLocal()
    s.execute(text("SET TRANSACTION READ ONLY"))
    s.execute(text("SET LOCAL statement_timeout = 3000"))
    return s


def _utc(ts: Optional[datetime]) -> Optional[datetime]:
    if ts is None:
        return None
    if ts.tzinfo is None:
        ts = ts.replace(tzinfo=_WIB)
    return ts.astimezone(timezone.utc)


def _num(v) -> Optional[float]:
    return float(v) if v is not None else None


def _summary_dict(r) -> Dict[str, Any]:
    return {
        "process_run_id": r["process_run_id"],
        "started_at": r["started_at"],
        "program_code": r["program_code"],
        "program_name": r["program_name"],
        "program_min": _num(r["program_min"]),
        "customer": r["customer_name"],
        "article": r["fabric_type"],
        "color_name": r["color_name"],
        "order_no": r["order_no"],
        "fabric_weight_kg": _num(r["batch_weight_kg"]),
    }


_SUMMARY_COLS = (
    "process_run_id, asset_id, batch_no, started_at, program_code, program_name, program_min, "
    "customer_name, fabric_type, color_name, order_no, batch_weight_kg"
)


def find_batch_run(machine_no: str, batch_no: str, started: Optional[datetime]) -> Optional[Dict[str, Any]]:
    """Ringkasan batch + langkah dari DA untuk satu mesin/batch, atau None."""
    asset = machine_to_asset(machine_no)
    if not asset or not batch_no:
        return None
    s = None
    try:
        s = _session()
        runs = s.execute(
            text(f"SELECT {_SUMMARY_COLS} FROM jetflow_batch_summary WHERE asset_id = :a AND batch_no = :b"),
            {"a": asset, "b": batch_no},
        ).mappings().all()
        run = None
        if runs:
            # Nomor batch bisa dipakai ulang; pilih run yang mulainya paling dekat dengan rekaman Orgatex
            ref = _utc(started)
            run = min(
                runs,
                key=lambda r: abs((_utc(r["started_at"]) - ref).total_seconds()) if ref and r["started_at"] else 0,
            )
        params = {"a": asset, "b": batch_no}
        where = "asset_id = :a AND batch_no = :b"
        if run is not None:
            where = "process_run_id = :p"
            params = {"p": run["process_run_id"]}
        steps = s.execute(
            text(f"SELECT step_no, step_name, func_id, sv, program_min, actual_min, program_name "
                 f"FROM jetflow_step_stat WHERE {where} ORDER BY step_no"),
            params,
        ).mappings().all()
        if not run and not steps:
            return None
        return {
            "asset_id": asset,
            "summary": _summary_dict(run) if run else None,
            "steps": {
                int(st["step_no"]): {
                    "name": st["step_name"],
                    "func_id": int(st["func_id"]) if st["func_id"] is not None else None,
                    "sv": _num(st["sv"]),
                    "program_min": _num(st["program_min"]),
                    "actual_min": _num(st["actual_min"]),
                }
                for st in steps if st["step_no"] is not None
            },
            "program_name": next((st["program_name"] for st in steps if st["program_name"]), None),
        }
    except Exception as e:
        logger.info(f"Data langkah DA untuk {machine_no}/{batch_no} tidak tersedia: {e}")
        return None
    finally:
        if s is not None:
            s.rollback()
            s.close()


def find_batch_summaries(pairs: Iterable[Tuple[str, str]]) -> Dict[Tuple[str, str], Dict[str, Any]]:
    """Ringkasan DA untuk banyak (mesin, batch) sekaligus, satu query. Kunci = (mesin, batch)."""
    by_asset = {}
    for mach, ref in pairs:
        asset = machine_to_asset(mach)
        if asset and ref:
            by_asset[(asset, ref)] = (mach, ref)
    if not by_asset:
        return {}
    s = None
    try:
        s = _session()
        rows = s.execute(
            text(f"SELECT {_SUMMARY_COLS} FROM jetflow_batch_summary "
                 f"WHERE batch_no = ANY(:bs) AND asset_id = ANY(:as_) ORDER BY started_at DESC"),
            {"bs": list({b for _, b in by_asset}), "as_": list({a for a, _ in by_asset})},
        ).mappings().all()
        out: Dict[Tuple[str, str], Dict[str, Any]] = {}
        for r in rows:
            key = by_asset.get((r["asset_id"], r["batch_no"]))
            if key and key not in out:
                out[key] = _summary_dict(r)
        return out
    except Exception as e:
        logger.info(f"Ringkasan batch DA tidak tersedia: {e}")
        return {}
    finally:
        if s is not None:
            s.rollback()
            s.close()
