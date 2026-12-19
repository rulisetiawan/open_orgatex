"""
OpenOrgaTEX Read-Only Shared Folder & FTP Reader
Directly decodes SETEX 777 binary files on-the-fly:
- Local & UNC Folders: STATUS.ACT, ALARM.ACT, ALARMS.LOG, *.LOG
- FTP Protocol (Port 21): Downloads to memory and decodes on-the-fly
- Full parity with SETEX Secom 777CE binary structures
"""

import os
import re
import io
import math
import json
import ftplib
import struct
import logging
import threading
import time
from datetime import datetime, timedelta
from typing import Dict, List, Any, Optional, Tuple

logger = logging.getLogger("orgatex.reader")

# Concurrency locks and high-speed cache for SETEX Windows CE embedded FTP server
_FTP_HOST_LOCKS = {}
_FTP_LOCKS_MUTEX = threading.Lock()
_FTP_BUNDLE_CACHE = {}
_FTP_HOST_COOLDOWN = {}
_PRG_CACHE = {}  # ip -> {"key": "<batch>_<prog>", "bytes": b"..."}

def _get_host_lock(ip: str) -> threading.Lock:
    with _FTP_LOCKS_MUTEX:
        if ip not in _FTP_HOST_LOCKS:
            _FTP_HOST_LOCKS[ip] = threading.Lock()
        return _FTP_HOST_LOCKS[ip]

# Only code 0 ("no active alarm") is defined statically; real alarm texts come from
# each machine's CONFTEXT (Cat_8_Grp_0 in conftext_aligned.json).
ALARM_DEFINITIONS = {
    0: "Alarm Normal / Cleared",
}

class SetexFolderReader:
    """
    Pure read-only parser for SETEX 777 controller directory structure.
    Strictly performs read operations only (never modifies or creates files).
    """

    @staticmethod
    def read_file_from_ftp(ip: str, port: int, remote_path: str, username: str = "", password: str = "", timeout: float = 4.0) -> Optional[bytes]:
        """Attempts to read a binary file over FTP in read-only mode from Windows CE / SETEX controller."""
        if not ip or not remote_path:
            return None

        clean_path = remote_path.replace("\\", "/").strip()
        path_variants = [clean_path]
        if clean_path.startswith("/"):
            path_variants.append(clean_path.lstrip("/"))
        else:
            path_variants.append("/" + clean_path)

        ftp = None
        try:
            ftp = ftplib.FTP(timeout=timeout)
            ftp.connect(ip, port or 21)
            if username:
                ftp.login(username, password)
            else:
                ftp.login("", "")
            ftp.set_pasv(True)

            # 1. Direct RETR attempts
            for pv in path_variants:
                try:
                    bio = io.BytesIO()
                    ftp.retrbinary(f"RETR {pv}", bio.write)
                    data = bio.getvalue()
                    if data and len(data) > 0:
                        return data
                except Exception:
                    pass

            # 2. CWD into directory then RETR filename (Windows CE robust approach)
            parts = [p for p in clean_path.strip("/\\").replace("\\", "/").split("/") if p]
            if len(parts) > 1:
                dir_path_slash = "/" + "/".join(parts[:-1])
                fname = parts[-1]
                try:
                    ftp.cwd(dir_path_slash)
                    bio = io.BytesIO()
                    ftp.retrbinary(f"RETR {fname}", bio.write)
                    data = bio.getvalue()
                    if data and len(data) > 0:
                        return data
                except Exception:
                    pass
        except Exception:
            pass
        finally:
            if ftp:
                try:
                    ftp.quit()
                except Exception:
                    pass
                try:
                    ftp.close()
                except Exception:
                    pass
        return None

    @staticmethod
    def fetch_live_controller_bundle(
        ip: str,
        ftp_port: int = 21,
        is_797: bool = True,
        batch_no_hint: Optional[str] = None,
        timeout: float = 4.0,
        db_program_loader=None,
    ) -> Dict[str, Any]:
        """
        Connects to SETEX 797CE / 777 controller via FTP in a SINGLE connection session,
        robustly retrieves STATUS.ACT, ALARM.ACT, ALARMS.LOG, batch cyclic log, and PRG recipe bytes.
        If db_program_loader is provided and returns a program already stored in PostgreSQL,
        skips downloading .PRG over FTP completely.
        Includes per-IP lock and short-lived caching to prevent Windows CE socket congestion.
        """
        result = {
            "status_bytes": None,
            "alarm_bytes": None,
            "alarms_log_bytes": None,
            "events_log_bytes": None,
            "batch_log_bytes": None,
            "prg_bytes": None,
            "db_program": None,
            "prg_from_db": False,
            "source_url": "",
            "is_ftp_success": False,
            "error": None
        }
        if not ip:
            return result

        cache_key = f"{ip}_{ftp_port or 21}"
        now = time.time()
        if ip in _FTP_HOST_COOLDOWN:
            cool_until = _FTP_HOST_COOLDOWN[ip]
            if now < cool_until:
                remain = int(cool_until - now)
                result["error"] = f"Host in cool-down ({remain}s remaining after previous 421/socket error)"
                return result
            else:
                del _FTP_HOST_COOLDOWN[ip]

        cached = _FTP_BUNDLE_CACHE.get(cache_key)
        if cached and (now - cached["ts"]) < 1.5:
            return cached["data"]

        lock = _get_host_lock(ip)
        if not lock.acquire(timeout=4.0):
            if cached:
                return cached["data"]
            result["error"] = "FTP connection busy (locked by another thread)"
            return result

        try:
            # Recheck cache after acquiring lock
            cached = _FTP_BUNDLE_CACHE.get(cache_key)
            if cached and (time.time() - cached["ts"]) < 1.0:
                return cached["data"]

            ftp = ftplib.FTP(timeout=timeout)
            ftp.connect(ip, ftp_port or 21)
            ftp.login("", "")
            ftp.set_pasv(True)

            in_status_dir = False
            status_path_str = ""

            # Try direct known path first
            direct_status_dir = "/Flashdisk/SC797CE/STATUS" if is_797 else "/Storage/sc777ce/STATUS"
            try:
                ftp.cwd(direct_status_dir)
                in_status_dir = True
                status_path_str = direct_status_dir
            except Exception:
                in_status_dir = False

            if not in_status_dir:
                status_dir_candidates = [
                    ["Flashdisk", "SC797CE", "STATUS"],
                    ["Flashdisk", "sc797ce", "STATUS"],
                    ["Flashdisk", "STATUS"],
                    ["Storage", "sc777ce", "STATUS"],
                    ["Storage", "SC777CE", "STATUS"],
                    ["STATUS"],
                ] if is_797 else [
                    ["Storage", "sc777ce", "STATUS"],
                    ["Storage", "SC777CE", "STATUS"],
                    ["STATUS"],
                    ["Flashdisk", "SC797CE", "STATUS"],
                ]
                for dir_chain in status_dir_candidates:
                    try:
                        ftp.cwd("/")
                        for segment in dir_chain:
                            ftp.cwd(segment)
                        in_status_dir = True
                        status_path_str = "/" + "/".join(dir_chain)
                        break
                    except Exception:
                        continue

            # RETR STATUS.ACT
            bio_status = io.BytesIO()
            try:
                ftp.retrbinary("RETR STATUS.ACT", bio_status.write)
                st_data = bio_status.getvalue()
                if st_data and len(st_data) > 0:
                    result["status_bytes"] = st_data
                    result["is_ftp_success"] = True
                    result["source_url"] = f"ftp://{ip}:{ftp_port}{status_path_str}/STATUS.ACT"
            except Exception as e_st:
                st_err = str(e_st).strip()
                low_st_err = st_err.lower()
                result["status_retr_error"] = st_err
                # Kontroler SETEX tidak membuat STATUS.ACT saat tidak ada batch aktif.
                # FTP server WinCE membalas 550 (file tidak ada) -> tandai sebagai idle, bukan error.
                result["status_act_missing"] = bool(
                    in_status_dir and (
                        st_err.startswith("550")
                        or "not found" in low_st_err
                        or "no such file" in low_st_err
                        or "cannot find" in low_st_err
                    )
                )
                if result["status_act_missing"]:
                    logger.info(f"STATUS.ACT tidak ada di {ip}{status_path_str} (kemungkinan tidak ada batch aktif): {st_err}")
                else:
                    logger.warning(f"FTP RETR STATUS.ACT warning: {e_st}")
            result["status_dir"] = status_path_str if in_status_dir else ""

            # RETR ALARM.ACT
            bio_alarm = io.BytesIO()
            try:
                ftp.retrbinary("RETR ALARM.ACT", bio_alarm.write)
                al_data = bio_alarm.getvalue()
                if al_data:
                    result["alarm_bytes"] = al_data
            except Exception:
                pass

            # RETR ALARMS.LOG
            bio_log = io.BytesIO()
            try:
                ftp.retrbinary("RETR ALARMS.LOG", bio_log.write)
                lg_data = bio_log.getvalue()
                if lg_data:
                    result["alarms_log_bytes"] = lg_data
            except Exception:
                pass

            # RETR EVENTS.LOG
            bio_ev = io.BytesIO()
            try:
                ftp.retrbinary("RETR EVENTS.LOG", bio_ev.write)
                ev_data = bio_ev.getvalue()
                if ev_data:
                    result["events_log_bytes"] = ev_data
            except Exception:
                pass

            # Detect batch number, program_code, program_name, and prog_no from status bytes
            batch_no = batch_no_hint
            prog_no = 0
            program_code = ""
            program_name = ""
            if result["status_bytes"]:
                sb = result["status_bytes"]
                if len(sb) >= 48:
                    for b_off in (38, 36):
                        raw_b = sb[b_off:48].split(b'\0')[0].decode('latin1', errors='ignore').strip()
                        if raw_b and re.match(r'^[A-Za-z0-9_-]+$', raw_b):
                            batch_no = raw_b
                            break
                if not batch_no:
                    batches = sorted(list(set(m.group(0).decode('latin1') for m in re.finditer(rb'\b\d{6}\b', sb))))
                    if batches:
                        batch_no = batches[-1]
                if len(sb) >= 64:
                    raw_p = sb[52:64].split(b'\0')[0].decode('latin1', errors='ignore').strip()
                    if raw_p and any(c.isalnum() for c in raw_p):
                        program_code = raw_p
                if len(sb) >= 100:
                    raw_pn = sb[75:100].split(b'\0')[0].decode('latin1', errors='ignore').strip()
                    raw_pn = re.sub(r'#.*$', '', raw_pn).strip()
                    if raw_pn:
                        program_name = raw_pn
                # Nomor program asli di Block 0 (+0x08):
                # - SECOM 777   (10104 B, base=0x0152) -> 0x015A
                # - SECOM 797CE (10188 B, base=0x0154) -> 0x015C
                block_base = 0x0154 if len(sb) == 10188 else 0x0152
                if len(sb) >= block_base + 0x0A:
                    p_val = struct.unpack_from("<H", sb, block_base + 0x08)[0]
                    if 1 <= p_val <= 9999:
                        prog_no = p_val

            # In the SAME session, retrieve active batch PR*.LOG (try batch_ref, batch_no, and batch_no_hint)
            pr_batch_cands = []
            for _cand in (batch_no, program_code, batch_no_hint):
                _clean = str(_cand or "").strip()
                if _clean.upper().startswith("LOT-"):
                    _clean = _clean[4:].strip()
                if _clean and _clean.upper() not in ("000000", "UNKNOWN", "-") and _clean not in pr_batch_cands:
                    pr_batch_cands.append(_clean)

            candidate_pr_paths = []
            for _b_cand in pr_batch_cands:
                if is_797:
                    candidate_pr_paths.append(f"/Flashdisk/SC797CE/BATCH/{_b_cand}/PR{_b_cand}.LOG")
                    candidate_pr_paths.append(f"/Flashdisk/SC797CE/BATCH/PR{_b_cand}.LOG")
                else:
                    candidate_pr_paths.append(f"/Storage/sc777ce/BATCH/{_b_cand}/PR{_b_cand}.LOG")
                    candidate_pr_paths.append(f"/Storage/sc777ce/BATCH/PR{_b_cand}.LOG")

            for pr_path in candidate_pr_paths:
                try:
                    dir_part, file_part = pr_path.rsplit("/", 1)
                    ftp.cwd(dir_part)
                    bio_pr = io.BytesIO()
                    ftp.retrbinary(f"RETR {file_part}", bio_pr.write)
                    pr_bytes = bio_pr.getvalue()
                    if pr_bytes and len(pr_bytes) > 0:
                        result["batch_log_bytes"] = pr_bytes
                        logger.info(f"Berhasil membaca batch telemetry {pr_path} ({len(pr_bytes)} bytes) via FTP!")
                        break
                except Exception:
                    continue

            # 1. PRIORITAS UTAMA: Ambil file .PRG ASLI dari controller saat load pertama kali per (mesin, batch, prog_no).
            #    Salinan resep di folder BATCH/<batch>/ adalah sumber kebenaran agar nama program & daftar step tidak pernah
            #    salah akibat data lama/cross-machine di PostgreSQL. Setelah ter-download sekali, di-cache per (ip, batch, prog_no).
            ip_safe = re.sub(r"[^0-9A-Za-z_-]", "_", ip)
            prg_cache_key = f"{batch_no or ''}_{prog_no or 0}"
            local_batch_dir = os.path.abspath(
                os.path.join(os.path.dirname(__file__), "..", "data", "OT", "BATCH", ip_safe, batch_no or "_")
            )

            mem_cached = _PRG_CACHE.get(ip)
            if batch_no and mem_cached and mem_cached.get("key") == prg_cache_key:
                result["prg_bytes"] = mem_cached["bytes"]
                result["prg_from_cache"] = True
            elif batch_no and os.path.isdir(local_batch_dir):
                expected_fn = f"M_{prog_no:04d}.PRG".upper() if prog_no else ""
                disk_files = sorted([f for f in os.listdir(local_batch_dir) if f.upper().endswith(".PRG")])
                chosen_disk = next((f for f in disk_files if expected_fn and f.upper() == expected_fn), None) or (disk_files[0] if disk_files else None)
                if chosen_disk:
                    try:
                        with open(os.path.join(local_batch_dir, chosen_disk), "rb") as f_disk:
                            disk_bytes = f_disk.read()
                        if len(disk_bytes) >= 384:
                            result["prg_bytes"] = disk_bytes
                            result["prg_from_cache"] = True
                            _PRG_CACHE[ip] = {"key": prg_cache_key, "bytes": disk_bytes}
                    except Exception:
                        pass

            # Jika belum ada di cache untuk (mesin, batch, prog_no) ini -> WAJIB download .PRG via FTP!
            candidate_prg_targets = []
            if batch_no and not result.get("prg_bytes"):
                if is_797:
                    if prog_no:
                        candidate_prg_targets.append(f"/Flashdisk/SC797CE/BATCH/{batch_no}/M_{prog_no:04d}.PRG")
                    candidate_prg_targets.append(f"/Flashdisk/SC797CE/BATCH/{batch_no}")
                    if prog_no:
                        candidate_prg_targets.append(f"/Flashdisk/SC797CE/Programs/M_{prog_no:04d}.PRG")
                else:
                    if prog_no:
                        candidate_prg_targets.append(f"/Storage/sc777ce/BATCH/{batch_no}/M_{prog_no:04d}.PRG")
                    candidate_prg_targets.append(f"/Storage/sc777ce/BATCH/{batch_no}")
                    if prog_no:
                        candidate_prg_targets.append(f"/Storage/sc777ce/Programs/M_{prog_no:04d}.PRG")

            for target in candidate_prg_targets:
                try:
                    if target.upper().endswith(".PRG"):
                        dir_part, file_part = target.rsplit("/", 1)
                        ftp.cwd(dir_part)
                        bio_prg = io.BytesIO()
                        ftp.retrbinary(f"RETR {file_part}", bio_prg.write)
                        prg_b = bio_prg.getvalue()
                        if prg_b and len(prg_b) > 0:
                            result["prg_bytes"] = prg_b
                            logger.info(f"Berhasil membaca PRG recipe via FTP: {target} ({len(prg_b)} bytes)")
                            break
                    else:
                        # Directory target - scan for *.PRG files
                        ftp.cwd(target)
                        files = ftp.nlst()
                        prg_files = [f for f in files if f.upper().endswith(".PRG")]
                        chosen_file = None
                        if prog_no:
                            p_match = f"M_{prog_no:04d}.PRG".upper()
                            chosen_file = next((f for f in prg_files if f.upper() == p_match), None)
                        if not chosen_file and prg_files:
                            chosen_file = prg_files[0]
                        if chosen_file:
                            bio_prg = io.BytesIO()
                            ftp.retrbinary(f"RETR {chosen_file}", bio_prg.write)
                            prg_b = bio_prg.getvalue()
                            if prg_b and len(prg_b) > 0:
                                result["prg_bytes"] = prg_b
                                logger.info(f"Berhasil membaca PRG recipe via FTP: {target}/{chosen_file} ({len(prg_b)} bytes)")
                                break
                except Exception:
                    continue

            # Simpan PRG yang baru di-download ke cache memori + disk (per mesin + batch), pakai nomor program ASLI dari header PRG.
            if result.get("prg_bytes") and batch_no and not result.get("prg_from_cache"):
                _PRG_CACHE[ip] = {"key": prg_cache_key, "bytes": result["prg_bytes"]}
                try:
                    pb = result["prg_bytes"]
                    real_no = struct.unpack_from("<H", pb, 8)[0] if len(pb) >= 10 else 0
                    save_name = f"M_{real_no:04d}.PRG" if 1 <= real_no <= 9999 else "active.PRG"
                    os.makedirs(local_batch_dir, exist_ok=True)
                    with open(os.path.join(local_batch_dir, save_name), "wb") as f_save:
                        f_save.write(pb)
                except Exception:
                    pass

            # 2. FALLBACK ke PostgreSQL HANYA jika file .PRG gagal di-download via FTP
            if not result.get("prg_bytes") and db_program_loader is not None and (prog_no or program_name or program_code):
                try:
                    db_prog = db_program_loader(prog_no, program_name, program_code)
                    if db_prog and db_prog.get("scada_steps"):
                        result["db_program"] = db_prog
                        result["prg_from_db"] = True
                except Exception as e_dbp:
                    logger.debug(f"DB program fallback notice for {ip}: {e_dbp}")

            try:
                ftp.quit()
            except Exception:
                try:
                    ftp.close()
                except Exception:
                    pass

        except Exception as e:
            err_str = str(e)
            if "421" in err_str or "closed" in err_str.lower() or "refused" in err_str.lower():
                logger.warning(f"FTP temporary socket issue on {ip}: {err_str}. Applying 180s cool-down to protect Windows CE sockets.")
                _FTP_HOST_COOLDOWN[ip] = time.time() + 180
            if not result.get("status_bytes"):
                logger.warning(f"FTP bundle acquisition failed for {ip}: {e}")
                result["error"] = err_str
            else:
                result["is_ftp_success"] = True

        finally:
            if 'ftp' in locals() and ftp:
                try:
                    ftp.quit()
                except Exception:
                    pass
                try:
                    ftp.close()
                except Exception:
                    pass
            try:
                lock.release()
            except RuntimeError:
                pass

        if result.get("is_ftp_success"):
            _FTP_BUNDLE_CACHE[cache_key] = {"ts": time.time(), "data": result}

        return result

    @staticmethod
    def read_status_act(folder_path: str = "", ip: Optional[str] = None, ftp_port: int = 21, raw_bytes: Optional[bytes] = None, machine_no: Optional[str] = None) -> Dict[str, Any]:
        """Reads and parses STATUS.ACT from raw bytes, FTP (prioritizing Flashdisk/SC797CE for 192.168.1.95), or local folder."""
        data = raw_bytes
        is_ftp = bool(raw_bytes and ip)
        ftp_source_path = f"ftp://{ip}:{ftp_port or 21}/STATUS.ACT" if is_ftp else ""

        # 1. Try FTP if no raw bytes provided but IP is given
        if not data and ip:
            is_797 = (ip.strip() in ("192.168.1.95", "172.16.120.101", "172.16.120.102", "172.16.120.103", "172.16.120.104", "172.16.120.105", "172.16.120.106", "172.16.120.107", "172.16.120.108", "172.16.120.109", "172.16.120.110", "172.16.120.111", "172.16.120.112", "172.16.120.151", "172.16.120.152", "172.16.120.153", "172.16.120.154", "172.16.130.103"))
            flashdisk_paths = [
                "/Flashdisk/SC797CE/STATUS/STATUS.ACT",
                "/Flashdisk/sc797ce/STATUS/STATUS.ACT",
                "/flashdisk/sc797ce/status/status.act",
                "\\Flashdisk\\SC797CE\\STATUS\\STATUS.ACT",
                "\\flashdisk\\sc797ce\\status\\status.act",
                "/Flashdisk/SC797CE/STATUS.ACT",
                "/Flashdisk/sc797ce/STATUS.ACT",
                "\\Flashdisk\\SC797CE\\STATUS.ACT",
                "/Flashdisk/STATUS/STATUS.ACT",
                "\\Flashdisk\\STATUS\\STATUS.ACT",
                "Flashdisk/SC797CE/STATUS/STATUS.ACT",
                "/Flashdisk/STATUS.ACT",
                "/STATUS/STATUS.ACT",
                "STATUS/STATUS.ACT",
                "STATUS.ACT"
            ]
            storage_paths = [
                "/Storage/sc777ce/STATUS/STATUS.ACT",
                "/Storage/SC777CE/STATUS/STATUS.ACT",
                "/storage/sc777ce/status/status.act",
                "\\Storage\\SC777CE\\STATUS\\STATUS.ACT",
                "\\storage\\sc777ce\\status\\status.act",
                "Storage/sc777ce/STATUS/STATUS.ACT",
                "/sc777ce/STATUS/STATUS.ACT",
                "/Storage/sc777ce/STATUS.ACT",
                "/STATUS/STATUS.ACT",
                "STATUS/STATUS.ACT",
                "/OT/STATUS.ACT",
                "STATUS.ACT"
            ]

            ftp_paths = (flashdisk_paths + storage_paths) if is_797 else (storage_paths + flashdisk_paths)

            for fp in ftp_paths:
                data = SetexFolderReader.read_file_from_ftp(ip, ftp_port, fp)
                if data and len(data) > 0:
                    is_ftp = True
                    ftp_source_path = f"ftp://{ip}:{ftp_port or 21}{fp}"
                    logger.info(f"Berhasil membaca telemetry langsung dari HMI ({'Flashdisk 797' if 'Flashdisk' in fp else 'Storage 777'}): {ftp_source_path} ({len(data)} byte)")
                    break

        # 2. Try local filesystem if not found via FTP
        if not data and folder_path:
            candidates = [
                os.path.join(folder_path, "STATUS.ACT"),
                os.path.join(folder_path, "STATUS.ACT"),
                os.path.join(folder_path, "STATUS", "STATUS.ACT"),
                os.path.join(folder_path, "STATUS", "STATUS.ACT"),
            ]
            status_file = next((f for f in candidates if os.path.exists(f)), None)
            if status_file:
                try:
                    with open(status_file, "rb") as f:
                        data = f.read()
                except Exception:
                    pass

        if not data:
            return {
                "status": "OFFLINE", 
                "error": "STATUS.ACT not found", 
                "is_ftp_source": False,
                "data_source": f"Gagal membaca FTP {ip}:21 / folder lokal"
            }

        try:
            size = len(data)
            machine_id = "A001"
            if size >= 16:
                raw_m = data[11:19].split(b'\0')[0].decode('latin1', errors='ignore').strip()
                if raw_m:
                    machine_id = raw_m

            # Batch number: offset 0x26 (38) is canonical on 777 & 797CE; fallback to offset 36..48 or 6-digit regex
            current_batch = "UNKNOWN"
            if size >= 48:
                for b_off in (38, 36):
                    raw_b = data[b_off:48].split(b'\0')[0].decode('latin1', errors='ignore').strip()
                    if raw_b and re.match(r'^[A-Za-z0-9_-]+$', raw_b):
                        current_batch = raw_b
                        break

            # Fallback batch search
            if current_batch == "UNKNOWN":
                batches = sorted(list(set(m.group(0).decode('latin1') for m in re.finditer(rb'\b\d{6}\b', data))))
                if batches:
                    current_batch = batches[-1]

            # Program Code at offset 52 (actually real production batch_no, e.g. PKV401)
            program_code = ""
            if size >= 64:
                raw_p = data[52:64].split(b'\0')[0].decode('latin1', errors='ignore').strip()
                if raw_p and any(c.isalnum() for c in raw_p):
                    program_code = raw_p
            batch_ref = current_batch if current_batch != "UNKNOWN" else ""
            real_batch_no = program_code or batch_ref

            # Program Name at offset 75
            program_name = ""
            if size >= 100:
                raw_pn = data[75:100].split(b'\0')[0].decode('latin1', errors='ignore').strip()
                raw_pn = re.sub(r'#.*$', '', raw_pn).strip()
                if raw_pn:
                    program_name = raw_pn

            # Header status, run-mode (0x0018), and fault words (0x0020)
            status_raw = struct.unpack_from("<H", data, 0x10)[0] if size >= 0x12 else 0
            run_mode_word = struct.unpack_from("<H", data, 0x18)[0] if size >= 0x1A else 0
            run_mode_code = data[0x19] if size >= 0x1A else 0
            fault_word = struct.unpack_from("<H", data, 0x20)[0] if size >= 0x22 else 0
            fault_bits = {
                "bit4_plc_offline": 1 if (fault_word & (1 << 4)) else 0,
                "bit5_stop_alarm": 1 if (fault_word & (1 << 5)) else 0,
                "bit6_hold_alarm": 1 if (fault_word & (1 << 6)) else 0,
                "bit7_plc_offline": 1 if (fault_word & (1 << 7)) else 0,
                "plc_offline_candidate": 1 if (fault_word & 0x0090) else 0,
            }

            # Block 0 (Active Process / Step Block):
            # - SECOM 777   (10104 B): base = 0x0152, stride = 203
            # - SECOM 797CE (10188 B): base = 0x0154, stride = 205
            is_extended = (size == 10188)
            block_base = 0x0154 if is_extended else 0x0152

            prog_no = 0
            step_no = 1
            block_state = 0
            function_code = 0
            param_count = 0
            active_params: List[Dict[str, Any]] = []
            step_timers = {
                "total_min": 0,
                "total_sec": 0,
                "phase_min": 0,
                "phase_sec": 0,
            }

            if size >= block_base + 0x1A:
                p_val = struct.unpack_from("<H", data, block_base + 0x08)[0]
                if 1 <= p_val <= 9999:
                    prog_no = p_val
                    if not program_code:
                        program_code = f"M_{prog_no:04d}"

                s_val = struct.unpack_from("<H", data, block_base + 0x0A)[0]
                if 1 <= s_val <= 250:
                    step_no = s_val

                block_state = struct.unpack_from("<H", data, block_base + 0x10)[0]
                function_code = struct.unpack_from("<H", data, block_base + 0x12)[0]
                raw_pcount = struct.unpack_from("<H", data, block_base + 0x18)[0]
                if 0 <= raw_pcount <= 5:
                    param_count = raw_pcount

                # Resolve function & parameter names/units from TYPECONF catalog
                if SetexFolderReader._PARAMETERS_CATALOG is None:
                    SetexFolderReader.get_function_catalog()
                m_cat = SetexFolderReader.load_machine_catalog(machine_no) if machine_no else None
                func_cat = (m_cat.get("functions") if m_cat else None) or SetexFolderReader._FUNCTION_CATALOG or {}
                param_cat = (m_cat.get("parameters") if m_cat else None) or SetexFolderReader._PARAMETERS_CATALOG or {}
                global_param_cat = SetexFolderReader._PARAMETERS_CATALOG or {}

                f_meta = func_cat.get(str(function_code)) or (SetexFolderReader._FUNCTION_CATALOG or {}).get(str(function_code)) or {}
                function_name = (
                    f_meta.get("name")
                    or SetexFolderReader.FALLBACK_FUNCTION_NAMES.get(function_code)
                    or (f"Func {function_code}" if function_code else "")
                )
                f_param_refs = f_meta.get("parameters") or []

                # Decode 22-byte parameter records starting at block_base + 0x1B
                for idx in range(param_count):
                    p_off = block_base + 0x1B + (idx * 22)
                    if p_off + 20 > size:
                        break
                    val_a, val_b = struct.unpack_from("<ff", data, p_off)
                    raw_u16, def_id = struct.unpack_from("<HH", data, p_off + 8)
                    val_min, val_max = struct.unpack_from("<ff", data, p_off + 12)
                    # Guard against NaN/Inf
                    def _clean_f(v: float) -> float:
                        if v != v or abs(v) > 1e9:
                            return 0.0
                        return round(v, 3)

                    # Resolve parameter name & unit by def_id (fallback to function's parameter list)
                    eff_def_id = def_id
                    if not eff_def_id and idx < len(f_param_refs):
                        eff_def_id = int(f_param_refs[idx].get("definition_id") or 0)
                    p_info = param_cat.get(str(eff_def_id)) or global_param_cat.get(str(eff_def_id)) or {}
                    p_name = str(p_info.get("name") or f"P{idx + 1}").strip()
                    p_unit = str(p_info.get("unit") or "").strip()

                    active_params.append({
                        "index": idx + 1,
                        "name": p_name,
                        "unit": p_unit,
                        "val_a": _clean_f(val_a),
                        "val_b": _clean_f(val_b),
                        "raw_u16": raw_u16,
                        "def_id": eff_def_id,
                        "min": _clean_f(val_min),
                        "max": _clean_f(val_max),
                    })
            else:
                function_name = ""

            if size >= block_base + 0xAD:
                step_timers["total_min"] = struct.unpack_from("<H", data, block_base + 0x9F)[0]
                step_timers["total_sec"] = struct.unpack_from("<H", data, block_base + 0xA3)[0]
                step_timers["phase_min"] = struct.unpack_from("<H", data, block_base + 0xA7)[0]
                step_timers["phase_sec"] = struct.unpack_from("<H", data, block_base + 0xAB)[0]

            # Cumulative consumption counters (SECOM 777 10104-byte format, float64 LE at 0x2608..0x2637)
            consumption: Dict[str, float] = {}
            if not is_extended and size >= 0x2638:
                for key, off in (
                    ("water_1_l", 0x2608),
                    ("water_2_l", 0x2610),
                    ("water_3_l", 0x2618),
                    ("water_4_l", 0x2620),
                    ("electric_kwh", 0x2630),
                ):
                    v = struct.unpack_from("<d", data, off)[0]
                    if v == v and 0.0 <= v <= 1e12:
                        consumption[key] = round(v, 3)

            # Analog readings: Note that STATUS.ACT offset 20 is an internal controller status word (0x0300 / 768),
            # NOT temperature! Real sensor telemetry is read from cyclic datalog PR<batch>.LOG.
            pv = None
            sp = None
            t2 = None
            if size >= 26:
                w_pv, w_sp, w_t2 = struct.unpack_from("<3h", data, 20)
                # Strictly filter out internal controller status word 768 (0x0300) and 1536 (0x0600)
                if 100 <= w_pv <= 1500 and w_pv != 768:
                    pv = round(w_pv / 10.0, 1)
                if 100 <= w_sp <= 1500 and w_sp != 768:
                    sp = round(w_sp / 10.0, 1)
                if 100 <= w_t2 <= 1500 and w_t2 not in (768, 1536):
                    t2 = round(w_t2 / 10.0, 1)

            # For F141 (Temperature Control), P1 val_b is active temperature setpoint
            if function_code == 141 and active_params and 15.0 <= active_params[0]["val_b"] <= 150.0:
                sp = round(active_params[0]["val_b"], 1)

            # Determine machine run state from 0x0018 (byte 0x19), block_state (+0x10), and function_code (+0x12):
            # - 0x0300 (code 3) + active function -> RUNNING
            # - 0x0400 (code 4)                   -> PAUSED (BREAK)
            # - 0x0600 (code 6) or func==2 or block_state==5 -> IDLE (PROGRAM END)
            is_program_end = 1 if (run_mode_code == 6 or function_code == 2 or block_state == 5) else 0
            is_paused = 1 if (run_mode_code == 4 and not is_program_end) else 0
            is_running = 1 if (run_mode_code == 3 and not is_program_end) else (
                1 if (run_mode_code == 0 and block_state == 35 and function_code not in (0, 2)) else 0
            )
            if is_running:
                derived_status = "RUNNING"
            elif is_paused:
                derived_status = "PAUSED"
            elif is_program_end:
                derived_status = "IDLE"
            else:
                derived_status = "ONLINE" if current_batch != "UNKNOWN" else "IDLE"

            return {
                "status": derived_status,
                "machine_id": machine_id,
                "current_batch": current_batch,
                "batch_ref": batch_ref,
                "batch_no": real_batch_no,
                "prog_no": prog_no,
                "program_code": program_code or (f"M_{prog_no:04d}" if prog_no else ""),
                "program_name": program_name,
                "current_step": step_no,
                "status_raw": status_raw,
                "run_mode_word": run_mode_word,
                "run_mode_code": run_mode_code,
                "is_running": is_running,
                "is_paused": is_paused,
                "is_program_end": is_program_end,
                "fault_word": fault_word,
                "fault_bits": fault_bits,
                "block_state": block_state,
                "function_code": function_code,
                "function_name": function_name,
                "param_count": param_count,
                "active_params": active_params,
                "step_timers": step_timers,
                "consumption": consumption,
                "temp_pv": pv,
                "temp_sp": sp,
                "temp_pt100_t2": t2,
                "file_size": size,
                "file_timestamp": datetime.utcnow().isoformat(),
                "is_ftp_source": is_ftp,
                "data_source": ftp_source_path if is_ftp else "LOCAL_STORAGE"
            }
        except Exception as e:
            return {"status": "ERROR", "error": str(e), "is_ftp_source": False, "data_source": "ERROR"}

    @staticmethod
    def read_alarm_act(folder_path: str = "", ip: Optional[str] = None, ftp_port: int = 21, raw_bytes: Optional[bytes] = None, machine_no: Optional[str] = None) -> Dict[str, Any]:
        """Reads ALARM.ACT for active alarms from raw bytes, FTP (supporting Flashdisk/SC797CE), or local folder."""
        data = raw_bytes
        if not data and ip:
            is_797 = (ip.strip() in ("192.168.1.95", "172.16.120.101", "172.16.120.102", "172.16.120.103", "172.16.120.104", "172.16.120.105", "172.16.120.106", "172.16.120.107", "172.16.120.108", "172.16.120.109", "172.16.120.110", "172.16.120.111", "172.16.120.112", "172.16.120.151", "172.16.120.152", "172.16.120.153", "172.16.120.154", "172.16.130.103"))
            flashdisk_alarms = [
                "/Flashdisk/SC797CE/STATUS/ALARM.ACT",
                "/Flashdisk/sc797ce/STATUS/ALARM.ACT",
                "\\Flashdisk\\SC797CE\\STATUS\\ALARM.ACT",
                "/Flashdisk/SC797CE/ALARM.ACT",
                "/Flashdisk/STATUS/ALARM.ACT",
                "STATUS/ALARM.ACT",
                "ALARM.ACT"
            ]
            storage_alarms = [
                "/Storage/sc777ce/STATUS/ALARM.ACT",
                "/Storage/SC777CE/STATUS/ALARM.ACT",
                "\\Storage\\SC777CE\\STATUS\\ALARM.ACT",
                "Storage/sc777ce/STATUS/ALARM.ACT",
                "STATUS/ALARM.ACT",
                "ALARM.ACT"
            ]
            alarm_paths = (flashdisk_alarms + storage_alarms) if is_797 else (storage_alarms + flashdisk_alarms)
            for fp in alarm_paths:
                data = SetexFolderReader.read_file_from_ftp(ip, ftp_port, fp)
                if data:
                    break

        if not data and folder_path:
            candidates = [
                os.path.join(folder_path, "ALARM.ACT"),
                os.path.join(folder_path, "STATUS", "ALARM.ACT"),
            ]
            alarm_file = next((f for f in candidates if os.path.exists(f)), None)
            if alarm_file:
                try:
                    with open(alarm_file, "rb") as f:
                        data = f.read()
                except Exception:
                    pass

        if not data:
            return {"is_alarm_active": False, "active_alarms": []}

        try:
            has_alarm = any(b != 0 for b in data)
            active_alarms = []
            if has_alarm and len(data) >= 4:
                code = data[0] + (data[1] << 8)
                if code not in (0, 65535):
                    active_alarms.append({
                        "alarm_timestamp": datetime.now().strftime("%Y-%m-%dT%H:%M:%S"),
                        "alarm_code": str(code),
                        "description": SetexFolderReader.resolve_alarm_text(code, machine_no),
                        "severity": "CRITICAL" if code in [1, 2, 5] else "WARNING"
                    })

            return {
                "is_alarm_active": has_alarm,
                "active_alarms": active_alarms
            }
        except Exception:
            return {"is_alarm_active": False, "active_alarms": []}

    @staticmethod
    def read_alarms_log(folder_path: str = "", ip: Optional[str] = None, ftp_port: int = 21, limit: int = 50, raw_bytes: Optional[bytes] = None, machine_no: Optional[str] = None) -> List[Dict[str, Any]]:
        """Parses ALARMS.LOG from raw bytes, FTP (supporting Flashdisk/SC797CE), or local folder."""
        data = raw_bytes
        if not data and ip:
            is_797 = (ip.strip() in ("192.168.1.95", "172.16.120.101", "172.16.120.102", "172.16.120.103", "172.16.120.104", "172.16.120.105", "172.16.120.106", "172.16.120.107", "172.16.120.108", "172.16.120.109", "172.16.120.110", "172.16.120.111", "172.16.120.112", "172.16.120.151", "172.16.120.152", "172.16.120.153", "172.16.120.154", "172.16.130.103"))
            flashdisk_logs = [
                "/Flashdisk/SC797CE/STATUS/ALARMS.LOG",
                "/Flashdisk/sc797ce/STATUS/ALARMS.LOG",
                "\\Flashdisk\\SC797CE\\STATUS\\ALARMS.LOG",
                "/Flashdisk/STATUS/ALARMS.LOG",
                "STATUS/ALARMS.LOG",
                "ALARMS.LOG"
            ]
            storage_logs = [
                "/Storage/sc777ce/STATUS/ALARMS.LOG",
                "/Storage/SC777CE/STATUS/ALARMS.LOG",
                "\\Storage\\SC777CE\\STATUS\\ALARMS.LOG",
                "Storage/sc777ce/STATUS/ALARMS.LOG",
                "STATUS/ALARMS.LOG",
                "ALARMS.LOG"
            ]
            log_paths = (flashdisk_logs + storage_logs) if is_797 else (storage_logs + flashdisk_logs)
            for fp in log_paths:
                data = SetexFolderReader.read_file_from_ftp(ip, ftp_port, fp)
                if data:
                    break

        if not data and folder_path:
            candidates = [
                os.path.join(folder_path, "ALARMS.LOG"),
                os.path.join(folder_path, "STATUS", "ALARMS.LOG")
            ]
            log_file = next((f for f in candidates if os.path.exists(f)), None)
            if log_file:
                try:
                    with open(log_file, "rb") as f:
                        data = f.read()
                except Exception:
                    pass

        if not data:
            return []

        results = []
        try:
            idx = 0
            while idx < len(data) - 12:
                # Delimiter check: year offset 120..135 (2020..2035)
                if 120 <= data[idx] <= 135:
                    month = data[idx + 1]
                    day = data[idx + 2]
                    hour = data[idx + 3]
                    minute = data[idx + 4]
                    second = data[idx + 5]
                    if 1 <= month <= 12 and 1 <= day <= 31 and hour < 24 and minute < 60 and second < 60:
                        year = 1900 + data[idx]
                        dt_str = f"{year:04d}-{month:02d}-{day:02d} {hour:02d}:{minute:02d}:{second:02d}"
                        alarm_code = 0
                        if idx >= 4:
                            alarm_code = data[idx - 4] + (data[idx - 3] << 8)
                        if alarm_code not in (0, 65535):
                            desc = SetexFolderReader.resolve_alarm_text(alarm_code, machine_no)
                            results.append({
                                "timestamp": dt_str,
                                "alarm_timestamp": f"{year:04d}-{month:02d}-{day:02d}T{hour:02d}:{minute:02d}:{second:02d}",
                                "alarm_code": str(alarm_code),
                                "alarm_text": desc,
                                "severity": "CRITICAL" if alarm_code in [1, 2, 5] else "WARNING"
                            })
                        idx += 6
                        continue
                idx += 1

            seen = set()
            unique = []
            # Order strictly by date time (timestamp descending)
            results.sort(key=lambda x: x.get("timestamp", ""), reverse=True)
            for r in results:
                if r["timestamp"] not in seen:
                    seen.add(r["timestamp"])
                    unique.append(r)
                    if len(unique) >= limit:
                        break
            return unique
        except Exception:
            return []

    @staticmethod
    def read_events_log(folder_path: str = "", ip: Optional[str] = None, ftp_port: int = 21, limit: int = 100, raw_bytes: Optional[bytes] = None, machine_no: Optional[str] = None) -> List[Dict[str, Any]]:
        """Parses Btrieve EVENTS.LOG (Alarms, Intervent, Operator Call Functions) from raw bytes, FTP, or local folder."""
        data = raw_bytes
        if not data and ip:
            is_797 = (ip.strip() in ("192.168.1.95", "172.16.120.101", "172.16.120.102", "172.16.120.103", "172.16.120.104", "172.16.120.105", "172.16.120.106", "172.16.120.107", "172.16.120.108", "172.16.120.109", "172.16.120.110", "172.16.120.111", "172.16.120.112", "172.16.120.151", "172.16.120.152", "172.16.120.153", "172.16.120.154", "172.16.130.103"))
            flashdisk_logs = [
                "/Flashdisk/SC797CE/STATUS/EVENTS.LOG",
                "/Flashdisk/sc797ce/STATUS/EVENTS.LOG",
                "/Flashdisk/STATUS/EVENTS.LOG",
                "STATUS/EVENTS.LOG",
                "EVENTS.LOG"
            ]
            storage_logs = [
                "/Storage/sc777ce/STATUS/EVENTS.LOG",
                "/Storage/SC777CE/STATUS/EVENTS.LOG",
                "Storage/sc777ce/STATUS/EVENTS.LOG",
                "STATUS/EVENTS.LOG",
                "EVENTS.LOG"
            ]
            log_paths = (flashdisk_logs + storage_logs) if is_797 else (storage_logs + flashdisk_logs)
            for fp in log_paths:
                data = SetexFolderReader.read_file_from_ftp(ip, ftp_port, fp)
                if data:
                    break

        if not data and folder_path:
            candidates = [
                os.path.join(folder_path, "EVENTS.LOG"),
                os.path.join(folder_path, "STATUS", "EVENTS.LOG")
            ]
            log_file = next((f for f in candidates if os.path.exists(f)), None)
            if log_file:
                try:
                    with open(log_file, "rb") as f:
                        data = f.read()
                except Exception:
                    pass

        if not data or len(data) < 1024:
            return []

        num_pages = len(data) // 512

        def _get_var_fragment(page_no: int, slot_no: int) -> bytes:
            if page_no <= 0 or page_no >= num_pages:
                return b""
            vp = data[page_no * 512:(page_no + 1) * 512]
            vn = struct.unpack_from("<H", vp, 10)[0]
            if slot_no >= vn:
                return b""
            va = struct.unpack_from("<H", vp, 510 - slot_no * 2)[0]
            if va == 65535:
                return b""
            vstart = va & 32767
            vend = None
            for vj in range(slot_no + 1, vn + 1):
                vz = struct.unpack_from("<H", vp, 510 - vj * 2)[0]
                if vz != 65535:
                    vend = vz & 32767
                    break
            if vend is None or not (12 <= vstart < vend <= 512 - 2 * (vn + 1)):
                return b""
            return vp[vstart:vend]

        alarm_states = {1: "activated", 2: "acknowledged", 3: "finished"}
        op_states = {3: "finished", 4: "confirmed", 6: "started", 7: "finished"}

        results = []
        try:
            for pg in range(1, num_pages):
                p = data[pg * 512:(pg + 1) * 512]
                n = struct.unpack_from("<H", p, 10)[0]
                first_ptr = struct.unpack_from("<H", p, 510)[0]
                if not (0 < n < 100) or first_ptr == 65535 or (first_ptr & 32767) != 12:
                    continue
                for slot in range(n):
                    a = struct.unpack_from("<H", p, 510 - slot * 2)[0]
                    if a == 65535:
                        continue
                    start = a & 32767
                    end = None
                    for j in range(slot + 1, n + 1):
                        z = struct.unpack_from("<H", p, 510 - j * 2)[0]
                        if z != 65535:
                            end = z & 32767
                            break
                    if end is None or not (12 <= start < end <= 512 - 2 * (n + 1)):
                        continue
                    raw = p[start:end]
                    if a & 32768 and len(raw) >= 4:
                        v_pg = struct.unpack_from(">H", raw, 0)[0]
                        v_sl = struct.unpack_from(">H", raw, 2)[0]
                        rec = raw[4:] + _get_var_fragment(v_pg, v_sl)
                    else:
                        rec = raw

                    if len(rec) < 42:
                        continue

                    # Locate 6-byte timestamp (year-1900, month, day, hour, minute, second)
                    ts_off = -1
                    for i in range(4, min(12, len(rec) - 6)):
                        if 120 <= rec[i] <= 135 and 1 <= rec[i + 1] <= 12 and 1 <= rec[i + 2] <= 31 and rec[i + 3] < 24 and rec[i + 4] < 60 and rec[i + 5] < 60:
                            ts_off = i
                            break
                    if ts_off < 0 or len(rec) < ts_off + 35:
                        continue

                    year = 1900 + rec[ts_off]
                    dt_str = f"{year:04d}-{rec[ts_off + 1]:02d}-{rec[ts_off + 2]:02d} {rec[ts_off + 3]:02d}:{rec[ts_off + 4]:02d}:{rec[ts_off + 5]:02d}"
                    seq_no = struct.unpack_from("<H", rec, 2)[0]
                    batch_no = rec[ts_off + 6:ts_off + 13].split(b"\x00")[0].decode("latin1", errors="ignore").strip()
                    plc_id = rec[ts_off + 13:ts_off + 19].split(b"\x00")[0].decode("latin1", errors="ignore").strip()

                    tail = rec[ts_off + 19:]
                    if len(tail) < 15:
                        continue

                    ev_group = struct.unpack_from("<H", tail, 3)[0]
                    ev_code = struct.unpack_from("<H", tail, 9)[0]
                    ev_state_byte = tail[13]

                    if ev_group == 9:
                        if ev_code in (0, 65535):
                            continue
                        category = "ALARM"
                        state = alarm_states.get(ev_state_byte, f"state_{ev_state_byte}")
                        alarm_text = SetexFolderReader.resolve_alarm_text(ev_code, machine_no)
                        desc = f"Alarm: {ev_code:03d} {alarm_text} ({state})"
                    elif ev_group == 3:
                        state = op_states.get(ev_state_byte, f"state_{ev_state_byte}")
                        if ev_code == 0:
                            category = "INTERVENT"
                            desc = f"Intervent {state}"
                        else:
                            category = "OPERATOR_CALL"
                            desc = f"Operator Call Function: {ev_code} {state}"
                    else:
                        category = f"EVENT_GRP_{ev_group}"
                        state = f"state_{ev_state_byte}"
                        desc = f"Event {ev_group}/{ev_code} ({state})"

                    results.append({
                        "timestamp": dt_str,
                        "seq_no": int(seq_no),
                        "batch_no": batch_no,
                        "plc_id": plc_id,
                        "category": category,
                        "code": int(ev_code),
                        "state": state,
                        "description": desc,
                    })

            results.sort(key=lambda x: (x["timestamp"], x["seq_no"]), reverse=True)
            seen = set()
            unique = []
            for r in results:
                key = (r["timestamp"], r["seq_no"], r["category"], r["code"], r["state"])
                if key not in seen:
                    seen.add(key)
                    unique.append(r)
                    if len(unique) >= limit:
                        break
            return unique
        except Exception:
            return []

    @staticmethod
    def parse_cyclic_log_bytes(log_data: bytes) -> List[Dict[str, Any]]:
        """Parses cyclic binary .LOG telemetry into structured curve points using Btrieve decompression."""
        if not log_data or len(log_data) < 20:
            return []

        # 1. Primary: Decompress Btrieve 512-byte pages (native SETEX 777 PR<batch>.LOG format)
        if len(log_data) >= 512 and len(log_data) % 512 == 0:
            try:
                page_size = 512
                num_pages = len(log_data) // page_size
                recs_by_seq = {}
                for page in range(1, num_pages):
                    p = log_data[page * 512:(page + 1) * 512]
                    if len(p) < 12:
                        continue
                    n = struct.unpack_from('<H', p, 10)[0]
                    if not (0 < n < 100):
                        continue
                    for slot in range(n):
                        a = struct.unpack_from('<H', p, 510 - slot * 2)[0]
                        if a == 65535:
                            continue
                        start = a & 32767
                        end = None
                        for j in range(slot + 1, n + 1):
                            z = struct.unpack_from('<H', p, 510 - j * 2)[0]
                            if z != 65535:
                                end = z & 32767
                                break
                        if end is None or not (12 <= start < end <= 512 - 2 * (n + 1)):
                            continue
                        packed = p[start:end]
                        if a & 32768:
                            packed = packed[4:]
                        pos, out, repeat = 0, bytearray(), False
                        while pos + 2 <= len(packed):
                            cnt = struct.unpack_from('<H', packed, pos)[0]
                            pos += 2
                            need = 1 if repeat else cnt
                            if pos + need > len(packed):
                                break
                            val = packed[pos:pos + need]
                            out += val * cnt if repeat else val
                            pos += need
                            repeat = not repeat
                        if len(out) == 154:
                            seq = struct.unpack_from('<H', out, 0)[0]
                            recs_by_seq[seq] = bytes(out)

                if recs_by_seq:
                    pts = []
                    curr_step = 1
                    for seq in sorted(recs_by_seq.keys()):
                        raw = recs_by_seq[seq]
                        evt = struct.unpack_from('<H', raw, 2)[0]
                        if evt == 261 and len(raw) >= 24:
                            s_cand = struct.unpack_from('<H', raw, 22)[0]
                            if 1 <= s_cand <= 200:
                                curr_step = s_cand
                        elif evt == 8 and len(raw) >= 12:
                            s_cand = struct.unpack_from('<H', raw, 10)[0]
                            if 1 <= s_cand <= 200:
                                curr_step = s_cand
                        elif evt == 3 and len(raw) >= 24:
                            y, mo, day, h, m, s = raw[4:10]
                            year = 1900 + y
                            now_dt = datetime.now()
                            if 2020 <= year <= now_dt.year and 1 <= mo <= 12 and 1 <= day <= 31 and h < 24 and m < 60 and s < 60:
                                try:
                                    cand_dt = datetime(year, mo, day, h, m, s)
                                except ValueError:
                                    continue
                                if cand_dt > now_dt + timedelta(days=1):
                                    continue
                                dt_str = f"{year:04d}-{mo:02d}-{day:02d} {h:02d}:{m:02d}:{s:02d}"
                                w_sp_ramp = struct.unpack_from('<h', raw, 10)[0]
                                w_pv = struct.unpack_from('<h', raw, 12)[0]
                                w_t2 = struct.unpack_from('<h', raw, 14)[0]
                                w_sp = struct.unpack_from('<h', raw, 16)[0]
                                w_water_flow = struct.unpack_from('<h', raw, 18)[0]
                                w_pump = struct.unpack_from('<h', raw, 20)[0]
                                w_reel = struct.unpack_from('<h', raw, 22)[0]

                                # SETEX Secom 777 analog temperature scaling:
                                # Raw word is 0..10000 (0..100.00% of 150.0 °C span).
                                # Scale factor: 150.0 / 100.0 = 1.5
                                pv = round((w_pv / 100.0) * 1.5, 2)
                                t2 = round((w_t2 / 100.0) * 1.5, 2) if w_t2 > 0 else 0.0

                                if w_sp_ramp > 0:
                                    sp = round((w_sp_ramp / 100.0) * 1.5, 2)
                                elif 0 < w_sp <= 150:
                                    sp = float(w_sp)
                                else:
                                    sp = 0.0

                                pump_val = float(w_pump) if 0 <= w_pump <= 100 else 85.0
                                reel_val = round(w_reel / 10.0, 1) if 0 <= w_reel <= 9990 else 240.0
                                pump = min(max(pump_val, 0.0), 100.0)
                                reel = min(max(reel_val, 0.0), 999.0)

                                if 10.0 <= pv <= 145.0:
                                    pts.append({
                                        "timestamp": dt_str,
                                        "temp_pv": pv,
                                        "temp_sp": sp,
                                        "temp_pt100_t2": t2,
                                        "pump_speed_percent": pump,
                                        "reel_speed_mpm": reel,
                                        "step_no": curr_step
                                    })
                    if pts:
                        return pts
            except Exception as ex:
                logger.warning(f"Btrieve PR parser warning: {ex}")

    @staticmethod
    def parse_pr_log_metadata_and_steps(
        log_data: bytes,
        recipe_steps: Optional[List[Dict[str, Any]]] = None,
        machine_no: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        Extracts complete batch intelligence from PR<batch>.LOG (identical on SECOM 777 & 797CE):
        - batch_info (evt 0, 257, 513, 1025): customer, fabric, color, order_no, program_code, program_name
        - step_actuals (evt 261): started_at, ended_at, actual_min per step
        - operator_timeline (evt 4, 7, 8, 261): pauses, manual overrides, step jumps/skips, call-off waits, alarms
        - batch_alarms (evt 4): structured alarm records with step_no & cleared_at
        - setpoint_overrides (evt 3 vs recipe_steps): temperature SP deviations from planned recipe SV
        - batch_summary (evt 9, 10, 13, 14 + counters): total water/steam/power, total waits/pauses/jumps
        - intervent_active (0 or 1): 1 if operator intervention is active or occurred recently
        """
        out_res: Dict[str, Any] = {
            "batch_info": {},
            "step_actuals": {},
            "operator_timeline": [],
            "batch_alarms": [],
            "setpoint_overrides": [],
            "batch_summary": {},
            "intervent_active": 0,
        }
        if not log_data or len(log_data) < 512 or len(log_data) % 512 != 0:
            return out_res

        recs_by_seq: Dict[int, bytes] = {}
        try:
            num_pages = len(log_data) // 512
            for page in range(1, num_pages):
                p = log_data[page * 512:(page + 1) * 512]
                if len(p) < 12:
                    continue
                n = struct.unpack_from("<H", p, 10)[0]
                if not (0 < n < 100):
                    continue
                for slot in range(n):
                    a = struct.unpack_from("<H", p, 510 - slot * 2)[0]
                    if a == 65535:
                        continue
                    start = a & 32767
                    end = None
                    for j in range(slot + 1, n + 1):
                        z = struct.unpack_from("<H", p, 510 - j * 2)[0]
                        if z != 65535:
                            end = z & 32767
                            break
                    if end is None or not (12 <= start < end <= 512 - 2 * (n + 1)):
                        continue
                    packed = p[start:end]
                    if a & 32768:
                        packed = packed[4:]
                    pos, out_b, repeat = 0, bytearray(), False
                    while pos + 2 <= len(packed):
                        cnt = struct.unpack_from("<H", packed, pos)[0]
                        pos += 2
                        need = 1 if repeat else cnt
                        if pos + need > len(packed):
                            break
                        val = packed[pos:pos + need]
                        out_b += val * cnt if repeat else val
                        pos += need
                        repeat = not repeat
                    if len(out_b) == 154:
                        seq = struct.unpack_from("<H", out_b, 0)[0]
                        recs_by_seq[seq] = bytes(out_b)
        except Exception as e:
            logger.debug(f"PR metadata decompress notice: {e}")
            return out_res

        def _ts(raw: bytes) -> Optional[datetime]:
            y, mo, d, h, mi, s = raw[4:10]
            yr = 1900 + y
            now_dt = datetime.now()
            if 2020 <= yr <= now_dt.year and 1 <= mo <= 12 and 1 <= d <= 31 and h < 24 and mi < 60 and s < 60:
                try:
                    cand = datetime(yr, mo, d, h, mi, s)
                    if cand > now_dt + timedelta(days=1):
                        return None
                    return cand
                except Exception:
                    return None
            return None

        def _txt(raw: bytes, start: int, end: int) -> str:
            if len(raw) < end:
                return ""
            return raw[start:end].split(b"\0", 1)[0].decode("cp1252", errors="ignore").strip()

        # Map planned SV per step if recipe_steps provided
        planned_sv_by_step: Dict[int, float] = {}
        for rs in (recipe_steps or []):
            sno = int(rs.get("no") or 0)
            sv = rs.get("sv")
            if sno > 0 and sv is not None:
                try:
                    fv = float(sv)
                    if fv > 0:
                        planned_sv_by_step[sno] = fv
                except Exception:
                    pass

        batch_info: Dict[str, Any] = {}
        step_events: List[Tuple[datetime, int]] = []
        operator_timeline: List[Dict[str, Any]] = []
        open_alarms: Dict[int, Dict[str, Any]] = {}
        batch_alarms: List[Dict[str, Any]] = []
        setpoint_overrides: List[Dict[str, Any]] = []
        # Track consecutive identical integer temp_sp (w10) per step to find each step's final stable plateau
        sp_streak_step: Optional[int] = None
        sp_streak_val: Optional[int] = None
        sp_streak_count: int = 0
        # step_no -> (ts, stable_sp_int) of the last stable plateau (>= 2 consecutive cyclic logs)
        step_final_sp_plateau: Dict[int, Tuple[datetime, int]] = {}

        prev_step: Optional[int] = None
        curr_step = 1
        last_mode: Optional[Tuple[int, int]] = None
        last_log_ts: Optional[datetime] = None
        last_intervent_ts: Optional[datetime] = None

        total_wait_sec = 0
        total_pauses = 0
        total_jumps = 0
        water_l = 0.0
        steam_kg = 0.0
        power_kwh = 0.0
        batch_ended = False

        mode_labels = {
            (2, 1): ("START_INIT", "Inisialisasi batch"),
            (3, 3): ("AUTO_RUN", "Mesin berjalan otomatis"),
            (4, 4): ("MODE_STOP_MANUAL", "Operator masuk mode Stop/Manual"),
            (5, 6): ("OPERATOR_PAUSE", "Operator Pause/Hold proses"),
            (3, 7): ("OPERATOR_RESUME", "Operator melanjutkan proses (Resume)"),
            (3, 5): ("BATCH_END", "Batch selesai"),
        }

        for seq in sorted(recs_by_seq.keys()):
            raw = recs_by_seq[seq]
            evt = struct.unpack_from("<H", raw, 2)[0]
            dt = _ts(raw)
            if dt:
                last_log_ts = dt

            if evt == 0 and dt and "started_at" not in batch_info:
                batch_info["started_at"] = dt.isoformat()
            elif evt == 257:
                p_code = _txt(raw, 10, 52)
                cust = _txt(raw, 52, 73)
                fab = _txt(raw, 73, 94)
                ord_no = _txt(raw, 94, 115)
                if p_code:
                    batch_info["program_code"] = p_code
                if cust:
                    batch_info["customer_name"] = cust
                if fab:
                    batch_info["fabric_type"] = fab
                if ord_no:
                    batch_info["order_no"] = ord_no
            elif evt == 513:
                color = _txt(raw, 10, 52)
                if color:
                    batch_info["color_name"] = color
            elif evt == 1025:
                pname = _txt(raw, 94, 130)
                if pname:
                    batch_info["program_name"] = pname
            elif evt == 258 and len(raw) >= 86:
                evt258_fields = (
                    ("weight_kg", 10, 2),
                    ("length_m", 14, 1),
                    ("liquor_ratio", 18, 2),
                    ("water_volume_l", 22, 1),
                    ("speed_set_mpm", 34, 1),
                    ("cycle_time_min", 50, 2),
                    ("nozzle", 54, 1),
                    ("main_pump_speed_pct", 58, 1),
                    ("res_moisture_pct", 62, 1),
                    ("soda_addition_l", 66, 1),
                    ("salt_addition_l", 70, 1),
                    ("dyestuff_addition_l", 74, 1),
                    ("water_addition_l", 78, 1),
                    ("fabric_width_cm", 82, 1),
                )
                for key, off, dec in evt258_fields:
                    val = struct.unpack_from("<f", raw, off)[0]
                    if math.isfinite(val) and -1e7 < val < 1e7:
                        batch_info[key] = round(val, dec)
            elif evt == 261 and dt and len(raw) >= 24:
                s_no = struct.unpack_from("<H", raw, 22)[0]
                if 1 <= s_no <= 250:
                    step_events.append((dt, s_no))
                    if prev_step is not None and s_no != prev_step:
                        if s_no < prev_step:
                            total_jumps += 1
                            last_intervent_ts = dt
                            operator_timeline.append({
                                "ts": dt.isoformat(),
                                "type": "STEP_JUMP_BACK",
                                "step_no": s_no,
                                "from_step": prev_step,
                                "to_step": s_no,
                                "detail": f"Loncat mundur Step {prev_step} -> Step {s_no}",
                            })
                        elif s_no > prev_step + 1:
                            total_jumps += 1
                            last_intervent_ts = dt
                            operator_timeline.append({
                                "ts": dt.isoformat(),
                                "type": "STEP_SKIP_FORWARD",
                                "step_no": s_no,
                                "from_step": prev_step,
                                "to_step": s_no,
                                "detail": f"Skip maju Step {prev_step} -> Step {s_no}",
                            })
                    prev_step = s_no
                    curr_step = s_no
            elif evt == 8 and dt and len(raw) >= 24:
                w0, w1, _, w3 = struct.unpack_from("<4H", raw, 10)
                step_evt = (w3 >> 8) or curr_step
                last_mode = (w0, w1)
                if (w0, w1) in ((4, 4), (5, 6)):
                    total_pauses += 1
                    last_intervent_ts = dt
                if (w0, w1) == (3, 5):
                    batch_ended = True
                if (w0, w1) in ((4, 4), (5, 6), (3, 7), (3, 5)):
                    m_type, m_desc = mode_labels.get((w0, w1), (f"MODE_{w0}_{w1}", f"Mode {w0}->{w1}"))
                    operator_timeline.append({
                        "ts": dt.isoformat(),
                        "type": m_type,
                        "step_no": step_evt,
                        "detail": m_desc,
                    })
            elif evt == 7 and dt and len(raw) >= 26:
                w0, func_id, _, w3 = struct.unpack_from("<4H", raw, 10)
                wait_sec = struct.unpack_from("<H", raw, 24)[0]
                step_evt = (w3 >> 8) or curr_step
                if w0 == 3 and wait_sec > 0:
                    total_wait_sec += wait_sec
                    operator_timeline.append({
                        "ts": dt.isoformat(),
                        "type": "CALL_OFF_WAIT",
                        "step_no": step_evt,
                        "func_id": func_id,
                        "wait_sec": wait_sec,
                        "detail": f"Konfirmasi Func {func_id} (tunggu {wait_sec} dtk)",
                    })
            elif evt == 4 and dt and len(raw) >= 24:
                state_a, code_a, _, w3 = struct.unpack_from("<4H", raw, 10)
                if code_a in (0, 65535):
                    continue
                step_evt = (w3 >> 8) or curr_step
                desc = SetexFolderReader.resolve_alarm_text(code_a, machine_no)
                if state_a == 1:
                    if code_a in open_alarms:
                        continue
                    rec_a = {
                        "alarm_timestamp": dt.isoformat(),
                        "alarm_code": str(code_a),
                        "alarm_text": desc,
                        "step_no": step_evt,
                        "severity": "CRITICAL" if code_a in (1, 2, 5) else "WARNING",
                        "cleared_at": None,
                    }
                    open_alarms[code_a] = rec_a
                    batch_alarms.append(rec_a)
                    operator_timeline.append({
                        "ts": dt.isoformat(),
                        "type": "ALARM_ACTIVE",
                        "step_no": step_evt,
                        "code": code_a,
                        "detail": f"Alarm #{code_a}: {desc}",
                    })
                elif state_a == 3 and code_a in open_alarms:
                    open_alarms[code_a]["cleared_at"] = dt.isoformat()
                    del open_alarms[code_a]
            elif evt == 3 and dt and len(raw) >= 20 and planned_sv_by_step:
                # Offset 10 (w10) is actual Temp Setpoint (raw 0..10000 => 0..150°C).
                # Offset 16 (w16) is Main Pump Speed (%), NOT temperature setpoint.
                w_sp_raw = struct.unpack_from("<h", raw, 10)[0]
                actual_sp = int(round((w_sp_raw * 150.0) / 10000.0)) if 0 < w_sp_raw <= 10500 else 0
                if actual_sp > 0:
                    if sp_streak_step == curr_step and sp_streak_val == actual_sp:
                        sp_streak_count += 1
                    else:
                        sp_streak_step = curr_step
                        sp_streak_val = actual_sp
                        sp_streak_count = 1
                    if sp_streak_count >= 2:
                        step_final_sp_plateau[curr_step] = (dt, actual_sp)
                else:
                    sp_streak_step = curr_step
                    sp_streak_val = None
                    sp_streak_count = 0
            elif evt == 10 and len(raw) >= 22:
                # Batch end consumption totals (water_l, steam_kg, power_kwh)
                w_water = struct.unpack_from("<I", raw, 10)[0]
                w_steam = struct.unpack_from("<I", raw, 14)[0]
                w_power = struct.unpack_from("<I", raw, 18)[0]
                if 0 < w_water < 10_000_000:
                    water_l = float(w_water)
                if 0 < w_steam < 10_000_000:
                    steam_kg = float(w_steam)
                if 0 < w_power < 1_000_000:
                    power_kwh = float(w_power)

        # Auto-close any alarms still open when the batch has already ended
        if batch_ended and open_alarms and last_log_ts is not None:
            close_iso = last_log_ts.isoformat()
            for rec_a in open_alarms.values():
                if not rec_a.get("cleared_at"):
                    rec_a["cleared_at"] = close_iso
            open_alarms.clear()

        # Compare each step's final stable temperature plateau (w10) against planned recipe SV
        for s_no_p, (dt_p, final_sp) in sorted(step_final_sp_plateau.items()):
            planned_sv = planned_sv_by_step.get(s_no_p)
            planned_int = int(round(planned_sv)) if planned_sv else 0
            if planned_int > 0 and abs(final_sp - planned_int) >= 2:
                if last_intervent_ts is None or dt_p > last_intervent_ts:
                    last_intervent_ts = dt_p
                ov = {
                    "ts": dt_p.isoformat(),
                    "type": "SETPOINT_OVERRIDE",
                    "step_no": s_no_p,
                    "parameter_name": "Target Temperature",
                    "unit": "°C",
                    "value_before": planned_int,
                    "value_after": final_sp,
                    "delta": final_sp - planned_int,
                    "detail": f"Setpoint suhu Step {s_no_p} berubah {planned_int}°C -> {final_sp}°C",
                }
                setpoint_overrides.append(ov)
                operator_timeline.append(ov)

        # Compute per-step actual duration from sequential evt=261 transitions
        step_actuals: Dict[int, Dict[str, Any]] = {}
        if step_events:
            spans: List[Tuple[int, datetime, Optional[datetime]]] = []
            for dt, s_no in step_events:
                if not spans or spans[-1][0] != s_no:
                    if spans:
                        prev_s, prev_start, _ = spans[-1]
                        spans[-1] = (prev_s, prev_start, dt)
                    spans.append((s_no, dt, None))
            for s_no, s_start, s_end in spans:
                entry = step_actuals.setdefault(s_no, {
                    "started_at": s_start.isoformat(),
                    "ended_at": None,
                    "actual_min": 0.0,
                    "run_count": 0,
                    "repeat_count": 0,
                    "runs": [],
                })
                entry["run_count"] += 1
                entry["repeat_count"] = max(0, entry["run_count"] - 1)
                dur_min = 0.0
                if s_end is not None:
                    dur_min = max(0.0, (s_end - s_start).total_seconds() / 60.0)
                    entry["actual_min"] = round(entry["actual_min"] + dur_min, 1)
                    entry["ended_at"] = s_end.isoformat()
                entry["runs"].append({
                    "run": entry["run_count"],
                    "started_at": s_start.isoformat(),
                    "ended_at": s_end.isoformat() if s_end is not None else None,
                    "actual_min": round(dur_min, 1),
                })

        # Determine HMI.INTERVENT_ST (1 if currently paused/manual or intervention occurred within last 5 min of log)
        intervent_active = 0
        if last_mode in ((4, 4), (5, 6)):
            intervent_active = 1
        elif last_intervent_ts and last_log_ts and (last_log_ts - last_intervent_ts).total_seconds() <= 300:
            intervent_active = 1

        # Deduplicate timeline, alarms, and overrides before capping
        dedup_timeline: List[Dict[str, Any]] = []
        seen_tl = set()
        for ev in operator_timeline:
            k = (
                ev.get("ts"),
                ev.get("type"),
                ev.get("step_no"),
                ev.get("code"),
                ev.get("func_id"),
                ev.get("from_step"),
                ev.get("to_step"),
                ev.get("parameter_name"),
            )
            if k not in seen_tl:
                seen_tl.add(k)
                dedup_timeline.append(ev)

        dedup_alarms: List[Dict[str, Any]] = []
        seen_al = set()
        for al in batch_alarms:
            k = (al.get("alarm_timestamp"), str(al.get("alarm_code") or ""))
            if k not in seen_al:
                seen_al.add(k)
                dedup_alarms.append(al)

        dedup_overrides: List[Dict[str, Any]] = []
        seen_ov = set()
        for ov in setpoint_overrides:
            k = (ov.get("ts"), ov.get("step_no"), ov.get("value_after"))
            if k not in seen_ov:
                seen_ov.add(k)
                dedup_overrides.append(ov)

        batch_summary = {
            "total_wait_sec": total_wait_sec,
            "total_pauses": total_pauses,
            "total_jumps": total_jumps,
            "total_alarms": len(dedup_alarms),
            "total_overrides": len(dedup_overrides),
            "water_l": water_l,
            "steam_kg": steam_kg,
            "power_kwh": power_kwh,
            "batch_ended": batch_ended,
        }

        if "started_at" not in batch_info and step_events:
            batch_info["started_at"] = min(dt for dt, _ in step_events).isoformat()

        out_res["batch_info"] = batch_info
        out_res["step_actuals"] = step_actuals
        out_res["operator_timeline"] = dedup_timeline[-200:]
        out_res["batch_alarms"] = dedup_alarms[-100:]
        out_res["setpoint_overrides"] = dedup_overrides[-50:]
        out_res["batch_summary"] = batch_summary
        out_res["intervent_active"] = intervent_active
        return out_res

        telemetry = []
        total_len = len(log_data)
        
        curr_year = datetime.now().year
        # Scan for SETEX timestamp markers: year offset 120..127 (2020..curr_year)
        idx = 0
        while idx < total_len - 18:
            y, mon, d, hh, mm, ss = log_data[idx:idx+6]
            year = 1900 + y
            if 120 <= y and year <= curr_year and 1 <= mon <= 12 and 1 <= d <= 31 and hh < 24 and mm < 60 and ss < 60:
                chunk = log_data[idx+6:idx+20]
                if len(chunk) >= 14:
                    step = struct.unpack_from("<H", chunk, 0)[0]
                    s1, s2, s3, s4 = struct.unpack_from("<4H", chunk, 2)
                    w_aux = struct.unpack_from("<H", chunk, 12)[0] if len(chunk) >= 14 else 0

                    # Check if s1 represents temperature in range 1500..15000 (15.0..150.0 C)
                    if 1500 <= s1 <= 15000:
                        dt_str = f"{year:04d}-{mon:02d}-{d:02d} {hh:02d}:{mm:02d}:{ss:02d}"
                        pv = round(s1 / 100.0, 2)
                        t2 = round(s2 / 100.0, 2)
                        sp = float(s3) if 0 <= s3 <= 150 else 90.0
                        reel = round(s4 / 100.0, 1) if s4 > 0 else 240.0
                        pump = round(w_aux / 100.0, 1) if 1000 <= w_aux <= 10000 else 85.0

                        step_val = 1
                        if 1 <= step <= 99:
                            step_val = step
                        elif idx >= 84:
                            cand_step = struct.unpack_from("<H", log_data, idx - 84)[0]
                            if 1 <= cand_step <= 200:
                                step_val = cand_step

                        telemetry.append({
                            "timestamp": dt_str,
                            "temp_pv": pv,
                            "temp_sp": sp,
                            "temp_pt100_t2": t2,
                            "pump_speed_percent": pump,
                            "reel_speed_mpm": reel,
                            "step_no": step_val
                        })
                        idx += 18
                        continue
            idx += 1

        # Deduplicate and sort
        seen = set()
        unique = []
        for p in telemetry:
            if p["timestamp"] not in seen:
                seen.add(p["timestamp"])
                unique.append(p)

        unique.sort(key=lambda x: x["timestamp"])
        return unique

    @staticmethod
    def parse_step_timings_from_pr_bytes(log_data: bytes) -> Dict[int, Dict[str, Optional[str]]]:
        """
        Extracts ground-truth step start and stop timestamps directly from SETEX PR*.LOG
        Event 261 (0x0105):
          words[0] == 1 -> Start Step
          words[0] == 2 -> Stop Step
          words[6]      -> Step Number
        """
        if not log_data or len(log_data) < 512 or len(log_data) % 512 != 0:
            return {}

        try:
            page_size = 512
            num_pages = len(log_data) // page_size
            recs_by_seq = {}
            for page in range(1, num_pages):
                p_chunk = log_data[page * 512:(page + 1) * 512]
                if len(p_chunk) < 12:
                    continue
                n = struct.unpack_from('<H', p_chunk, 10)[0]
                if not (0 < n < 100):
                    continue
                for slot in range(n):
                    a = struct.unpack_from('<H', p_chunk, 510 - slot * 2)[0]
                    if a == 65535:
                        continue
                    start = a & 32767
                    end = None
                    for j in range(slot + 1, n + 1):
                        z = struct.unpack_from('<H', p_chunk, 510 - j * 2)[0]
                        if z != 65535:
                            end = z & 32767
                            break
                    if end is None or not (12 <= start < end <= 512 - 2 * (n + 1)):
                        continue
                    packed = p_chunk[start:end]
                    if a & 32768:
                        packed = packed[4:]
                    pos, out, repeat = 0, bytearray(), False
                    while pos + 2 <= len(packed):
                        cnt = struct.unpack_from('<H', packed, pos)[0]
                        pos += 2
                        need = 1 if repeat else cnt
                        if pos + need > len(packed):
                            break
                        val = packed[pos:pos + need]
                        out += val * cnt if repeat else val
                        pos += need
                        repeat = not repeat
                    if len(out) == 154:
                        seq = struct.unpack_from('<H', out, 0)[0]
                        recs_by_seq[seq] = bytes(out)

            step_timings = {}
            for seq in sorted(recs_by_seq.keys()):
                raw = recs_by_seq[seq]
                evt = struct.unpack_from('<H', raw, 2)[0]
                if (evt & 0xFF) == 5 and len(raw) >= 24:
                    action = struct.unpack_from('<H', raw, 10)[0]
                    step_cand = struct.unpack_from('<H', raw, 22)[0]
                    y, mo, day, h, m, s = raw[4:10]
                    year = 1900 + y
                    now_dt = datetime.now()
                    if 2020 <= year <= now_dt.year and 1 <= step_cand <= 250 and 1 <= mo <= 12 and 1 <= day <= 31 and h < 24 and m < 60 and s < 60:
                        try:
                            cand_dt = datetime(year, mo, day, h, m, s)
                        except ValueError:
                            continue
                        if cand_dt > now_dt + timedelta(days=1):
                            continue
                        dt_str = f"{year:04d}-{mo:02d}-{day:02d} {h:02d}:{m:02d}:{s:02d}"
                        if step_cand not in step_timings:
                            step_timings[step_cand] = {"start": None, "end": None}
                        if action == 1 and not step_timings[step_cand]["start"]:
                            step_timings[step_cand]["start"] = dt_str
                        elif action == 2:
                            step_timings[step_cand]["end"] = dt_str

            return step_timings
        except Exception as ex:
            logger.warning(f"Error parsing step timings from PR bytes: {ex}")
            return {}

    @staticmethod
    def read_cyclic_log_file(filepath: str) -> List[Dict[str, Any]]:
        """Parses local .LOG file telemetry."""
        if not os.path.exists(filepath):
            return []
        try:
            with open(filepath, "rb") as f:
                log_data = f.read()
            return SetexFolderReader.parse_cyclic_log_bytes(log_data)
        except Exception:
            return []

    @staticmethod
    def read_cyclic_log_from_ftp(ip: str, ftp_port: int, batch_no: str) -> List[Dict[str, Any]]:
        """Downloads and parses active batch PR<batch>.LOG directly from controller FTP."""
        if not ip or not batch_no:
            return []

        is_797 = (ip.strip() in ("192.168.1.95", "172.16.120.101", "172.16.120.102", "172.16.120.103", "172.16.120.104", "172.16.120.105", "172.16.120.106", "172.16.120.107", "172.16.120.108", "172.16.120.109", "172.16.120.110", "172.16.120.111", "172.16.120.112", "172.16.120.151", "172.16.120.152", "172.16.120.153", "172.16.120.154", "172.16.130.103"))

        flashdisk_batch_logs = [
            f"/Flashdisk/SC797CE/BATCH/{batch_no}/PR{batch_no}.LOG",
            f"/Flashdisk/sc797ce/BATCH/{batch_no}/pr{batch_no}.log",
            f"\\Flashdisk\\SC797CE\\BATCH\\{batch_no}\\PR{batch_no}.LOG",
            f"/Flashdisk/SC797CE/BATCH/PR{batch_no}.LOG",
            f"/Flashdisk/BATCH/{batch_no}/PR{batch_no}.LOG",
            f"/Flashdisk/SC797CE/STATUS/PR{batch_no}.LOG",
            f"PR{batch_no}.LOG"
        ]

        storage_batch_logs = [
            f"/Storage/sc777ce/BATCH/{batch_no}/PR{batch_no}.LOG",
            f"/Storage/sc777ce/BATCH/{batch_no}/pr{batch_no}.log",
            f"\\Storage\\SC777CE\\BATCH\\{batch_no}\\PR{batch_no}.LOG",
            f"Storage/sc777ce/BATCH/{batch_no}/PR{batch_no}.LOG",
            f"/Storage/sc777ce/BATCH/PR{batch_no}.LOG",
            f"/BATCH/{batch_no}/PR{batch_no}.LOG",
            f"/Network/F/OT/MACHINES/A001/BATCHES/PR{batch_no}.LOG",
            f"PR{batch_no}.LOG"
        ]

        paths = (flashdisk_batch_logs + storage_batch_logs) if is_797 else (storage_batch_logs + flashdisk_batch_logs)

        data = None
        for p in paths:
            data = SetexFolderReader.read_file_from_ftp(ip, ftp_port, p)
            if data:
                break

        if not data:
            return []

        return SetexFolderReader.parse_cyclic_log_bytes(data)

    @staticmethod
    def find_all_log_files(base_paths: List[str]) -> List[str]:
        """Finds all readable .LOG files in configured directories without writing."""
        found = []
        for p in base_paths:
            if not os.path.exists(p):
                continue
            for root, _, files in os.walk(p):
                for f in files:
                    if f.upper().endswith(".LOG") and not f.upper().startswith("EVENT") and not f.upper().startswith("ALARM"):
                        found.append(os.path.join(root, f))
        return found

    _PRG_STEPS_CACHE: Dict[str, Dict[str, Any]] = {}
    _FUNCTION_CATALOG: Optional[Dict[str, Any]] = None
    _PARAMETERS_CATALOG: Optional[Dict[str, Any]] = None
    _RESOURCES_CATALOG: Optional[Dict[str, Any]] = None
    _CHOICES_CATALOG: Optional[Dict[str, Any]] = None

    FALLBACK_FUNCTION_NAMES: Dict[int, str] = {
        1: "Program Start",
        2: "Fill",
        5: "Addition End",
        30: "Runtime",
        31: "Inject AT2",
        61: "Drain",
        71: "Drain Percent",
        85: "Dosing",
        86: "Dosing Chemical",
        106: "Call-Off Operator",
        121: "Holding",
        122: "Unload",
        126: "Check",
        127: "Check pH",
        131: "Cooling",
        141: "Temperature Control",
        144: "Runtime",
        227: "Dosing AT1",
        228: "Dosing AT2",
        237: "Inject AT1",
        238: "Inject AT2",
        241: "Rinsing / Cooling",
        261: "Load",
        401: "Pump Set Value",
        404: "Dye Liquor Pump",
        668: "Filling AT2 Level",
        678: "Fill ST1 Quantity",
        708: "Machine -> ST1",
        709: "Rinse Nozzle",
        710: "Rinse Time Mode",
        712: "Material Flow",
        713: "Fill Level",
        714: "Washing",
        715: "Dosing AT2->AT1",
        716: "ST -> Machine",
        717: "Filling AT1 Level",
        720: "Fill Level ST",
        747: "Rinsing / Cooling",
        938: "Dosing Progression 1",
        939: "Dosing Progression 2",
    }

    @classmethod
    def get_fallback_function_name(cls, func_id: int) -> str:
        """Returns localized function name from catalog or built-in standard SETEX function names."""
        catalog = cls.get_function_catalog()
        if str(func_id) in catalog:
            return catalog[str(func_id)].get("name") or cls.FALLBACK_FUNCTION_NAMES.get(func_id, f"Func {func_id}")
        return cls.FALLBACK_FUNCTION_NAMES.get(func_id, f"Func {func_id}")

    @classmethod
    def invalidate_recipe_cache(cls, batch_no: Optional[str] = None, prog_no: Optional[int] = None):
        """Invalidates in-memory recipe steps cache for a batch, program, or entirely."""
        if not batch_no and not prog_no:
            cls._PRG_STEPS_CACHE.clear()
            _FTP_BUNDLE_CACHE.clear()
            logger.info("Cleared all PRG steps and FTP bundle caches.")
            return

        keys_to_del = []
        for k in list(cls._PRG_STEPS_CACHE.keys()):
            if batch_no and str(batch_no) in k:
                keys_to_del.append(k)
            elif prog_no and str(prog_no) in k:
                keys_to_del.append(k)

        for k in keys_to_del:
            cls._PRG_STEPS_CACHE.pop(k, None)

        for k in list(_FTP_BUNDLE_CACHE.keys()):
            _FTP_BUNDLE_CACHE.pop(k, None)

        if keys_to_del:
            logger.info(f"Invalidated recipe cache keys: {keys_to_del}")

    @classmethod
    def get_function_catalog(cls) -> Dict[str, Any]:
        """Loads typeconf_functions.json catalog if available, or uses built-in standard SETEX function names."""
        if cls._FUNCTION_CATALOG is not None:
            return cls._FUNCTION_CATALOG

        catalog = {}
        candidate_paths = [
            os.path.join(os.path.dirname(__file__), "..", "data", "typeconf_functions.json"),
            os.path.join(os.path.dirname(__file__), "..", "..", "data", "typeconf_functions.json"),
            os.path.join(os.path.dirname(__file__), "..", "..", "open_orgatex", "backend", "data", "typeconf_functions.json"),
            "/app/WORKSPACE_PROGRAM_MESIN/MESIN_10B/02_CONFIG_SIAP_PAKAI/typeconf_functions.json",
            os.path.join(os.path.dirname(__file__), "..", "..", "WORKSPACE_PROGRAM_MESIN", "MESIN_10B", "02_CONFIG_SIAP_PAKAI", "typeconf_functions.json"),
            "/app/open_orgatex/backend/data/typeconf_functions.json",
            "./data/typeconf_functions.json",
            "typeconf_functions.json"
        ]
        for cp in candidate_paths:
            if os.path.exists(cp):
                try:
                    with open(cp, "r", encoding="utf-8") as f:
                        data = json.load(f)
                        catalog = data.get("functions", {})
                        cls._PARAMETERS_CATALOG = data.get("parameters", {})
                        cls._RESOURCES_CATALOG = data.get("resources", {})
                        cls._CHOICES_CATALOG = data.get("text_choices", {})
                        logger.info(f"Loaded SETEX function catalog ({len(catalog)} functions, {len(cls._PARAMETERS_CATALOG or {})} params) from {cp}")
                        break
                except Exception as e:
                    logger.warning(f"Failed to load function catalog from {cp}: {e}")

        cls._FUNCTION_CATALOG = catalog
        return cls._FUNCTION_CATALOG

    @classmethod
    def format_step_param(cls, func_id: int, param_idx: int, val: Optional[float], max_params: int = 6, func_meta: Optional[Dict[str, Any]] = None) -> Tuple[str, str, str]:
        """
        Formats SETEX Secom float parameter into human-readable representation with engineering units.
        Returns: (formatted_value, param_name, unit)
        """
        if val is None or param_idx >= max_params:
            return ("", f"P{param_idx+1}", "")

        # 1. Try resolving using schema definitions from typeconf_functions.json
        if cls._PARAMETERS_CATALOG is None:
            cls.get_function_catalog()

        p_name = f"P{param_idx+1}"
        p_unit = ""
        formatted = ""

        if func_meta and "parameters" in func_meta:
            f_params = func_meta.get("parameters", [])
            if param_idx < len(f_params):
                def_id = str(f_params[param_idx].get("definition_id"))
                p_def = (cls._PARAMETERS_CATALOG or {}).get(def_id)
                if p_def:
                    p_name = p_def.get("name", p_name)
                    p_unit = p_def.get("unit", "")

                    # Check text choice (mode 16)
                    scale = p_def.get("scale", {})
                    scale2 = p_def.get("scale2", {})
                    if scale.get("mode") == 16 and cls._CHOICES_CATALOG:
                        grp = str(scale2.get("text_group", 0))
                        grp_choices = cls._CHOICES_CATALOG.get(grp, [])
                        for ch in grp_choices:
                            if abs(ch.get("value", -9999) - val) < 0.01:
                                formatted = ch.get("text", "")
                                break

        if not formatted:
            # Domain-specific standard SETEX conventions
            if func_id in (141, 121, 145, 146):  # Temperature Control / Hold / Heat / Cool
                if param_idx == 0:
                    formatted = f"{val:.1f} °C" if val > 0 else f"{int(val)} °C"
                    p_name = p_name if p_name != f"P{param_idx+1}" else "Target Suhu"
                    p_unit = "°C"
                elif param_idx == 1:
                    formatted = f"{val:.1f} °C/min"
                    p_name = p_name if p_name != f"P{param_idx+1}" else "Laju Gradien"
                    p_unit = "°C/min"
                elif param_idx == 2:
                    formatted = f"{int(val)} min" if val > 0 else "0 min"
                    p_name = p_name if p_name != f"P{param_idx+1}" else "Waktu Tahan"
                    p_unit = "min"
            elif func_id in (241, 747, 131):  # Rinsing / Cooling
                if param_idx == 0:
                    formatted = f"{val:.1f} °C" if val > 0 else f"{int(val)} °C"
                    p_name = p_name if p_name != f"P{param_idx+1}" else "Suhu Akhir"
                    p_unit = "°C"
                elif param_idx == 1:
                    formatted = f"{val:.1f} °C/min"
                    p_name = p_name if p_name != f"P{param_idx+1}" else "Laju Pendinginan"
                    p_unit = "°C/min"
                elif param_idx == 2:
                    formatted = f"{int(val)} min" if val > 0 else "0 min"
                    p_name = p_name if p_name != f"P{param_idx+1}" else "Waktu Bilas"
                    p_unit = "min"
            elif func_id == 404:  # Dye Liquor Pump
                if param_idx == 0:
                    formatted = f"{int(val)} %"
                    p_name = "Variojet / Min Speed"
                    p_unit = "%"
                elif param_idx == 1:
                    formatted = f"{int(val)} %"
                    p_name = "Kecepatan Pompa"
                    p_unit = "%"
            elif func_id in (411, 712):  # Material Flow / Winch
                if param_idx == 0:
                    formatted = "Off" if val == 0 else "On" if val == 1 else "Auto"
                    p_name = "Mode Putaran"
                elif param_idx == 1:
                    formatted = f"{int(val)} m/min"
                    p_name = "Kecepatan Kain"
                    p_unit = "m/min"
            elif func_id in (713, 717, 718, 720, 668, 678, 679):  # Filling / Level
                if param_idx == 0:
                    formatted = "Air Dingin" if val == 0 else "Air Panas" if val == 1 else f"{int(val)}"
                    p_name = p_name if p_name != f"P{param_idx+1}" else "Jenis Air / Valve"
                elif param_idx == 1:
                    formatted = f"{int(val)}"
                    p_name = p_name if p_name != f"P{param_idx+1}" else "Mixer / Tangki"
                elif param_idx == 2:
                    formatted = f"{int(val)} %" if val <= 100 else f"{val:.1f} °C"
                    p_name = p_name if p_name != f"P{param_idx+1}" else "Level / Suhu"
                    p_unit = "%" if val <= 100 else "°C"
                elif param_idx == 3:
                    formatted = f"{int(val)} L"
                    p_name = p_name if p_name != f"P{param_idx+1}" else "Volume Air"
                    p_unit = "L"
                elif param_idx == 4:
                    formatted = f"{int(val)} min"
                    p_name = p_name if p_name != f"P{param_idx+1}" else "Waktu Larut"
                    p_unit = "min"
            elif func_id in (85, 86, 227, 228, 938, 939):  # Dosing Progression / Chemicals
                if param_idx == 0:
                    formatted = f"{val:.1f} °C" if val > 20 else f"{int(val)} %"
                    p_name = p_name if p_name != f"P{param_idx+1}" else "Suhu / Kurva"
                elif param_idx == 1:
                    formatted = f"{val:.1f} °C/min" if val > 0 else f"{int(val)}"
                    p_name = p_name if p_name != f"P{param_idx+1}" else "Gradien / Tangki"
                elif param_idx == 2:
                    formatted = f"{int(val)} %" if val > 0 else "0 %"
                    p_name = p_name if p_name != f"P{param_idx+1}" else "Kurva Dosing"
                    p_unit = "%"
                elif param_idx == 3:
                    formatted = f"{int(val)}"
                    p_name = p_name if p_name != f"P{param_idx+1}" else "No. Persiapan"
                elif param_idx == 4:
                    formatted = f"{int(val)} min"
                    p_name = p_name if p_name != f"P{param_idx+1}" else "Waktu Dosing"
                    p_unit = "min"
            elif func_id in (61, 71):  # Drain Percent
                if param_idx == 0:
                    formatted = f"{int(val)} %"
                    p_name = "Level Pembuangan"
                    p_unit = "%"
                elif param_idx == 1:
                    formatted = f"{int(val)}"
                    p_name = "Katup Pembuangan"
                elif param_idx == 2:
                    formatted = f"{int(val)} min"
                    p_name = "Waktu Sisa"
                    p_unit = "min"
            elif func_id in (30, 144):  # Runtime / Circulation
                if param_idx == 0:
                    formatted = f"{int(val)} min"
                    p_name = "Waktu Proses"
                    p_unit = "min"

        if not formatted:
            if abs(val - round(val)) < 0.01:
                formatted = f"{int(round(val))}" if val != 0 else "0"
            else:
                formatted = f"{val:.1f}"
            if p_unit:
                formatted = f"{formatted} {p_unit}"

        return (formatted, p_name, p_unit)

    _MACHINE_CATALOG_CACHE: Dict[str, Dict[str, Any]] = {}
    _MACHINE_ALARM_CACHE: Dict[str, Dict[int, str]] = {}

    @classmethod
    def load_machine_alarm_map(cls, machine_no: Optional[str]) -> Dict[int, str]:
        """Loads per-machine alarm & Stop Reason labels from conftext_aligned.json + typeconf_alarms.json."""
        if not machine_no:
            return {}
        key = str(machine_no).strip().upper()
        if key in cls._MACHINE_ALARM_CACHE:
            return cls._MACHINE_ALARM_CACHE[key]

        base_dirs = [
            os.path.join("/app/WORKSPACE_PROGRAM_MESIN", f"MESIN_{key}", "02_CONFIG_SIAP_PAKAI"),
            os.path.join("WORKSPACE_PROGRAM_MESIN", f"MESIN_{key}", "02_CONFIG_SIAP_PAKAI"),
            os.path.join(os.path.dirname(__file__), "..", "..", "WORKSPACE_PROGRAM_MESIN", f"MESIN_{key}", "02_CONFIG_SIAP_PAKAI"),
        ]
        alarm_map: Dict[int, str] = {}

        # 1. Baseline system alarms from conftext_aligned.json (Cat_8_Grp_0)
        for d in base_dirs:
            p = os.path.join(d, "conftext_aligned.json")
            if not os.path.exists(p):
                continue
            try:
                with open(p, "r", encoding="utf-8") as f:
                    data = json.load(f)
                entries = data.get("Cat_8_Grp_0") or []
                grouped: Dict[int, Dict[int, str]] = {}
                for row in entries:
                    try:
                        item_id = int(row.get("item") or 0)
                        t_type = int(row.get("type") or 0)
                    except (TypeError, ValueError):
                        continue
                    if item_id <= 0:
                        continue
                    txt = str(row.get("en") or "").strip() or str(row.get("de") or "").strip()
                    if txt:
                        grouped.setdefault(item_id, {})[t_type] = txt
                for item_id, parts in grouped.items():
                    title = parts.get(0, "")
                    detail_parts = [parts[k] for k in sorted(parts.keys()) if k != 0 and parts[k]]
                    detail = " ".join(detail_parts).strip()
                    if title and detail and detail.lower() != title.lower():
                        alarm_map[item_id] = f"{title} ({detail})"
                    else:
                        alarm_map[item_id] = title or detail
                break
            except Exception as e:
                logger.warning(f"Failed loading conftext_aligned.json for {key}: {e}")

        # 2. Machine-specific PLC alarms (1..499) & Stop Reasons (500..599) from typeconf_alarms.json (overrides CONFTEXT)
        for d in base_dirs:
            p_tc = os.path.join(d, "typeconf_alarms.json")
            if not os.path.exists(p_tc):
                continue
            try:
                with open(p_tc, "r", encoding="utf-8") as f:
                    tc_data = json.load(f)
                for k_id, a in (tc_data.get("alarms") or {}).items():
                    try:
                        item_id = int(a.get("alarm_code", k_id))
                    except (TypeError, ValueError):
                        continue
                    title = str(a.get("title") or a.get("title_local") or "").strip()
                    detail = str(a.get("detail") or a.get("detail_local") or "").strip()
                    if not title and not detail:
                        continue
                    if title and detail and detail.lower() != title.lower():
                        alarm_map[item_id] = f"{title} ({detail})"
                    else:
                        alarm_map[item_id] = title or detail
                break
            except Exception as e:
                logger.warning(f"Failed loading typeconf_alarms.json for {key}: {e}")

        cls._MACHINE_ALARM_CACHE[key] = alarm_map
        return alarm_map

    @classmethod
    def resolve_alarm_text(cls, code: int, machine_no: Optional[str] = None) -> str:
        """Resolves alarm text from machine-specific CONFTEXT (Cat_8_Grp_0), falling back to ALARM_DEFINITIONS."""
        if machine_no:
            m_map = cls.load_machine_alarm_map(machine_no)
            if code in m_map and m_map[code]:
                return m_map[code]
        return ALARM_DEFINITIONS.get(code, f"Alarm Code #{code}")

    @classmethod
    def load_machine_catalog(cls, machine_no: Optional[str]) -> Optional[Dict[str, Any]]:
        """Loads per-machine typeconf_functions.json from WORKSPACE_PROGRAM_MESIN/MESIN_<id>/02_CONFIG_SIAP_PAKAI."""
        if not machine_no:
            return None
        key = str(machine_no).strip().upper()
        if key in cls._MACHINE_CATALOG_CACHE:
            return cls._MACHINE_CATALOG_CACHE[key]

        candidates = [
            os.path.join("/app/WORKSPACE_PROGRAM_MESIN", f"MESIN_{key}", "02_CONFIG_SIAP_PAKAI", "typeconf_functions.json"),
            os.path.join("WORKSPACE_PROGRAM_MESIN", f"MESIN_{key}", "02_CONFIG_SIAP_PAKAI", "typeconf_functions.json"),
            os.path.join(os.path.dirname(__file__), "..", "..", "WORKSPACE_PROGRAM_MESIN", f"MESIN_{key}", "02_CONFIG_SIAP_PAKAI", "typeconf_functions.json"),
        ]
        for p in candidates:
            if os.path.exists(p):
                try:
                    with open(p, "r", encoding="utf-8") as f:
                        data = json.load(f)
                        cls._MACHINE_CATALOG_CACHE[key] = data
                        return data
                except Exception as e:
                    logger.warning(f"Failed loading per-machine typeconf_functions.json for {key}: {e}")
        cls._MACHINE_CATALOG_CACHE[key] = {}
        return None

    @classmethod
    def parse_prg_steps(cls, prg_bytes: bytes, function_catalog: Optional[Dict[str, Any]] = None, machine_no: Optional[str] = None) -> List[Dict[str, Any]]:
        """
        Parses a SETEX Secom .PRG binary recipe to extract every defined step (1..N),
        comments/remarks (Slot 0), all sub-lines (1..16), all 6 parameters (with names and units),
        and timing target setpoints (set_time, hold_time, protect_time).
        """
        if not prg_bytes or len(prg_bytes) < 384:
            return []

        if cls._PARAMETERS_CATALOG is None:
            cls.get_function_catalog()

        m_data = cls.load_machine_catalog(machine_no) if machine_no else None
        catalog = function_catalog or (m_data.get("functions") if m_data else None) or cls._FUNCTION_CATALOG or {}
        res_catalog = (m_data.get("resources") if m_data else None) or cls._RESOURCES_CATALOG or {}

        # Read step count from header (offset 33)
        hdr_count = struct.unpack_from("<H", prg_bytes, 33)[0] if len(prg_bytes) >= 384 else 0
        total_steps = hdr_count if (hdr_count and 1 <= hdr_count <= 250) else 250

        # Group 65-byte records by step number
        records_by_step: Dict[int, List[Tuple[int, bytes]]] = {}
        for off in range(384, len(prg_bytes), 65):
            raw = prg_bytes[off:off + 65]
            if len(raw) < 65:
                break
            step_no = struct.unpack_from("<H", raw, 0)[0]
            slot = raw[2]
            if 1 <= step_no <= total_steps:
                records_by_step.setdefault(step_no, []).append((slot, raw))

        steps = []
        for step_no in sorted(records_by_step.keys()):
            step_records = records_by_step[step_no]

            # Slot 0: Step comment / operator note
            step_comment = ""
            for slot, raw in step_records:
                if slot == 0:
                    step_comment = raw[3:].split(b"\0", 1)[0].decode("cp1252", errors="ignore").strip()
                    break

            lines = []
            main_func_id = 0
            main_func_name = f"Step #{step_no}"
            main_type = "PROCESS"
            main_set_time = 0
            main_hold_time = 0
            main_protect_time = 0
            main_operator_txt = 0
            main_params = []

            # Slots 1..16: Execution functions
            for slot, rec in sorted([r for r in step_records if r[0] > 0], key=lambda x: x[0]):
                line_no = slot
                func_id = struct.unpack_from("<H", rec, 4)[0]
                if line_no > 1 and func_id in (0, 2):
                    continue

                func_meta = catalog.get(str(func_id), {})
                base_name = func_meta.get("name") or cls.FALLBACK_FUNCTION_NAMES.get(func_id) or f"Func {func_id}"

                if "prpgression" in base_name.lower():
                    base_name = base_name.replace("Prpgression", "Progression").replace("prpgression", "progression")

                display_name = base_name if line_no == 1 else f"- {base_name}"
                res_info = res_catalog.get(str(line_no), {})
                res_name = res_info.get("name") or ("Main Process" if line_no == 1 else f"Resource {line_no}")

                # Additional fields at offset 43
                p_time, s_time, op_txt, mod_no, loop_cnt, lbl_type, start_act, h_time, res_val, treat, treat_step = (0,)*11
                if len(rec) >= 61:
                    try:
                        p_time, s_time, op_txt, mod_no, loop_cnt, lbl_type, start_act, h_time, res_val, treat, treat_step = struct.unpack_from("<5HBfHBHH", rec, 43)
                    except Exception:
                        pass

                # Unpack defined parameters (respecting parameter_count from typeconf_functions.json when available)
                p_count = int(func_meta.get("parameter_count", 6)) if func_meta else 6
                if p_count < 0 or p_count > 6:
                    p_count = 6
                parsed_params = []
                fmt_p = []
                for j in range(p_count):
                    p_off = 9 + 6 * j
                    val = 0.0
                    if p_off + 4 <= len(rec):
                        val = struct.unpack_from("<f", rec, p_off)[0]
                        if abs(val) > 100000 or not (-100000 < val < 100000):
                            val = 0.0

                    formatted_str, p_name, p_unit = cls.format_step_param(
                        func_id=func_id,
                        param_idx=j,
                        val=val,
                        max_params=6,
                        func_meta=func_meta
                    )
                    parsed_params.append({
                        "pos": j + 1,
                        "name": p_name,
                        "unit": p_unit,
                        "value": round(val, 2),
                        "formatted": formatted_str
                    })
                    fmt_p.append(formatted_str)

                if line_no == 1:
                    main_func_id = func_id
                    main_func_name = base_name
                    main_set_time = s_time
                    main_hold_time = h_time
                    main_protect_time = p_time
                    main_operator_txt = op_txt
                    main_params = parsed_params
                    f_lower = base_name.lower()
                    if "temp" in f_lower or "heat" in f_lower or func_id in (141, 121, 145):
                        main_type = "HEAT"
                    elif "rinse" in f_lower or "cool" in f_lower or func_id in (241, 747, 131, 146):
                        main_type = "COOL"
                    elif "dose" in f_lower or "dosing" in f_lower or func_id in (85, 86, 227, 228, 938, 939):
                        main_type = "DOSE"
                    elif "fill" in f_lower or func_id in (713, 668, 678, 717, 720):
                        main_type = "FILL"
                    elif "drain" in f_lower or func_id in (61, 71):
                        main_type = "DRAIN"
                    elif "inject" in f_lower or func_id in (238, 712):
                        main_type = "INJECT"
                    elif "hold" in f_lower or func_id == 121:
                        main_type = "HOLD"
                    elif "wash" in f_lower or func_id == 714:
                        main_type = "WASH"
                    elif "pump" in f_lower or "speed" in f_lower or func_id in (401, 404):
                        main_type = "PUMP"
                    elif "run" in f_lower or func_id in (30, 144):
                        main_type = "RUNTIME"

                lines.append({
                    "line": line_no,
                    "func_id": func_id,
                    "func_name": base_name,
                    "resource_name": res_name,
                    "name": display_name,
                    "is_sub": line_no > 1,
                    "set_time": s_time,
                    "hold_time": h_time,
                    "protect_time": p_time,
                    "operator_txt": op_txt,
                    "params": parsed_params,
                    "p1": fmt_p[0] if len(fmt_p) > 0 else "",
                    "p2": fmt_p[1] if len(fmt_p) > 1 else "",
                    "p3": fmt_p[2] if len(fmt_p) > 2 else "",
                    "p4": fmt_p[3] if len(fmt_p) > 3 else "",
                    "p5": fmt_p[4] if len(fmt_p) > 4 else "",
                    "p6": fmt_p[5] if len(fmt_p) > 5 else ""
                })

            if lines:
                p1_val = lines[0]["p1"] if lines else ""
                p2_val = lines[0]["p2"] if lines else ""
                p3_val = lines[0]["p3"] if lines else ""
                p4_val = lines[0]["p4"] if lines else ""
                p5_val = lines[0]["p5"] if lines else ""
                p6_val = lines[0]["p6"] if lines else ""
                steps.append({
                    "no": step_no,
                    "comment": step_comment,
                    "func_id": main_func_id,
                    "name": main_func_name,
                    "type": main_type,
                    "icon": str(main_func_id),
                    "set_time": main_set_time,
                    "hold_time": main_hold_time,
                    "protect_time": main_protect_time,
                    "operator_txt": main_operator_txt,
                    "params": main_params,
                    "p1": p1_val,
                    "p2": p2_val,
                    "p3": p3_val,
                    "p4": p4_val,
                    "p5": p5_val,
                    "p6": p6_val,
                    "sub_steps": lines
                })

        return steps

    @classmethod
    def get_recipe_steps(cls, ip: Optional[str] = None, ftp_port: int = 21, batch_no: Optional[str] = None, folder_path: Optional[str] = None, prog_no: Optional[int] = None, force_reload: bool = False) -> List[Dict[str, Any]]:
        """
        Retrieves and caches recipe steps for the active batch.
        Tries FTP active BATCH directory and specific program first, then local folders.
        Includes TTL caching and force_reload support.
        """
        cache_key = f"{ip or 'local'}_{batch_no or 'default'}_{prog_no or 0}"
        now = time.time()
        if not force_reload and cache_key in cls._PRG_STEPS_CACHE:
            entry = cls._PRG_STEPS_CACHE[cache_key]
            if isinstance(entry, dict) and "ts" in entry:
                if (now - entry["ts"]) < 25.0:
                    return entry["steps"]
            elif isinstance(entry, list):
                return entry

        catalog = cls.get_function_catalog()
        prg_bytes = None

        # 1. Try reading from FTP if IP available
        if ip:
            is_797 = (ip.strip() in ("192.168.1.95", "172.16.120.101", "172.16.120.102", "172.16.120.103", "172.16.120.104", "172.16.120.105", "172.16.120.106", "172.16.120.107", "172.16.120.108", "172.16.120.109", "172.16.120.110", "172.16.120.111", "172.16.120.112", "172.16.120.151", "172.16.120.152", "172.16.120.153", "172.16.120.154", "172.16.130.103"))
            candidate_dirs = [
                f"/Flashdisk/SC797CE/BATCH/{batch_no}" if batch_no else None,
                "/Flashdisk/SC797CE/Programs",
                "/Flashdisk/SC797CE/BATCH",
                f"/Storage/sc777ce/BATCH/{batch_no}" if batch_no else None,
                "/Storage/sc777ce/Programs",
                "/Storage/sc777ce/BATCH",
            ] if is_797 else [
                f"/Storage/sc777ce/BATCH/{batch_no}" if batch_no else None,
                "/Storage/sc777ce/Programs",
                "/Storage/sc777ce/BATCH",
                f"/Flashdisk/SC797CE/BATCH/{batch_no}" if batch_no else None,
                "/Flashdisk/SC797CE/Programs",
            ]

            lock = _get_host_lock(ip)
            if lock.acquire(timeout=2.0):
                try:
                    ftp = ftplib.FTP(timeout=2.5)
                    ftp.connect(ip, ftp_port or 21)
                    ftp.login("", "")
                    ftp.set_pasv(True)
                    for b_dir in [d for d in candidate_dirs if d]:
                        try:
                            ftp.cwd(b_dir)
                            files = ftp.nlst()
                            prg_candidates = [f for f in files if f.upper().endswith(".PRG")]
                            target_file = None
                            if prog_no:
                                match_name = f"M_{prog_no:04d}.PRG".upper()
                                target_file = next((f for f in prg_candidates if f.upper() == match_name), None)
                            if not target_file and prg_candidates:
                                target_file = prg_candidates[0]
                            if target_file:
                                bio = io.BytesIO()
                                ftp.retrbinary(f"RETR {target_file}", bio.write)
                                prg_bytes = bio.getvalue()
                                if prg_bytes:
                                    break
                        except Exception:
                            continue
                    try:
                        ftp.quit()
                    except Exception:
                        try:
                            ftp.close()
                        except Exception:
                            pass
                except Exception:
                    pass
                finally:
                    try:
                        lock.release()
                    except RuntimeError:
                        pass

        # 2. Try fallback to local files if FTP didn't get PRG
        if not prg_bytes:
            local_candidates = []
            if batch_no:
                local_candidates.append(os.path.join(os.path.dirname(__file__), "..", "data", "OT", "BATCH", batch_no, f"M_{prog_no:04d}.PRG" if prog_no else "M_0004.PRG"))
                local_candidates.append(os.path.join(folder_path or "", f"M_{prog_no:04d}.PRG" if prog_no else "M_0004.PRG"))
            if prog_no:
                local_candidates.append(os.path.join(os.path.dirname(__file__), "..", "data", "compiled_prg", f"M_{prog_no:04d}.PRG"))
                local_candidates.append(os.path.join(os.path.dirname(__file__), "..", "data", f"M_{prog_no:04d}.PRG"))
            local_candidates.extend([
                os.path.join(os.path.dirname(__file__), "..", "data", "M_0004.PRG"),
                os.path.join(os.path.dirname(__file__), "..", "data", "compiled_prg", "M_0004.PRG"),
                os.path.join(folder_path or "", "M_0342.PRG"),
                os.path.join(os.path.dirname(__file__), "..", "data", "M_0342.PRG"),
                "/app/open_orgatex/backend/data/M_0004.PRG",
                "./data/M_0004.PRG"
            ])
            for lp in local_candidates:
                if lp and os.path.exists(lp):
                    try:
                        with open(lp, "rb") as f:
                            prg_bytes = f.read()
                        if prg_bytes:
                            break
                    except Exception:
                        pass

        if prg_bytes:
            steps = cls.parse_prg_steps(prg_bytes, catalog)
            if steps:
                cls._PRG_STEPS_CACHE[cache_key] = {"ts": time.time(), "steps": steps}
                logger.info(f"Successfully parsed and cached {len(steps)} steps for batch {batch_no} (key: {cache_key})")
                return steps

        return []
