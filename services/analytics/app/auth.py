"""Service-to-service authentication. Only the FinCore API can call compute endpoints."""

from typing import Annotated

import jwt
from fastapi import Depends, Header

from .config import Settings, get_settings
from .errors import ApiError


def require_service_token(
    settings: Annotated[Settings, Depends(get_settings)],
    authorization: Annotated[str | None, Header()] = None,
) -> str:
    """Verifies the short-lived HS256 token from the API and returns its subject (the calling user or job)."""
    if not authorization or not authorization.startswith("Bearer "):
        raise ApiError(401, "UNAUTHENTICATED", "A service token is required.")
    try:
        claims = jwt.decode(
            authorization[7:],
            settings.service_token_secret,
            algorithms=["HS256"],
            audience="fincore-analytics",
            issuer="fincore-api",
            options={"require": ["exp", "sub", "aud", "iss"]},
        )
    except jwt.ExpiredSignatureError as exc:
        raise ApiError(401, "TOKEN_EXPIRED", "The service token has expired.") from exc
    except jwt.InvalidTokenError as exc:
        raise ApiError(401, "TOKEN_INVALID", "The service token is not valid.") from exc
    if claims.get("scope") != "finance:compute":
        raise ApiError(403, "FORBIDDEN", "The service token does not allow this operation.")
    return str(claims["sub"])
