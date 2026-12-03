import base64
import hashlib
import hmac
import logging
import secrets
import uuid
from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.orm import Session

from ..database import get_scada_db

logger = logging.getLogger("orgatex.auth")

router = APIRouter(prefix="/api/auth", tags=["Authentication"])


class LoginRequest(BaseModel):
    username: str
    password: str
    remember_me: bool = False


def verify_pbkdf2_sha256(password: str, stored_hash: str) -> bool:
    """Verify pbkdf2-sha256$<iterations>$<b64_salt>$<b64_hash> passwords from pt_smm_scada."""
    if not stored_hash or "$" not in stored_hash:
        return False
    parts = stored_hash.split("$")
    if len(parts) != 4:
        return False
    algo, iter_str, salt_b64, expected_b64 = parts
    if algo not in ("pbkdf2-sha256", "pbkdf2_sha256"):
        return False
    try:
        iterations = int(iter_str)
        salt_bytes = base64.b64decode(salt_b64)
        dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt_bytes, iterations)
        computed_b64 = base64.b64encode(dk).decode("ascii")
        return hmac.compare_digest(computed_b64, expected_b64)
    except Exception:
        return False


def _extract_bearer_token(authorization: Optional[str]) -> Optional[str]:
    if not authorization:
        return None
    parts = authorization.strip().split(" ", 1)
    if len(parts) == 2 and parts[0].lower() == "bearer":
        token = parts[1].strip()
        return token or None
    return None


def _hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _serialize_user(row: dict) -> dict:
    return {
        "user_id": str(row["user_id"]),
        "username": row["username"],
        "email": row.get("email"),
        "display_name": row["display_name"],
        "department": row["department"],
        "role_code": row["role_code"],
        "role_name": row.get("role_name") or row["role_code"],
    }


@router.post("/login")
def login(
    payload: LoginRequest,
    request: Request,
    db: Session = Depends(get_scada_db),
):
    username = (payload.username or "").strip()
    password = payload.password or ""
    if not username or not password:
        raise HTTPException(status_code=400, detail="Username dan password wajib diisi.")

    row = db.execute(
        text("""
            SELECT
                u.user_id,
                u.username,
                u.email,
                u.display_name,
                u.department,
                u.role_code,
                r.role_name,
                u.password_hash,
                u.active,
                u.failed_login_count,
                u.locked_until
            FROM public.dashboard_user u
            LEFT JOIN public.dashboard_role r ON r.role_code = u.role_code
            WHERE LOWER(u.username) = LOWER(:ident)
               OR (u.email IS NOT NULL AND LOWER(u.email) = LOWER(:ident))
            LIMIT 1
        """),
        {"ident": username},
    ).mappings().first()

    if not row:
        raise HTTPException(status_code=401, detail="Username atau password salah.")

    if not row["active"]:
        raise HTTPException(status_code=403, detail="Akun Anda tidak aktif. Hubungi administrator.")

    now_utc = datetime.now(timezone.utc)
    locked_until = row["locked_until"]
    if locked_until is not None:
        if locked_until.tzinfo is None:
            locked_until = locked_until.replace(tzinfo=timezone.utc)
        if locked_until > now_utc:
            raise HTTPException(
                status_code=423,
                detail="Akun terkunci sementara karena terlalu banyak percobaan login gagal. Coba lagi nanti.",
            )

    if not verify_pbkdf2_sha256(password, row["password_hash"]):
        next_fail = int(row["failed_login_count"] or 0) + 1
        if next_fail >= 5:
            db.execute(
                text("""
                    UPDATE public.dashboard_user
                    SET failed_login_count = :cnt,
                        locked_until = NOW() + INTERVAL '15 minutes',
                        updated_at = NOW()
                    WHERE user_id = :uid
                """),
                {"cnt": next_fail, "uid": row["user_id"]},
            )
        else:
            db.execute(
                text("""
                    UPDATE public.dashboard_user
                    SET failed_login_count = :cnt,
                        updated_at = NOW()
                    WHERE user_id = :uid
                """),
                {"cnt": next_fail, "uid": row["user_id"]},
            )
        db.commit()
        raise HTTPException(status_code=401, detail="Username atau password salah.")

    # Valid credentials: reset lock/failure counters & create session in pt_smm_scada.public.dashboard_session
    token = secrets.token_urlsafe(32)
    token_hash = _hash_token(token)
    expires_at = now_utc + timedelta(days=7 if payload.remember_me else 1)
    session_id = str(uuid.uuid4())
    user_agent = (request.headers.get("user-agent") or "")[:255] or None
    client_ip = request.client.host if request.client else None

    db.execute(
        text("""
            UPDATE public.dashboard_user
            SET failed_login_count = 0,
                locked_until = NULL,
                last_login_at = NOW(),
                updated_at = NOW()
            WHERE user_id = :uid
        """),
        {"uid": row["user_id"]},
    )

    db.execute(
        text("""
            INSERT INTO public.dashboard_session (
                session_id, user_id, token_hash, expires_at, last_seen_at,
                user_agent, ip_address, created_at
            ) VALUES (
                CAST(:sid AS uuid),
                :uid,
                :th,
                :exp,
                NOW(),
                :ua,
                CAST(:ip AS inet),
                NOW()
            )
        """),
        {
            "sid": session_id,
            "uid": row["user_id"],
            "th": token_hash,
            "exp": expires_at,
            "ua": user_agent,
            "ip": client_ip,
        },
    )
    db.commit()

    return {
        "token": token,
        "expires_at": expires_at.isoformat(),
        "user": _serialize_user(dict(row)),
    }


@router.get("/me")
def get_current_user(
    authorization: Optional[str] = Header(default=None),
    db: Session = Depends(get_scada_db),
):
    token = _extract_bearer_token(authorization)
    if not token:
        raise HTTPException(status_code=401, detail="Sesi tidak ditemukan. Silakan login.")

    token_hash = _hash_token(token)
    row = db.execute(
        text("""
            SELECT
                s.session_id,
                u.user_id,
                u.username,
                u.email,
                u.display_name,
                u.department,
                u.role_code,
                r.role_name
            FROM public.dashboard_session s
            JOIN public.dashboard_user u ON u.user_id = s.user_id
            LEFT JOIN public.dashboard_role r ON r.role_code = u.role_code
            WHERE s.token_hash = :th
              AND s.revoked_at IS NULL
              AND s.expires_at > NOW()
              AND u.active = TRUE
            LIMIT 1
        """),
        {"th": token_hash},
    ).mappings().first()

    if not row:
        raise HTTPException(status_code=401, detail="Sesi tidak valid atau telah berakhir.")

    db.execute(
        text("UPDATE public.dashboard_session SET last_seen_at = NOW() WHERE session_id = :sid"),
        {"sid": row["session_id"]},
    )
    db.commit()

    return {"user": _serialize_user(dict(row))}


@router.post("/logout")
def logout(
    authorization: Optional[str] = Header(default=None),
    db: Session = Depends(get_scada_db),
):
    token = _extract_bearer_token(authorization)
    if token:
        token_hash = _hash_token(token)
        db.execute(
            text("""
                UPDATE public.dashboard_session
                SET revoked_at = NOW()
                WHERE token_hash = :th AND revoked_at IS NULL
            """),
            {"th": token_hash},
        )
        db.commit()
    return {"status": "ok"}
