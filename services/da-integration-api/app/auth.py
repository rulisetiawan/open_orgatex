from typing import Optional

from fastapi import Depends, HTTPException, Security, status
from fastapi.security import APIKeyHeader, HTTPAuthorizationCredentials, HTTPBearer

from .config import API_KEY

api_key_header = APIKeyHeader(
    name="X-API-Key",
    auto_error=False,
    description="API Key untuk integrasi antar-divisi (default: otx-sec-key-777)",
)
bearer_scheme = HTTPBearer(
    auto_error=False,
    description="Opsional: Bearer token dengan nilai yang sama dengan X-API-Key",
)


def verify_api_key(
    x_api_key: Optional[str] = Security(api_key_header),
    bearer: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme),
) -> bool:
    """Validate API key from X-API-Key header or Authorization: Bearer <key>."""
    if API_KEY.lower() == "none":
        return True

    provided = None
    if x_api_key:
        provided = x_api_key.strip()
    elif bearer and bearer.credentials:
        provided = bearer.credentials.strip()

    if not provided or provided != API_KEY:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or missing API Key. Provide 'X-API-Key' or 'Authorization: Bearer <key>'.",
        )
    return True
