from typing import Optional

from fastapi import HTTPException, Security, status
from fastapi.security import APIKeyHeader

from .config import API_KEY

api_key_header = APIKeyHeader(
    name="X-API-Key",
    auto_error=False,
    description="default: otx-sec-key-777",
)


def verify_api_key(
    x_api_key: Optional[str] = Security(api_key_header),
) -> bool:
    """Validate API key from X-API-Key header."""
    if API_KEY.lower() == "none":
        return True

    provided = x_api_key.strip() if x_api_key else None

    if not provided or provided != API_KEY:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or missing API Key. Provide 'X-API-Key' header.",
        )
    return True
