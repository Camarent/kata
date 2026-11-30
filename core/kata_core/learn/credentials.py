"""OAuth client-credentials token source for machine callers of the learn platform.

The token endpoint comes from config (`learn_api.token_endpoint`) or, when empty, from OIDC
issuer discovery (`oidc.issuer` + `/.well-known/openid-configuration`). The access token is
cached until its expiry minus `learn_api.token_leeway_seconds`. The clock is injected so tests
can move time. Neither the token nor the client secret is ever logged or put in an error.
"""

from __future__ import annotations

import base64
import os
import time
from collections.abc import Callable
from urllib.parse import quote_plus, urlsplit

import httpx

from kata_core.config import Config

DISCOVERY_SUFFIX = "/.well-known/openid-configuration"
DEFAULT_SECRET_SECTION = "learn_api"
LOOPBACK_HOSTS = frozenset({"127.0.0.1", "::1", "localhost"})


class TokenError(Exception):
    """Token or client secret unavailable. Messages name keys and status codes, never values."""


class TokenUnavailable(TokenError):
    """The token endpoint could not be reached, timed out, or answered with a server error."""


def checked_endpoint(url: str, what: str = "token endpoint") -> str:
    """Return `url` when it is a plain https URL (http only for a loopback host), else raise TokenError.

    The URL comes from operator config or from the issuer discovery document, so it is checked
    before any request: no other scheme, no user info, a host is required. `what` names the URL in
    the error.
    """
    try:
        parts = urlsplit(url)
        host = parts.hostname or ""
    except ValueError as exc:
        raise TokenError(f"{what} is not a valid URL") from exc
    if not host or parts.username is not None or parts.password is not None:
        raise TokenError(f"{what} must be an absolute URL with a host and no user info")
    if parts.scheme == "https" or (parts.scheme == "http" and host in LOOPBACK_HOSTS):
        return url
    raise TokenError(f"{what} must use https (http only for a loopback host)")


def load_client_secret(cfg: Config, section: str = DEFAULT_SECRET_SECTION) -> str:
    """Return the client secret from the env var named by `client_secret_env`, else the file
    named by `client_secret_file` in `section`."""
    env_name = cfg.get(section, "client_secret_env")
    if env_name:
        value = os.environ.get(env_name, "")
        if value:
            return value
    file_path = cfg.get(section, "client_secret_file")
    if file_path:
        try:
            with open(file_path, encoding="utf-8") as fh:
                value = fh.read().strip()
        except OSError as exc:
            raise TokenError(
                f"cannot read client secret file named by {section}.client_secret_file"
            ) from exc
        if value:
            return value
    raise TokenError(
        f"no client secret: set env var named by {section}.client_secret_env or {section}.client_secret_file"
    )


class TokenSource:
    """Fetch and cache a client-credentials access token for one client id, scope, audience and resource.

    Empty scope, audience or resource are left out of the token request.
    """

    def __init__(
        self,
        cfg: Config,
        client_id: str,
        scope: str,
        resource: str,
        *,
        audience: str = "",
        section: str = DEFAULT_SECRET_SECTION,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self._cfg = cfg
        self._client_id = client_id
        self._scope = scope
        self._resource = resource
        self._audience = audience
        self._section = section
        self._clock = clock
        self._timeout = float(cfg.get("learn_api", "http_timeout_seconds"))
        self._leeway = float(cfg.get("learn_api", "token_leeway_seconds"))
        self._endpoint: str | None = None
        self._token: str | None = None
        self._expires_at = 0.0

    def get(self) -> str:
        """Return a valid access token, refreshing it when the cache is empty or near expiry."""
        now = self._clock()
        if self._token is not None and now < self._expires_at:
            return self._token
        token, expires_in = self._request_token()
        self._token = token
        self._expires_at = now + expires_in - self._leeway
        return token

    def forget(self) -> None:
        """Drop the cached token so the next `get` fetches a new one (after the server rejected it)."""
        self._token = None
        self._expires_at = 0.0

    def _token_endpoint(self) -> str:
        if self._endpoint is None:
            endpoint: str = self._cfg.get("learn_api", "token_endpoint") or self._discover()
            self._endpoint = checked_endpoint(endpoint)
        return self._endpoint

    def _discover(self) -> str:
        issuer = self._cfg.get("oidc", "issuer").rstrip("/")
        if not issuer:
            raise TokenError("no token endpoint: set learn_api.token_endpoint or oidc.issuer")
        checked_endpoint(issuer, "oidc.issuer")
        document = self._get_json(issuer + DISCOVERY_SUFFIX, "issuer discovery")
        endpoint = document.get("token_endpoint") if isinstance(document, dict) else None
        if not isinstance(endpoint, str) or not endpoint:
            raise TokenError("issuer discovery document has no token_endpoint")
        # The client secret is sent to this URL: a discovery document must not redirect it to another host.
        if urlsplit(endpoint).hostname != urlsplit(issuer).hostname:
            raise TokenError(
                "discovered token_endpoint is on another host than oidc.issuer: set learn_api.token_endpoint"
            )
        return endpoint

    def _get_json(self, url: str, what: str) -> object:
        try:
            response = httpx.get(url, timeout=self._timeout)
        except httpx.HTTPError as exc:
            raise TokenUnavailable(f"{what} request failed: {type(exc).__name__}") from exc
        if response.status_code >= 500:
            raise TokenUnavailable(f"{what} failed: HTTP {response.status_code}")
        if response.status_code != 200:
            raise TokenError(f"{what} failed: HTTP {response.status_code}")
        try:
            return response.json()
        except ValueError as exc:
            raise TokenError(f"{what} returned invalid JSON") from exc

    def _request_token(self) -> tuple[str, float]:
        # RFC 6749 2.3.1: client id and secret are form-urlencoded, then sent as HTTP Basic.
        secret = load_client_secret(self._cfg, self._section)
        credentials = f"{quote_plus(self._client_id)}:{quote_plus(secret)}"
        headers = {
            "Authorization": "Basic "
            + base64.b64encode(credentials.encode("ascii")).decode("ascii")
        }
        form = {"grant_type": "client_credentials"}
        if self._scope:
            form["scope"] = self._scope
        if self._audience:
            form["audience"] = self._audience
        if self._resource:
            form["resource"] = self._resource
        try:
            response = httpx.post(
                self._token_endpoint(), data=form, headers=headers, timeout=self._timeout
            )
        except httpx.HTTPError as exc:
            raise TokenUnavailable(f"token request failed: {type(exc).__name__}") from exc
        if response.status_code >= 500:
            raise TokenUnavailable(f"token request failed: HTTP {response.status_code}")
        if response.status_code != 200:
            raise TokenError(f"token request failed: HTTP {response.status_code}")
        try:
            body = response.json()
        except ValueError as exc:
            raise TokenError("token response is not JSON") from exc
        token = body.get("access_token") if isinstance(body, dict) else None
        expires_in = body.get("expires_in") if isinstance(body, dict) else None
        if not isinstance(token, str) or not token:
            raise TokenError("token response has no access_token")
        if isinstance(expires_in, bool) or not isinstance(expires_in, (int, float)):
            raise TokenError("token response has no numeric expires_in")
        return token, float(expires_in)
