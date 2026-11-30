"""OIDC bearer access-token validator (RFC 9068 `at+jwt` profile).

A token is accepted only when its signature checks out against the key the issuer
publishes in its JWKS, its `typ` header equals `oidc.token_typ`, and its `iss`, `aud`
and `exp` claims match the config. The signing algorithm comes from the JWKS key, never
from the token header, so `none` and the HS* family can never be selected by a token.

The feature is off while `oidc.issuer` is empty: `validate` then returns None and never
fetches anything. Every failure (bad token, unknown key, JWKS fetch error) returns None.
"""

from __future__ import annotations

import json
import math
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any

import httpx
import jwt

from kata_core.config import Config

# Asymmetric algorithms a JWKS key may declare. Anything else (none, HS256/384/512) is refused.
ALLOWED_ALGORITHMS = frozenset(
    {"RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "ES512"}
)
# Well-known JWKS path under the issuer URL.
JWKS_PATH = "/.well-known/jwks.json"

Fetch = Callable[[str], bytes]


@dataclass(frozen=True)
class Claims:
    subject: str
    issuer: str
    audience: str
    expires_at: float
    claims: Mapping[str, Any]


def _http_fetch(timeout_seconds: float) -> Fetch:
    """Build the default JWKS fetcher: httpx GET with the configured timeout."""

    def fetch(url: str) -> bytes:
        response = httpx.get(url, timeout=timeout_seconds)
        response.raise_for_status()
        return response.content

    return fetch


def _exp_seconds(value: Any) -> float | None:
    """The `exp` claim as finite seconds, or None when it is not a JSON number."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    try:
        seconds = float(value)
    except OverflowError:
        return None
    return seconds if math.isfinite(seconds) else None


def _accepted_audiences(cfg: Config) -> frozenset[str]:
    """Every `aud` value a token may carry: the `audiences` list plus the legacy `audience`."""
    listed = [str(value) for value in cfg.get("oidc", "audiences")]
    legacy = str(cfg.get("oidc", "audience"))
    return frozenset(value for value in [*listed, legacy] if value)


def _matched_audience(aud: Any, accepted: frozenset[str]) -> str | None:
    """The first `aud` value of the token (string or list) that the config accepts."""
    values = [aud] if isinstance(aud, str) else aud if isinstance(aud, list) else []
    # Non-string entries (e.g. an object in the array) can never match; `in` on a frozenset
    # of str would raise TypeError on an unhashable one, outside validate()'s try block.
    strings = [value for value in values if isinstance(value, str)]
    return next((value for value in strings if value in accepted), None)


def _parse_keys(body: bytes) -> dict[str, dict[str, Any]]:
    """Map kid to JWK dict. Keys without a kid cannot be selected, so they are dropped."""
    data = json.loads(body)
    if not isinstance(data, dict) or not isinstance(data.get("keys"), list):
        raise TypeError("JWKS document has no keys list")
    return {
        str(jwk["kid"]): jwk
        for jwk in data["keys"]
        if isinstance(jwk, dict) and isinstance(jwk.get("kid"), str)
    }


class OidcValidator:
    def __init__(
        self,
        cfg: Config,
        fetch: Fetch | None = None,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self._issuer = str(cfg.get("oidc", "issuer"))
        self._audiences = _accepted_audiences(cfg)
        self._token_typ = str(cfg.get("oidc", "token_typ"))
        self._cache_seconds = float(cfg.get("oidc", "jwks_cache_seconds"))
        self._unknown_kid_seconds = float(cfg.get("oidc", "jwks_unknown_kid_refresh_seconds"))
        self._fetch = (
            fetch
            if fetch is not None
            else _http_fetch(float(cfg.get("oidc", "http_timeout_seconds")))
        )
        self._clock = clock
        self._keys: dict[str, dict[str, Any]] = {}
        self._fetched_at: float | None = None
        self._failed_at: float | None = None
        self._last_forced_at: float | None = None

    @property
    def enabled(self) -> bool:
        return bool(self._issuer)

    def validate(self, token: str) -> Claims | None:
        if not self.enabled or not self._audiences:
            return None
        try:
            header = jwt.get_unverified_header(token)
        except jwt.PyJWTError:
            return None
        if header.get("typ") != self._token_typ:
            return None
        kid = header.get("kid")
        if not isinstance(kid, str):
            return None
        jwk = self._key_for(kid)
        if jwk is None:
            return None
        alg = jwk.get("alg")
        if alg not in ALLOWED_ALGORITHMS:
            return None
        try:
            key = jwt.PyJWK(jwk, algorithm=alg).key
            # exp is checked against the injected clock below, not PyJWT's time.time().
            claims = jwt.decode(
                token,
                key=key,
                algorithms=[alg],
                audience=sorted(self._audiences),
                issuer=self._issuer,
                options={"verify_exp": False, "require": ["exp", "iss", "aud"]},
            )
        except (jwt.PyJWTError, ValueError, TypeError):
            return None
        # verify_exp is off, so PyJWT does not type-check exp: check it here.
        expires_at = _exp_seconds(claims["exp"])
        if expires_at is None or expires_at <= self._clock():
            return None
        audience = _matched_audience(claims["aud"], self._audiences)
        if audience is None:
            return None
        return Claims(
            subject=str(claims.get("sub", "")),
            issuer=str(claims["iss"]),
            audience=audience,
            expires_at=expires_at,
            claims=claims,
        )

    def _key_for(self, kid: str) -> dict[str, Any] | None:
        now = self._clock()
        stale = self._fetched_at is None or now - self._fetched_at >= self._cache_seconds
        if stale and not self._refresh(now):
            return None
        if kid in self._keys:
            return self._keys[kid]
        # Unknown kid: one forced refresh, at most once per jwks_unknown_kid_refresh_seconds.
        if (
            self._last_forced_at is not None
            and now - self._last_forced_at < self._unknown_kid_seconds
        ):
            return None
        self._last_forced_at = now
        if not self._refresh(now):
            return None
        return self._keys.get(kid)

    def _refresh(self, now: float) -> bool:
        # After a failed fetch, no new fetch until jwks_unknown_kid_refresh_seconds has passed.
        if self._failed_at is not None and now - self._failed_at < self._unknown_kid_seconds:
            return False
        try:
            self._keys = _parse_keys(self._fetch(self._issuer.rstrip("/") + JWKS_PATH))
        except (httpx.HTTPError, ValueError, TypeError):
            self._failed_at = now
            return False
        self._failed_at = None
        self._fetched_at = now
        return True
