"""
Resilient Windows CE FTP Transport for SETEX SECOM 777 / 797CE Controllers.

Features:
- DeadlineFTP: Hard wall-clock deadline watchdog that shuts down BOTH control and
  PASV data sockets if a transfer stalls (prevents permanent zombie threads in Python).
- HostLeaseManager: Strictly limits 1 active FTP session per controller IP with a
  minimum inter-connection gap and adaptive short backoff (no blind 180s lockouts).
- Priority-separated fetch helpers:
  1. fetch_fast_status()   -> lightweight STATUS.ACT (+ ALARM.ACT when flagged)
  2. fetch_recipe_prg()    -> M_xxxx.PRG lookup prioritizing batch_ref then batch_no
  3. fetch_logs_if_grown() -> FTP SIZE check first; only RETR when file actually grew
"""

import ftplib
import io
import logging
import os
import re
import socket
import struct
import threading
import time
from typing import Any, Callable, Dict, List, Optional, Tuple

logger = logging.getLogger("da-batch-worker.ftp")


def _enable_socket_options(sock: Optional[socket.socket]) -> None:
    """Applies TCP_NODELAY and SO_KEEPALIVE best-effort on control/data sockets."""
    if sock is None:
        return
    try:
        sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
    except Exception:
        pass
    try:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_KEEPALIVE, 1)
    except Exception:
        pass


def _force_close_socket(sock: Optional[socket.socket]) -> None:
    """Forcibly shuts down and closes a socket to unblock a C-level recv()/connect()."""
    if sock is None:
        return
    try:
        sock.shutdown(socket.SHUT_RDWR)
    except Exception:
        pass
    try:
        sock.close()
    except Exception:
        pass


class _WatchdogContext:
    """Tracks all sockets created during an FTP session and aborts them at deadline."""

    def __init__(self, deadline_sec: float):
        self.deadline_sec = max(1.0, float(deadline_sec))
        self.deadline_at = time.monotonic() + self.deadline_sec
        self._lock = threading.Lock()
        self._sockets: List[socket.socket] = []
        self._triggered = False
        self._timer: Optional[threading.Timer] = None

    @property
    def triggered(self) -> bool:
        with self._lock:
            return self._triggered

    def remaining(self) -> float:
        return max(0.25, self.deadline_at - time.monotonic())

    def register(self, sock: Optional[socket.socket]) -> None:
        if sock is None:
            return
        with self._lock:
            if self._triggered:
                _force_close_socket(sock)
                return
            self._sockets.append(sock)

    def _on_timeout(self) -> None:
        with self._lock:
            self._triggered = True
            sockets = list(self._sockets)
            self._sockets.clear()
        for s in sockets:
            _force_close_socket(s)

    def start(self) -> None:
        self._timer = threading.Timer(self.deadline_sec, self._on_timeout)
        self._timer.daemon = True
        self._timer.start()

    def stop(self) -> None:
        if self._timer is not None:
            try:
                self._timer.cancel()
            except Exception:
                pass
            self._timer = None
        with self._lock:
            self._sockets.clear()


class DeadlineFTP(ftplib.FTP):
    """ftplib.FTP subclass enforcing hard timeouts on control AND PASV data sockets."""

    def __init__(
        self,
        connect_timeout: float = 2.0,
        read_timeout: float = 4.5,
        hard_deadline: float = 12.0,
    ):
        super().__init__(timeout=read_timeout)
        self.connect_timeout = max(0.5, float(connect_timeout))
        self.read_timeout = max(0.5, float(read_timeout))
        self.watchdog = _WatchdogContext(hard_deadline)
        self._watchdog_started = False

    def connect(self, host: str = "", port: int = 0, timeout: float = -999, source_address=None):
        if not self._watchdog_started:
            self.watchdog.start()
            self._watchdog_started = True
        eff_timeout = self.connect_timeout if timeout == -999 else timeout
        eff_timeout = min(eff_timeout, self.watchdog.remaining())
        resp = super().connect(host, port, timeout=eff_timeout, source_address=source_address)
        if self.sock is not None:
            self.watchdog.register(self.sock)
            _enable_socket_options(self.sock)
            try:
                self.sock.settimeout(min(self.read_timeout, self.watchdog.remaining()))
            except Exception:
                pass
        return resp

    def ntransfercmd(self, cmd: str, rest=None):
        if self.watchdog.triggered:
            raise TimeoutError(f"FTP hard deadline ({self.watchdog.deadline_sec:.1f}s) exceeded")
        # Ensure control socket has bounded remaining timeout before PASV/RETR
        if self.sock is not None:
            try:
                self.sock.settimeout(min(self.read_timeout, self.watchdog.remaining()))
            except Exception:
                pass
        conn, size = super().ntransfercmd(cmd, rest)
        if conn is not None:
            self.watchdog.register(conn)
            _enable_socket_options(conn)
            try:
                conn.settimeout(min(self.read_timeout, self.watchdog.remaining()))
            except Exception:
                pass
        return conn, size

    def retrbinary(self, cmd: str, callback, blocksize: int = 8192, rest=None):
        if self.watchdog.triggered:
            raise TimeoutError(f"FTP hard deadline ({self.watchdog.deadline_sec:.1f}s) exceeded")
        self.voidcmd("TYPE I")
        with self.transfercmd(cmd, rest) as conn:
            self.watchdog.register(conn)
            try:
                conn.settimeout(min(self.read_timeout, self.watchdog.remaining()))
            except Exception:
                pass
            while True:
                if self.watchdog.triggered:
                    raise TimeoutError(f"FTP hard deadline ({self.watchdog.deadline_sec:.1f}s) exceeded")
                data = conn.recv(blocksize)
                if not data:
                    break
                callback(data)
        return self.voidresp()

    def safe_close(self) -> None:
        self.watchdog.stop()
        sock = self.sock
        # Avoid blocking forever on QUIT if watchdog fired or socket is already broken
        if not self.watchdog.triggered and sock is not None:
            try:
                sock.settimeout(1.0)
                self.quit()
            except Exception:
                pass
        try:
            self.close()
        except Exception:
            pass
        _force_close_socket(sock)


class HostLeaseManager:
    """
    Per-IP concurrency guard + inter-connection gap + adaptive short backoff.
    Replaces global unbounded locks and blind 180s cooldowns.
    """

    def __init__(
        self,
        min_gap_sec: float = 0.12,
        backoff_steps_sec: Tuple[float, ...] = (8.0, 16.0, 32.0, 60.0),
    ):
        self.min_gap_sec = max(0.0, float(min_gap_sec))
        self.backoff_steps_sec = backoff_steps_sec
        self._mu = threading.Lock()
        self._locks: Dict[str, threading.Lock] = {}
        self._last_release: Dict[str, float] = {}
        self._cooldown_until: Dict[str, float] = {}
        self._conn_failures: Dict[str, int] = {}

    def _get_lock(self, ip: str) -> threading.Lock:
        with self._mu:
            lock = self._locks.get(ip)
            if lock is None:
                lock = threading.Lock()
                self._locks[ip] = lock
            return lock

    def check_cooldown(self, ip: str) -> float:
        """Returns remaining cooldown seconds (0.0 if ready)."""
        with self._mu:
            until = self._cooldown_until.get(ip, 0.0)
        remain = until - time.monotonic()
        return max(0.0, remain)

    def acquire(self, ip: str, timeout: float = 2.0) -> bool:
        lock = self._get_lock(ip)
        if not lock.acquire(timeout=timeout):
            return False
        with self._mu:
            last_rel = self._last_release.get(ip, 0.0)
        gap = self.min_gap_sec - (time.monotonic() - last_rel)
        if gap > 0:
            time.sleep(gap)
        return True

    def release(self, ip: str) -> None:
        with self._mu:
            self._last_release[ip] = time.monotonic()
            lock = self._locks.get(ip)
        if lock is not None:
            try:
                lock.release()
            except RuntimeError:
                pass

    def record_success(self, ip: str) -> None:
        with self._mu:
            self._conn_failures[ip] = 0
            self._cooldown_until.pop(ip, None)

    def record_failure(self, ip: str, error_str: str) -> float:
        """Applies adaptive backoff for connection-level errors (421/refused/timeout/reset)."""
        low = (error_str or "").lower()
        is_conn_pressure = any(
            tok in low for tok in ("421", "429", "too many", "refused", "reset", "closed", "timed out", "timeout", "deadline")
        )
        if not is_conn_pressure:
            return 0.0
        with self._mu:
            cnt = self._conn_failures.get(ip, 0) + 1
            self._conn_failures[ip] = cnt
            idx = min(cnt - 1, len(self.backoff_steps_sec) - 1)
            delay = self.backoff_steps_sec[idx]
            self._cooldown_until[ip] = time.monotonic() + delay
            return delay


# Shared module-level lease manager
HOST_LEASE = HostLeaseManager()


def _status_dir_candidates(is_797: bool) -> List[List[str]]:
    if is_797:
        return [
            ["Flashdisk", "SC797CE", "STATUS"],
            ["Flashdisk", "sc797ce", "STATUS"],
            ["Flashdisk", "STATUS"],
            ["Storage", "sc777ce", "STATUS"],
            ["Storage", "SC777CE", "STATUS"],
            ["STATUS"],
        ]
    return [
        ["Storage", "sc777ce", "STATUS"],
        ["Storage", "SC777CE", "STATUS"],
        ["STATUS"],
        ["Flashdisk", "SC797CE", "STATUS"],
    ]


def _batch_base_dirs(is_797: bool) -> List[str]:
    if is_797:
        return ["/Flashdisk/SC797CE/BATCH", "/Storage/sc777ce/BATCH"]
    return ["/Storage/sc777ce/BATCH", "/Flashdisk/SC797CE/BATCH"]


def _program_base_dirs(is_797: bool) -> List[str]:
    if is_797:
        return ["/Flashdisk/SC797CE/Programs", "/Storage/sc777ce/Programs"]
    return ["/Storage/sc777ce/Programs", "/Flashdisk/SC797CE/Programs"]


def _cwd_status_dir(ftp: DeadlineFTP, is_797: bool, cached_dir: str = "") -> str:
    # 1. Try cached dir first for zero extra round-trips
    direct_list = []
    if cached_dir:
        direct_list.append(cached_dir)
    primary = "/Flashdisk/SC797CE/STATUS" if is_797 else "/Storage/sc777ce/STATUS"
    if primary not in direct_list:
        direct_list.append(primary)

    for d in direct_list:
        try:
            ftp.cwd(d)
            return d
        except Exception:
            if ftp.watchdog.triggered:
                raise

    for chain in _status_dir_candidates(is_797):
        try:
            ftp.cwd("/")
            for seg in chain:
                ftp.cwd(seg)
            return "/" + "/".join(chain)
        except Exception:
            if ftp.watchdog.triggered:
                raise
    return ""


def _open_ftp(
    ip: str,
    ftp_port: int,
    connect_timeout: float,
    read_timeout: float,
    hard_deadline: float,
    username: str = "",
    password: str = "",
) -> DeadlineFTP:
    ftp = DeadlineFTP(
        connect_timeout=connect_timeout,
        read_timeout=read_timeout,
        hard_deadline=hard_deadline,
    )
    ftp.connect(ip, ftp_port or 21)
    if username:
        ftp.login(username, password)
    else:
        ftp.login("", "")
    ftp.set_pasv(True)
    return ftp


def _safe_ftp_size(ftp: DeadlineFTP, filename: str) -> Optional[int]:
    """Queries FTP SIZE. Returns None if server does not support SIZE or file missing."""
    try:
        resp = ftp.sendcmd(f"SIZE {filename}")
        parts = resp.strip().split()
        if len(parts) >= 2 and parts[0] == "213":
            return int(parts[1])
    except Exception:
        if ftp.watchdog.triggered:
            raise
    return None


def _is_not_found_error(err_str: str) -> bool:
    low = (err_str or "").lower()
    return err_str.startswith("550") or "not found" in low or "no such file" in low or "cannot find" in low


def _extract_quick_status_meta(sb: bytes) -> Dict[str, Any]:
    """Fast header extraction (batch_ref, batch_no, prog_no, fault_word) without full catalog lookup."""
    meta = {"batch_ref": "", "batch_no": "", "prog_no": 0, "fault_word": 0}
    if not sb:
        return meta
    if len(sb) >= 48:
        for b_off in (38, 36):
            raw_b = sb[b_off:48].split(b"\0")[0].decode("latin1", errors="ignore").strip()
            if raw_b and re.match(r"^[A-Za-z0-9_-]+$", raw_b):
                meta["batch_ref"] = raw_b
                break
    if not meta["batch_ref"]:
        batches = sorted(list(set(m.group(0).decode("latin1") for m in re.finditer(rb"\b\d{6}\b", sb))))
        if batches:
            meta["batch_ref"] = batches[-1]
    if len(sb) >= 64:
        raw_p = sb[52:64].split(b"\0")[0].decode("latin1", errors="ignore").strip()
        if raw_p and any(c.isalnum() for c in raw_p):
            meta["batch_no"] = raw_p
    if len(sb) >= 0x22:
        meta["fault_word"] = struct.unpack_from("<H", sb, 0x20)[0]
    block_base = 0x0154 if len(sb) == 10188 else 0x0152
    if len(sb) >= block_base + 0x0A:
        p_val = struct.unpack_from("<H", sb, block_base + 0x08)[0]
        if 1 <= p_val <= 9999:
            meta["prog_no"] = p_val
    return meta


def unique_batch_candidates(*candidates: Optional[str]) -> List[str]:
    """Returns deduplicated valid batch folder identifiers preserving priority order."""
    out: List[str] = []
    seen = set()
    for c in candidates:
        s = str(c or "").strip()
        if s.upper().startswith("LOT-"):
            s = s[4:].strip()
        if not s or s.upper() in ("000000", "UNKNOWN", "-"):
            continue
        if s not in seen:
            seen.add(s)
            out.append(s)
    return out


def fetch_fast_status(
    ip: str,
    ftp_port: int = 21,
    is_797: bool = True,
    cached_status_dir: str = "",
    fetch_alarm_act: bool = True,
    connect_timeout: float = 2.0,
    read_timeout: float = 4.0,
    hard_deadline: float = 10.0,
    respect_cooldown: bool = True,
) -> Dict[str, Any]:
    """
    P1 Fast Path: Only retrieves STATUS.ACT (and ALARM.ACT if fault_word != 0 or requested).
    Closes cleanly within hard_deadline so Windows CE sockets are never held open.
    """
    result: Dict[str, Any] = {
        "status_bytes": None,
        "alarm_bytes": None,
        "status_dir": cached_status_dir,
        "status_act_missing": False,
        "status_retr_error": "",
        "is_ftp_success": False,
        "error": None,
        "cooldown_remaining": 0.0,
    }
    if not ip:
        result["error"] = "Empty IP"
        return result

    if respect_cooldown:
        remain = HOST_LEASE.check_cooldown(ip)
        if remain > 0:
            result["cooldown_remaining"] = remain
            result["error"] = f"Host in backoff ({int(remain)}s remaining)"
            return result

    if not HOST_LEASE.acquire(ip, timeout=2.5):
        result["error"] = "FTP host busy (lease timeout)"
        return result

    ftp: Optional[DeadlineFTP] = None
    try:
        ftp = _open_ftp(ip, ftp_port, connect_timeout, read_timeout, hard_deadline)
        st_dir = _cwd_status_dir(ftp, is_797, cached_status_dir)
        result["status_dir"] = st_dir

        if not st_dir:
            result["error"] = "STATUS directory not found on controller"
            return result

        # RETR STATUS.ACT
        try:
            bio_st = io.BytesIO()
            ftp.retrbinary("RETR STATUS.ACT", bio_st.write)
            st_data = bio_st.getvalue()
            if st_data:
                result["status_bytes"] = st_data
                result["is_ftp_success"] = True
                HOST_LEASE.record_success(ip)
            else:
                result["status_retr_error"] = "Empty STATUS.ACT"
        except Exception as e_st:
            err_s = str(e_st).strip()
            result["status_retr_error"] = err_s
            if _is_not_found_error(err_s):
                result["status_act_missing"] = True
                HOST_LEASE.record_success(ip)
            else:
                raise

        # RETR ALARM.ACT only if requested or fault_word != 0
        need_alarm = fetch_alarm_act
        if result["status_bytes"] and not need_alarm:
            quick = _extract_quick_status_meta(result["status_bytes"])
            need_alarm = bool(quick.get("fault_word", 0))

        if need_alarm and not ftp.watchdog.triggered:
            try:
                bio_al = io.BytesIO()
                ftp.retrbinary("RETR ALARM.ACT", bio_al.write)
                al_data = bio_al.getvalue()
                if al_data:
                    result["alarm_bytes"] = al_data
            except Exception:
                # Optional file; do not fail STATUS.ACT result
                pass

    except Exception as e:
        err_str = str(e).strip() or type(e).__name__
        if not result.get("status_bytes") and not result.get("status_act_missing"):
            result["error"] = err_str
            HOST_LEASE.record_failure(ip, err_str)
    finally:
        if ftp is not None:
            ftp.safe_close()
        HOST_LEASE.release(ip)

    return result


def fetch_recipe_prg(
    ip: str,
    ftp_port: int = 21,
    is_797: bool = True,
    batch_candidates: Optional[List[str]] = None,
    prog_no: int = 0,
    connect_timeout: float = 2.0,
    read_timeout: float = 4.5,
    hard_deadline: float = 12.0,
) -> Dict[str, Any]:
    """Downloads M_xxxx.PRG for a specific (batch, prog_no) inside a bounded session."""
    result: Dict[str, Any] = {"prg_bytes": None, "source_path": "", "error": None}
    if not ip:
        return result

    b_cands = unique_batch_candidates(*(batch_candidates or []))
    if not b_cands and not prog_no:
        return result

    if not HOST_LEASE.acquire(ip, timeout=3.0):
        result["error"] = "FTP host busy"
        return result

    ftp: Optional[DeadlineFTP] = None
    try:
        ftp = _open_ftp(ip, ftp_port, connect_timeout, read_timeout, hard_deadline)

        targets: List[str] = []
        for base_dir in _batch_base_dirs(is_797):
            for b in b_cands:
                if prog_no > 0:
                    targets.append(f"{base_dir}/{b}/M_{prog_no:04d}.PRG")
                targets.append(f"{base_dir}/{b}")
        if prog_no > 0:
            for p_dir in _program_base_dirs(is_797):
                targets.append(f"{p_dir}/M_{prog_no:04d}.PRG")

        for target in targets:
            if ftp.watchdog.triggered:
                break
            try:
                if target.upper().endswith(".PRG"):
                    dir_part, file_part = target.rsplit("/", 1)
                    ftp.cwd(dir_part)
                    bio = io.BytesIO()
                    ftp.retrbinary(f"RETR {file_part}", bio.write)
                    pb = bio.getvalue()
                    if pb and len(pb) >= 384:
                        result["prg_bytes"] = pb
                        result["source_path"] = target
                        HOST_LEASE.record_success(ip)
                        break
                else:
                    ftp.cwd(target)
                    files = ftp.nlst()
                    prg_files = [f for f in files if f.upper().endswith(".PRG")]
                    chosen = None
                    if prog_no > 0:
                        expected = f"M_{prog_no:04d}.PRG".upper()
                        chosen = next((f for f in prg_files if f.upper() == expected), None)
                    if not chosen and prg_files:
                        chosen = prg_files[0]
                    if chosen:
                        bio = io.BytesIO()
                        ftp.retrbinary(f"RETR {chosen}", bio.write)
                        pb = bio.getvalue()
                        if pb and len(pb) >= 384:
                            result["prg_bytes"] = pb
                            result["source_path"] = f"{target}/{chosen}"
                            HOST_LEASE.record_success(ip)
                            break
            except Exception:
                if ftp.watchdog.triggered:
                    raise
                continue
    except Exception as e:
        err_str = str(e).strip() or type(e).__name__
        result["error"] = err_str
        HOST_LEASE.record_failure(ip, err_str)
    finally:
        if ftp is not None:
            ftp.safe_close()
        HOST_LEASE.release(ip)

    return result


def fetch_logs_if_grown(
    ip: str,
    ftp_port: int = 21,
    is_797: bool = True,
    batch_candidates: Optional[List[str]] = None,
    cached_status_dir: str = "",
    known_pr_size: int = 0,
    known_alarms_size: int = 0,
    known_events_size: int = 0,
    force_pr: bool = False,
    include_status_logs: bool = True,
    connect_timeout: float = 2.0,
    read_timeout: float = 5.0,
    hard_deadline: float = 18.0,
) -> Dict[str, Any]:
    """
    P2 Heavy Path / P0 Finalize Path:
    Uses FTP SIZE to avoid re-downloading unchanged PR*.LOG, ALARMS.LOG, and EVENTS.LOG.
    Falls back to RETR only when SIZE is unsupported or file size changed.
    """
    result: Dict[str, Any] = {
        "batch_log_bytes": None,
        "batch_log_path": "",
        "pr_size": known_pr_size,
        "alarms_log_bytes": None,
        "alarms_size": known_alarms_size,
        "events_log_bytes": None,
        "events_size": known_events_size,
        "pr_unchanged": False,
        "error": None,
    }
    if not ip:
        return result

    b_cands = unique_batch_candidates(*(batch_candidates or []))

    if not HOST_LEASE.acquire(ip, timeout=3.5):
        result["error"] = "FTP host busy"
        return result

    ftp: Optional[DeadlineFTP] = None
    try:
        ftp = _open_ftp(ip, ftp_port, connect_timeout, read_timeout, hard_deadline)

        # 1. PR<batch>.LOG
        if b_cands:
            pr_candidates: List[str] = []
            for base_dir in _batch_base_dirs(is_797):
                for b in b_cands:
                    pr_candidates.append(f"{base_dir}/{b}/PR{b}.LOG")
                    pr_candidates.append(f"{base_dir}/PR{b}.LOG")

            for pr_path in pr_candidates:
                if ftp.watchdog.triggered:
                    break
                try:
                    dir_part, file_part = pr_path.rsplit("/", 1)
                    ftp.cwd(dir_part)
                    remote_size = _safe_ftp_size(ftp, file_part)
                    if (
                        remote_size is not None
                        and not force_pr
                        and known_pr_size > 0
                        and remote_size == known_pr_size
                    ):
                        result["pr_unchanged"] = True
                        result["pr_size"] = remote_size
                        result["batch_log_path"] = pr_path
                        HOST_LEASE.record_success(ip)
                        break

                    bio = io.BytesIO()
                    ftp.retrbinary(f"RETR {file_part}", bio.write)
                    data = bio.getvalue()
                    if data:
                        result["batch_log_bytes"] = data
                        result["pr_size"] = len(data)
                        result["batch_log_path"] = pr_path
                        HOST_LEASE.record_success(ip)
                        break
                except Exception:
                    if ftp.watchdog.triggered:
                        raise
                    continue

        # 2. ALARMS.LOG & EVENTS.LOG (optional status folder logs)
        if include_status_logs and not ftp.watchdog.triggered:
            st_dir = _cwd_status_dir(ftp, is_797, cached_status_dir)
            if st_dir:
                for fname, known_sz, bytes_key, sz_key in (
                    ("ALARMS.LOG", known_alarms_size, "alarms_log_bytes", "alarms_size"),
                    ("EVENTS.LOG", known_events_size, "events_log_bytes", "events_size"),
                ):
                    if ftp.watchdog.triggered:
                        break
                    try:
                        r_sz = _safe_ftp_size(ftp, fname)
                        if r_sz is not None and known_sz > 0 and r_sz == known_sz:
                            continue
                        bio = io.BytesIO()
                        ftp.retrbinary(f"RETR {fname}", bio.write)
                        data = bio.getvalue()
                        if data:
                            result[bytes_key] = data
                            result[sz_key] = len(data)
                    except Exception:
                        if ftp.watchdog.triggered:
                            raise
                        continue

    except Exception as e:
        err_str = str(e).strip() or type(e).__name__
        result["error"] = err_str
        HOST_LEASE.record_failure(ip, err_str)
    finally:
        if ftp is not None:
            ftp.safe_close()
        HOST_LEASE.release(ip)

    return result
