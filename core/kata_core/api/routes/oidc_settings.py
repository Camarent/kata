"""Extension sign-in settings: GET /v1/oidc/extension-settings gives the issuer and the extension client id.

Unauthenticated, because the browser extension reads it before it has a token. The answer carries
only these two public values. 200 with both values; 503 with a fixed detail when either is unset.
"""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from kata_core.api.deps import get_cfg
from kata_core.config import Config

router = APIRouter(prefix="/v1/oidc")

Cfg = Annotated[Config, Depends(get_cfg)]


class ExtensionSettingsOut(BaseModel):
    """GET 200: the public OIDC issuer and the extension's client id. Nothing else."""

    issuer: str
    client_id: str


@router.get(
    "/extension-settings",
    response_model=ExtensionSettingsOut,
    responses={
        503: {
            "description": (
                "extension sign-in is not configured when [oidc] issuer or extension_client_id is empty"
            )
        }
    },
)
def extension_settings(cfg: Cfg) -> dict[str, str]:
    issuer = str(cfg.get("oidc", "issuer"))
    client_id = str(cfg.get("oidc", "extension_client_id"))
    if not issuer or not client_id:
        raise HTTPException(status_code=503, detail="extension sign-in is not configured")
    return {"issuer": issuer, "client_id": client_id}
