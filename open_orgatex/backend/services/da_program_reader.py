"""
Pembaca program asli (PRG) dari controller untuk jembatan Dashboard DA.

Program yang benar-benar berjalan hanya ada di controller (folder BATCH/<nomor batch>).
Katalog program di database Orgatex tidak selalu cocok dengan mesin, dan file PRG di
data/OT/BATCH kadang hanya program pengganti. Karena itu modul ini:

- hanya membaca lewat FTP (login anonim, CWD, NLST, RETR); tidak pernah menulis ke controller,
- tidak memakai file lokal sebagai cadangan,
- membaca sekali per (mesin, batch) di thread latar belakang, menyimpan hasil di cache disk,
- mencoba lagi setelah RETRY_SEC bila gagal.
"""

import ftplib
import io
import json
import logging
import os
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Dict, List, Optional

from .reader import SetexFolderReader

logger = logging.getLogger("orgatex.da_program_reader")

CACHE_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "data", "da_program_cache"))
RETRY_SEC = 600
CACHE_FORMAT = 2  # 2: step berisi slot paralel lengkap (fungsi, resource, parameter)
FTP_TIMEOUT = 6.0
BATCH_DIRS = ("/Storage/sc777ce/BATCH/{batch}", "/Flashdisk/SC797CE/BATCH/{batch}")
TEMP_NAME = re.compile(r"temp|suhu", re.I)


def _temperature(params: List[Dict[str, Any]]) -> Optional[float]:
    """Suhu target step. Satuan di katalog Orgatex tertukar (Gradient '°C', Temperature '°C/min'),
    jadi dipilih dari nama parameter, bukan satuannya."""
    for p in params or []:
        name = str(p.get("name") or "")
        if TEMP_NAME.search(name) and not re.search(r"gradien", name, re.I) and p.get("unit") != "%":
            try:
                value = float(p.get("value"))
            except (TypeError, ValueError):
                continue
            if 0 < value <= 150:
                return round(value, 1)
    return None


def _active_params(params: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Parameter yang ditampilkan, aturan sama dengan tabel slot di Orgatex (Logs.jsx):
    nilai '0', '0.0', dan 'Off' disembunyikan."""
    return [
        {"name": p.get("name"), "value": p.get("formatted")}
        for p in (params or [])
        if p.get("formatted") and p.get("formatted") not in ("0", "0.0", "Off")
    ]


def compact_program(steps: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Bentuk ringkas untuk DA: satu baris per step utama, dengan slot paralelnya."""
    program = []
    for s in steps:
        if s.get("is_sub"):
            continue
        lines = s.get("sub_steps") or [{
            "line": 1, "func_id": s.get("func_id"), "func_name": s.get("name"),
            "resource_name": None, "params": s.get("params"), "is_sub": False,
        }]
        slots = [{
            "slot": line.get("line"),
            "func_id": line.get("func_id"),
            "func": line.get("func_name") or (line.get("name") or "").lstrip("- ").strip(),
            "resource": line.get("resource_name"),
            "main": not line.get("is_sub") and line.get("line") == 1,
            "params": _active_params(line.get("params")),
        } for line in lines]
        program.append({
            "no": s.get("no"),
            "step": s.get("name") or f"Fungsi {s.get('func_id')}",
            "func_id": s.get("func_id"),
            "comment": (s.get("comment") or "").strip() or None,
            "sv": _temperature(s.get("params")),
            "min": s.get("set_time") or 0,
            "hold_min": s.get("hold_time") or 0,
            "protect_min": s.get("protect_time") or 0,
            "slots": slots,
        })
    return program


class ControllerProgramReader:
    def __init__(self, cache_dir: str = CACHE_DIR, max_workers: int = 4):
        self.cache_dir = cache_dir
        os.makedirs(cache_dir, exist_ok=True)
        self._pool = ThreadPoolExecutor(max_workers=max_workers, thread_name_prefix="prg-reader")
        self._lock = threading.Lock()
        self._pending: set = set()
        self._failed_at: Dict[str, float] = {}
        self._memory: Dict[str, Dict[str, Any]] = {}

    def _path(self, key: str) -> str:
        # Versi format di nama file: format baru membaca ulang program dari controller.
        return os.path.join(self.cache_dir, re.sub(r"[^A-Za-z0-9_.-]", "_", key) + f".v{CACHE_FORMAT}.json")

    def get(self, machine_no: str, ip: Optional[str], ftp_port: Optional[int], batch_ref: str, schedule: bool = True) -> Optional[Dict[str, Any]]:
        """Program dari cache; bila belum ada dan schedule=True, jadwalkan pembacaan di latar belakang."""
        key = f"{machine_no}_{batch_ref}"
        with self._lock:
            if key in self._memory:
                return self._memory[key]
        path = self._path(key)
        if os.path.exists(path):
            try:
                with open(path, encoding="utf-8") as f:
                    data = json.load(f)
                with self._lock:
                    self._memory[key] = data
                return data
            except Exception:
                pass
        if not ip or not schedule:
            return None
        with self._lock:
            if key in self._pending or time.time() - self._failed_at.get(key, 0) < RETRY_SEC:
                return None
            self._pending.add(key)
        self._pool.submit(self._fetch, key, machine_no, ip, ftp_port or 21, batch_ref)
        return None

    def _fetch(self, key: str, machine_no: str, ip: str, port: int, batch_ref: str):
        try:
            raw, filename = self._download(ip, port, batch_ref)
            steps = SetexFolderReader.parse_prg_steps(raw, SetexFolderReader.get_function_catalog()) if raw else []
            program = compact_program(steps)
            if not program:
                raise ValueError("PRG tidak ditemukan atau kosong di folder batch controller")
            match = re.match(r"M_(\d+)\.PRG$", filename or "", re.I)
            data = {
                "machine_no": machine_no,
                "batch_ref": batch_ref,
                "program_no": int(match.group(1)) if match else None,
                "program_file": filename,
                "source": "CONTROLLER_FTP",
                "read_at": time.strftime("%Y-%m-%dT%H:%M:%S"),
                "steps": program,
            }
            tmp = self._path(key) + ".tmp"
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(data, f, ensure_ascii=False)
            os.replace(tmp, self._path(key))
            with self._lock:
                self._memory[key] = data
            logger.info(f"Program {filename} ({len(program)} step) terbaca dari {machine_no} {ip} batch {batch_ref}")
        except Exception as e:
            with self._lock:
                self._failed_at[key] = time.time()
            logger.info(f"Program batch {batch_ref} di {machine_no} ({ip}) belum terbaca: {e.__class__.__name__}: {e}")
        finally:
            with self._lock:
                self._pending.discard(key)

    @staticmethod
    def _download(ip: str, port: int, batch_ref: str):
        ftp = ftplib.FTP(timeout=FTP_TIMEOUT)
        try:
            ftp.connect(ip, port)
            ftp.login("", "")
            ftp.set_pasv(True)
            for pattern in BATCH_DIRS:
                try:
                    ftp.cwd(pattern.format(batch=batch_ref))
                    files = ftp.nlst()
                except ftplib.all_errors:
                    continue
                prgs = sorted(f for f in files if re.match(r"M_\d+\.PRG$", f, re.I))
                if prgs:
                    bio = io.BytesIO()
                    ftp.retrbinary(f"RETR {prgs[0]}", bio.write)
                    return bio.getvalue(), prgs[0]
            return None, None
        finally:
            try:
                ftp.quit()
            except Exception:
                try:
                    ftp.close()
                except Exception:
                    pass


PROGRAM_READER = ControllerProgramReader()
