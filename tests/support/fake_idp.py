"""A fake OIDC identity provider for tests: discovery, JWKS, authorize, token and refresh over HTTP.

The server binds 127.0.0.1 only, on a free port. Signing uses one RS256 test key generated at
start; its public half is served at the JWKS endpoint, so core's real validator can check the tokens.
The authorize step is automatic: it redirects straight back with a code. The token endpoint checks
the PKCE S256 verifier against the challenge sent at authorize time.
"""

from __future__ import annotations

import base64
import hashlib
import json
import secrets
import threading
import time
from collections.abc import Mapping
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any
from urllib.parse import parse_qs, urlencode, urlsplit

import jwt
from cryptography.hazmat.primitives.asymmetric import rsa

FAKE_IDP_HOST = "127.0.0.1"
KEY_SIZE_BITS = 2048
PUBLIC_EXPONENT = 65537
KEY_ID = "fake-idp-test-key"
ACCESS_TOKEN_TYPE = "at+jwt"
ACCESS_TOKEN_SECONDS = 300
CLIENT_ID = "fake-idp-client"
SHUTDOWN_JOIN_SECONDS = 10
HTTP_OK = 200
HTTP_FOUND = 302
HTTP_BAD_REQUEST = 400
HTTP_NOT_FOUND = 404
JSON_TYPE = "application/json"
# The token endpoint answers on the discovery path and on the Pocket ID path the extension posts to
# (OIDC_TOKEN_PATH in extension/src/config.ts).
TOKEN_PATHS = ("/token", "/api/oidc/token")
# The key set answers on the discovery path and on the path core's validator fetches (JWKS_PATH in
# core/kata_core/auth/oidc.py).
JWKS_PATHS = ("/jwks", "/.well-known/jwks.json")


def _b64url_int(value: int) -> str:
    raw = value.to_bytes((value.bit_length() + 7) // 8, "big")
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _s256(verifier: str) -> str:
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")


class FakeIdp:
    """An in-process OIDC provider. Use `start` and `stop`, or the `running` context manager."""

    def __init__(self, audience: str, subject: str = "fake-user") -> None:
        self.audience = audience
        self.subject = subject
        self.issuer = ""
        self._key = rsa.generate_private_key(
            public_exponent=PUBLIC_EXPONENT, key_size=KEY_SIZE_BITS
        )
        self._codes: dict[str, tuple[str, str]] = {}
        self._refresh_tokens: set[str] = set()
        self._server: ThreadingHTTPServer | None = None
        self._thread: threading.Thread | None = None

    def start(self) -> FakeIdp:
        self._server = ThreadingHTTPServer((FAKE_IDP_HOST, 0), self._handler())
        port = self._server.server_address[1]
        self.issuer = f"http://{FAKE_IDP_HOST}:{port}"
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        self._thread.start()
        return self

    def stop(self) -> None:
        if self._server is None:
            return
        self._server.shutdown()
        self._server.server_close()
        if self._thread is not None:
            self._thread.join(timeout=SHUTDOWN_JOIN_SECONDS)
        self._server = None
        self._thread = None

    def config(self) -> dict[str, Any]:
        """The [oidc] section for a core config: issuer and the accepted audience, as core reads them."""
        return {
            "issuer": self.issuer,
            "audience": self.audience,
            "audiences": [self.audience],
            "token_typ": ACCESS_TOKEN_TYPE,
            "extension_client_id": CLIENT_ID,
        }

    def jwks(self) -> dict[str, Any]:
        public = self._key.public_key().public_numbers()
        jwk = {
            "kty": "RSA",
            "use": "sig",
            "alg": "RS256",
            "kid": KEY_ID,
            "n": _b64url_int(public.n),
            "e": _b64url_int(public.e),
        }
        return {"keys": [jwk]}

    def _sign(self, claims: dict[str, Any], typ: str) -> str:
        headers = {"kid": KEY_ID, "typ": typ}
        return jwt.encode(claims, self._key, algorithm="RS256", headers=headers)

    def _tokens(self, subject: str, client_id: str) -> dict[str, Any]:
        now = int(time.time())
        access = self._sign(
            {
                "iss": self.issuer,
                "sub": subject,
                "aud": self.audience,
                "iat": now,
                "exp": now + ACCESS_TOKEN_SECONDS,
            },
            ACCESS_TOKEN_TYPE,
        )
        identity = self._sign(
            {
                "iss": self.issuer,
                "sub": subject,
                "aud": client_id,
                "iat": now,
                "exp": now + ACCESS_TOKEN_SECONDS,
            },
            "JWT",
        )
        refresh = secrets.token_urlsafe(24)
        self._refresh_tokens.add(refresh)
        return {
            "token_type": "Bearer",
            "expires_in": ACCESS_TOKEN_SECONDS,
            "access_token": access,
            "id_token": identity,
            "refresh_token": refresh,
        }

    def _handler(self) -> type[BaseHTTPRequestHandler]:
        idp = self

        class _IdpHandler(BaseHTTPRequestHandler):
            def do_GET(self) -> None:
                parts = urlsplit(self.path)
                query = {k: v[0] for k, v in parse_qs(parts.query).items()}
                if parts.path == "/.well-known/openid-configuration":
                    self._json(HTTP_OK, idp._discovery())
                elif parts.path in JWKS_PATHS:
                    self._json(HTTP_OK, idp.jwks())
                elif parts.path == "/authorize":
                    self._authorize(query)
                else:
                    self._json(HTTP_NOT_FOUND, {"error": "not_found"})

            def do_POST(self) -> None:
                length = int(self.headers.get("Content-Length") or 0)
                form = {
                    k: v[0] for k, v in parse_qs(self.rfile.read(length).decode("utf-8")).items()
                }
                if urlsplit(self.path).path not in TOKEN_PATHS:
                    self._json(HTTP_NOT_FOUND, {"error": "not_found"})
                    return
                status, body = idp._token_grant(form)
                self._json(status, body)

            def _authorize(self, query: Mapping[str, str]) -> None:
                if (
                    query.get("response_type") != "code"
                    or query.get("code_challenge_method") != "S256"
                ):
                    self._json(HTTP_BAD_REQUEST, {"error": "invalid_request"})
                    return
                code = secrets.token_urlsafe(24)
                idp._codes[code] = (query.get("code_challenge", ""), query.get("redirect_uri", ""))
                params = {"code": code, "state": query.get("state", "")}
                location = f"{query.get('redirect_uri', '')}?{urlencode(params)}"
                self.send_response(HTTP_FOUND)
                self.send_header("Location", location)
                self.send_header("Content-Length", "0")
                self.end_headers()

            def _json(self, status: int, body: Any) -> None:
                raw = json.dumps(body).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", JSON_TYPE)
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def log_message(self, format: str, *args: Any) -> None:
                return

        return _IdpHandler

    def _discovery(self) -> dict[str, Any]:
        return {
            "issuer": self.issuer,
            "authorization_endpoint": f"{self.issuer}/authorize",
            "token_endpoint": f"{self.issuer}/token",
            "jwks_uri": f"{self.issuer}/jwks",
            "response_types_supported": ["code"],
            "code_challenge_methods_supported": ["S256"],
            "id_token_signing_alg_values_supported": ["RS256"],
        }

    def _token_grant(self, form: Mapping[str, str]) -> tuple[int, dict[str, Any]]:
        grant = form.get("grant_type")
        if grant == "authorization_code":
            entry = self._codes.pop(form.get("code", ""), None)
            if entry is None:
                return HTTP_BAD_REQUEST, {"error": "invalid_grant"}
            challenge, redirect_uri = entry
            if (
                form.get("redirect_uri") != redirect_uri
                or _s256(form.get("code_verifier", "")) != challenge
            ):
                return HTTP_BAD_REQUEST, {"error": "invalid_grant"}
            return HTTP_OK, self._tokens(self.subject, form.get("client_id", CLIENT_ID))
        if grant == "refresh_token":
            refresh = form.get("refresh_token", "")
            if refresh not in self._refresh_tokens:
                return HTTP_BAD_REQUEST, {"error": "invalid_grant"}
            return HTTP_OK, self._tokens(self.subject, form.get("client_id", CLIENT_ID))
        if grant == "client_credentials":
            # Machine caller: the subject carries the "client-" prefix the core's
            # oidc.machine_sub_prefix expects, so the token reads as a machine, not a user.
            client = form.get("client_id", CLIENT_ID)
            return HTTP_OK, self._tokens(f"client-{client}", client)
        return HTTP_BAD_REQUEST, {"error": "unsupported_grant_type"}
