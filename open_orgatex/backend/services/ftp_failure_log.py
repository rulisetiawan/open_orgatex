"""
Riwayat kegagalan baca FTP per mesin.

Tabel `machine_ftp_status` (diisi da-batch-worker milik DA) hanya menyimpan status TERAKHIR
per mesin, jadi kapan sebuah mesin gagal lalu pulih tidak tercatat di mana pun. Modul ini
membaca tabel itu secara berkala (hanya baca) dan mencatat setiap perubahan gagal <-> pulih
ke file JSON Lines lokal. Tidak ada yang ditulis ke database, jadi aman saat aplikasi
terhubung ke database produksi.

Baris file:
  {"type": "start", "machine_no": "1B", "at": ISO, "status": "FAILED", "category": "...",
   "detail": "...", "last_success_at": ISO|null, "first_seen": bool}
  {"type": "change", "machine_no": "1B", "at": ISO, "status": ..., "category": ..., "detail": ...}
  {"type": "end", "machine_no": "1B", "at": ISO, "status": "OK"}
"""

import json
import logging
import os
import threading
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

from sqlalchemy import text

logger = logging.getLogger(__name__)

LOG_DIR = os.getenv(
    "FTP_FAILURE_LOG_DIR",
    os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "data", "logs")),
)
LOG_PATH = os.path.join(LOG_DIR, "ftp_failures.jsonl")
KEEP_DAYS = 90
FAILING = ("FAILED", "PARTIAL")

_lock = threading.Lock()
# machine_no -> {"status", "category"} untuk mesin yang sedang dalam episode gagal
_open: Optional[Dict[str, Dict[str, Any]]] = None
_seen: set = set()


def _iso(ts: Optional[datetime]) -> Optional[str]:
    if ts is None:
        return None
    if ts.tzinfo is None:
        ts = ts.replace(tzinfo=timezone.utc)
    return ts.astimezone(timezone.utc).isoformat()


def _parse(s: Optional[str]) -> Optional[datetime]:
    if not s:
        return None
    try:
        return datetime.fromisoformat(s)
    except ValueError:
        return None


def _read_events() -> List[Dict[str, Any]]:
    try:
        with open(LOG_PATH, "r", encoding="utf-8") as f:
            out = []
            for line in f:
                line = line.strip()
                if line:
                    try:
                        out.append(json.loads(line))
                    except ValueError:
                        continue
            return out
    except FileNotFoundError:
        return []


def _append(events: List[Dict[str, Any]]) -> None:
    if not events:
        return
    os.makedirs(LOG_DIR, exist_ok=True)
    with open(LOG_PATH, "a", encoding="utf-8") as f:
        for ev in events:
            f.write(json.dumps(ev, ensure_ascii=False) + "\n")


def _load_state() -> None:
    """Bangun ulang episode yang masih terbuka dari file, dan buang catatan lebih tua dari KEEP_DAYS."""
    global _open
    events = _read_events()
    cutoff = datetime.now(timezone.utc) - timedelta(days=KEEP_DAYS)
    state: Dict[str, Dict[str, Any]] = {}
    for ev in events:
        m = ev.get("machine_no")
        if ev.get("type") in ("start", "change"):
            state[m] = {"status": ev.get("status"), "category": ev.get("category")}
        elif ev.get("type") == "end":
            state.pop(m, None)
    _open = state
    _seen.update(state.keys())

    # Rapikan file: buang episode yang sudah selesai sebelum batas simpan
    old_end = {}
    for ev in events:
        if ev.get("type") == "end":
            t = _parse(ev.get("at"))
            if t and t < cutoff:
                old_end[ev.get("machine_no")] = t
    if old_end:
        kept = []
        for ev in events:
            t = _parse(ev.get("at"))
            end_t = old_end.get(ev.get("machine_no"))
            if end_t and t and t <= end_t:
                continue
            kept.append(ev)
        tmp = LOG_PATH + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            for ev in kept:
                f.write(json.dumps(ev, ensure_ascii=False) + "\n")
        os.replace(tmp, LOG_PATH)


def _read_status_rows() -> List[Dict[str, Any]]:
    from .. import database
    if database.SessionLocal is None:
        return []
    db = database.SessionLocal()
    try:
        db.execute(text("SET TRANSACTION READ ONLY"))
        rows = db.execute(text(
            "SELECT machine_no, ftp_status, failure_category, error_detail, consecutive_failures, "
            "last_checked_at, last_success_at FROM public.machine_ftp_status"
        )).mappings().all()
        return [dict(r) for r in rows]
    finally:
        db.rollback()
        db.close()


def record_once() -> int:
    """Satu putaran: bandingkan status sekarang dengan episode terbuka. Mengembalikan jumlah catatan baru."""
    global _open
    with _lock:
        if _open is None:
            _load_state()
        rows = _read_status_rows()
        now = datetime.now(timezone.utc).isoformat()
        new: List[Dict[str, Any]] = []
        for r in rows:
            m = str(r["machine_no"] or "").strip().upper()
            if not m:
                continue
            status = str(r["ftp_status"] or "").upper()
            cat = r["failure_category"] or "UNKNOWN"
            failing = status in FAILING
            cur = _open.get(m)
            if failing and cur is None:
                new.append({
                    "type": "start", "machine_no": m, "at": now, "status": status, "category": cat,
                    "detail": (r["error_detail"] or "")[:300],
                    "last_success_at": _iso(r["last_success_at"]),
                    # Sudah gagal saat pencatat pertama kali melihat mesin ini: awal sebenarnya tidak diketahui
                    "first_seen": m not in _seen,
                })
                _open[m] = {"status": status, "category": cat}
            elif failing and (cur["category"] != cat or cur["status"] != status):
                new.append({"type": "change", "machine_no": m, "at": now, "status": status, "category": cat,
                            "detail": (r["error_detail"] or "")[:300]})
                _open[m] = {"status": status, "category": cat}
            elif not failing and cur is not None:
                new.append({"type": "end", "machine_no": m, "at": now, "status": status or "OK"})
                _open.pop(m, None)
            _seen.add(m)
        _append(new)
        return len(new)


def recording_since() -> Optional[str]:
    try:
        with open(LOG_PATH, "r", encoding="utf-8") as f:
            first = f.readline().strip()
        return json.loads(first).get("at") if first else None
    except (FileNotFoundError, ValueError):
        return None


def episodes(days: int = 7, machine_no: Optional[str] = None) -> List[Dict[str, Any]]:
    """Episode gagal (mulai, selesai/masih gagal, penyebab) yang menyentuh rentang N hari terakhir."""
    cutoff = datetime.now(timezone.utc) - timedelta(days=days) if days > 0 else None
    want = (machine_no or "").strip().upper() or None
    open_eps: Dict[str, Dict[str, Any]] = {}
    done: List[Dict[str, Any]] = []
    for ev in _read_events():
        m = ev.get("machine_no")
        if want and m != want:
            continue
        typ = ev.get("type")
        if typ == "start":
            open_eps[m] = {
                "machine_no": m, "started_at": ev.get("at"), "ended_at": None,
                "start_known": not ev.get("first_seen"),
                "last_success_before": ev.get("last_success_at"),
                "status": ev.get("status"), "categories": [ev.get("category")], "detail": ev.get("detail"),
            }
        elif typ == "change" and m in open_eps:
            ep = open_eps[m]
            ep["status"] = ev.get("status")
            if ev.get("category") not in ep["categories"]:
                ep["categories"].append(ev.get("category"))
            ep["detail"] = ev.get("detail") or ep["detail"]
        elif typ == "end" and m in open_eps:
            ep = open_eps.pop(m)
            ep["ended_at"] = ev.get("at")
            done.append(ep)
    all_eps = done + list(open_eps.values())
    if cutoff:
        all_eps = [e for e in all_eps if e["ended_at"] is None or (_parse(e["ended_at"]) or cutoff) >= cutoff]
    now = datetime.now(timezone.utc)
    for e in all_eps:
        s = _parse(e["started_at"])
        en = _parse(e["ended_at"]) or now
        e["duration_seconds"] = int((en - s).total_seconds()) if s else None
        e["ongoing"] = e["ended_at"] is None
    all_eps.sort(key=lambda e: e["started_at"] or "", reverse=True)
    return all_eps


def current_failures(db) -> List[Dict[str, Any]]:
    """Mesin yang sedang gagal menurut status terakhir da-batch-worker (langsung dari tabel, hanya baca)."""
    try:
        rows = db.execute(text(
            "SELECT machine_no, ip_address, ftp_status, failure_category, error_detail, consecutive_failures, "
            "last_checked_at, last_success_at FROM public.machine_ftp_status "
            "WHERE ftp_status IN ('FAILED','PARTIAL') ORDER BY machine_no"
        )).mappings().all()
    except Exception as e:
        logger.info(f"machine_ftp_status tidak bisa dibaca: {e}")
        try:
            db.rollback()
        except Exception:
            pass
        return []
    return [
        {
            "machine_no": r["machine_no"],
            "ip_address": r["ip_address"],
            "status": r["ftp_status"],
            "category": r["failure_category"],
            "detail": r["error_detail"],
            "consecutive_failures": int(r["consecutive_failures"] or 0),
            "last_checked_at": _iso(r["last_checked_at"]),
            "last_success_at": _iso(r["last_success_at"]),
        }
        for r in rows
    ]
