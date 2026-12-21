"""
VNC WebSocket-to-TCP Bridge Router (noVNC / react-vnc compatible)

Allows the browser (via react-vnc / @novnc/novnc) to connect to machine HMI
VNC servers (default TCP port 5900) over WebSocket without requiring extra
containers or exposed host ports in Docker Linux.

Security:
- Only allows targets registered in the `machines` table by default
  (override with VNC_ALLOW_UNREGISTERED=true for diagnostics).
- Restricts destination ports to VNC_ALLOWED_PORTS (default: 5900-5910).
- Caps concurrent sessions with VNC_MAX_SESSIONS (default: 10) and enforces
  an idle timeout (VNC_IDLE_TIMEOUT_SEC, default: 900s).
"""

import asyncio
import ipaddress
import logging
import os
import time
from typing import Optional, Set

from fastapi import APIRouter, Depends, HTTPException, Query, WebSocket, WebSocketDisconnect
from sqlalchemy.orm import Session

from ..database import get_db, get_db_context
from ..models.schema_pg import Machine

logger = logging.getLogger("orgatex.vnc")
router = APIRouter(prefix="/api/vnc", tags=["VNC Viewer"])


def _parse_allowed_ports(raw: str) -> Set[int]:
    ports: Set[int] = set()
    for part in (raw or "").split(","):
        part = part.strip()
        if not part:
            continue
        if "-" in part:
            try:
                start_s, end_s = part.split("-", 1)
                start, end = int(start_s.strip()), int(end_s.strip())
                if 1 <= start <= end <= 65535:
                    ports.update(range(start, end + 1))
            except ValueError:
                continue
        else:
            try:
                p = int(part)
                if 1 <= p <= 65535:
                    ports.add(p)
            except ValueError:
                continue
    return ports or {5900}


VNC_DEFAULT_PORT = int(os.getenv("VNC_DEFAULT_PORT", "5900"))
VNC_ALLOWED_PORTS = _parse_allowed_ports(os.getenv("VNC_ALLOWED_PORTS", "5900-5910"))
VNC_ALLOW_UNREGISTERED = os.getenv("VNC_ALLOW_UNREGISTERED", "false").lower() in ("true", "1", "yes")
VNC_MAX_SESSIONS = int(os.getenv("VNC_MAX_SESSIONS", "10"))
VNC_IDLE_TIMEOUT_SEC = float(os.getenv("VNC_IDLE_TIMEOUT_SEC", "900"))
VNC_CONNECT_TIMEOUT_SEC = float(os.getenv("VNC_CONNECT_TIMEOUT_SEC", "3.0"))

_active_sessions = 0
_sessions_lock = asyncio.Lock()


def _is_valid_host(host: str) -> bool:
    if not host:
        return False
    cleaned = host.strip()
    if any(ch in cleaned for ch in (" ", "/", "\\", "\r", "\n", "@")):
        return False
    try:
        ipaddress.ip_address(cleaned)
        return True
    except ValueError:
        # Allow simple DNS/hostnames only if VNC_ALLOW_UNREGISTERED is enabled or in DB
        return all(c.isalnum() or c in ".-_" for c in cleaned)


def _is_target_allowed(db: Session, host: str, port: int) -> tuple[bool, Optional[str]]:
    cleaned = (host or "").strip()
    if not _is_valid_host(cleaned):
        return False, f"Alamat host tidak valid: {host}"

    if port not in VNC_ALLOWED_PORTS:
        allowed_desc = ", ".join(str(p) for p in sorted(VNC_ALLOWED_PORTS))
        return False, f"Port VNC {port} tidak diizinkan (diizinkan: {allowed_desc})"

    if VNC_ALLOW_UNREGISTERED:
        return True, None

    exists = db.query(Machine.machine_no).filter(Machine.ip_address == cleaned).first()
    if not exists:
        return False, f"IP {cleaned} tidak terdaftar di master mesin."

    return True, None


@router.get("/config")
def get_vnc_config():
    """Return non-sensitive VNC configuration for the frontend."""
    return {
        "default_port": VNC_DEFAULT_PORT,
        "allowed_ports": sorted(VNC_ALLOWED_PORTS),
        "allow_unregistered": VNC_ALLOW_UNREGISTERED,
        "max_sessions": VNC_MAX_SESSIONS,
        "active_sessions": _active_sessions,
    }


@router.get("/check")
async def check_vnc_reachability(
    host: str = Query(..., description="Machine IP address"),
    port: int = Query(default=VNC_DEFAULT_PORT, ge=1, le=65535),
    db: Session = Depends(get_db),
):
    """Quick TCP reachability check before opening the VNC WebSocket session."""
    cleaned = host.strip()
    allowed, reason = _is_target_allowed(db, cleaned, port)
    if not allowed:
        raise HTTPException(status_code=403, detail=reason)

    started = time.monotonic()
    writer: Optional[asyncio.StreamWriter] = None
    try:
        _, writer = await asyncio.wait_for(
            asyncio.open_connection(cleaned, port),
            timeout=VNC_CONNECT_TIMEOUT_SEC,
        )
        latency_ms = round((time.monotonic() - started) * 1000, 1)
        return {
            "reachable": True,
            "host": cleaned,
            "port": port,
            "latency_ms": latency_ms,
            "error": None,
        }
    except asyncio.TimeoutError:
        return {
            "reachable": False,
            "host": cleaned,
            "port": port,
            "latency_ms": None,
            "error": f"Timeout menghubungi {cleaned}:{port} (>{VNC_CONNECT_TIMEOUT_SEC:.0f} detik). Pastikan VNC server aktif dan port {port} tidak diblokir firewall.",
        }
    except OSError as exc:
        return {
            "reachable": False,
            "host": cleaned,
            "port": port,
            "latency_ms": None,
            "error": f"Gagal terhubung ke {cleaned}:{port} ({exc.strerror or exc}).",
        }
    finally:
        if writer is not None:
            writer.close()
            try:
                await writer.wait_closed()
            except Exception:
                pass


@router.websocket("/ws")
async def vnc_websocket_proxy(
    websocket: WebSocket,
    host: str = Query(...),
    port: int = Query(default=VNC_DEFAULT_PORT),
):
    """Bidirectional binary WebSocket <-> TCP RFB bridge for react-vnc / noVNC."""
    global _active_sessions

    cleaned = (host or "").strip()
    with get_db_context() as db:
        allowed, reason = _is_target_allowed(db, cleaned, port)

    requested_protocols = websocket.headers.get("sec-websocket-protocol", "")
    subprotocol = "binary" if "binary" in [p.strip() for p in requested_protocols.split(",")] else None

    if not allowed:
        logger.warning("[VNC] Denied target %s:%s - %s", cleaned, port, reason)
        await websocket.close(code=4003, reason=(reason or "Target not allowed")[:120])
        return

    async with _sessions_lock:
        if _active_sessions >= VNC_MAX_SESSIONS:
            logger.warning("[VNC] Max sessions (%s) reached for %s:%s", VNC_MAX_SESSIONS, cleaned, port)
            await websocket.close(code=4029, reason="Maksimum sesi VNC tercapai")
            return
        _active_sessions += 1

    reader: Optional[asyncio.StreamReader] = None
    writer: Optional[asyncio.StreamWriter] = None

    try:
        await websocket.accept(subprotocol=subprotocol)
        logger.info("[VNC] Opening bridge to %s:%s (active=%s)", cleaned, port, _active_sessions)

        try:
            reader, writer = await asyncio.wait_for(
                asyncio.open_connection(cleaned, port),
                timeout=VNC_CONNECT_TIMEOUT_SEC,
            )
        except Exception as exc:
            logger.warning("[VNC] TCP connect failed for %s:%s: %s", cleaned, port, exc)
            await websocket.close(code=4502, reason=f"Tidak dapat terhubung ke {cleaned}:{port}"[:120])
            return

        async def ws_to_tcp() -> None:
            while True:
                data = await asyncio.wait_for(websocket.receive_bytes(), timeout=VNC_IDLE_TIMEOUT_SEC)
                if not data:
                    break
                writer.write(data)
                await writer.drain()

        async def tcp_to_ws() -> None:
            while True:
                chunk = await asyncio.wait_for(reader.read(65536), timeout=VNC_IDLE_TIMEOUT_SEC)
                if not chunk:
                    break
                await websocket.send_bytes(chunk)

        t1 = asyncio.create_task(ws_to_tcp())
        t2 = asyncio.create_task(tcp_to_ws())

        done, pending = await asyncio.wait({t1, t2}, return_when=asyncio.FIRST_COMPLETED)
        for task in pending:
            task.cancel()
            try:
                await task
            except (asyncio.CancelledError, WebSocketDisconnect, asyncio.TimeoutError, Exception):
                pass
        for task in done:
            try:
                task.result()
            except (WebSocketDisconnect, asyncio.CancelledError, asyncio.TimeoutError, ConnectionResetError, BrokenPipeError):
                pass
            except Exception as exc:
                logger.debug("[VNC] Stream ended for %s:%s: %s", cleaned, port, exc)

    except WebSocketDisconnect:
        pass
    except Exception as exc:
        logger.warning("[VNC] Unexpected bridge error for %s:%s: %s", cleaned, port, exc)
    finally:
        if writer is not None:
            writer.close()
            try:
                await writer.wait_closed()
            except Exception:
                pass
        try:
            await websocket.close()
        except Exception:
            pass
        async with _sessions_lock:
            _active_sessions = max(0, _active_sessions - 1)
        logger.info("[VNC] Closed bridge to %s:%s (active=%s)", cleaned, port, _active_sessions)
