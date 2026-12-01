"""Tests for the fake OIDC identity provider in support.fake_idp."""

from __future__ import annotations

import base64
import hashlib
import secrets
from collections.abc import Iterator
from typing import Any
from urllib.parse import parse_qs, urlsplit

import httpx
import jwt
import pytest

from support.fake_idp import ACCESS_TOKEN_TYPE, CLIENT_ID, FakeIdp

AUDIENCE = "kata-test-audience"
REDIRECT_URI = "http://127.0.0.1:9/callback"


@pytest.fixture
def idp() -> Iterator[FakeIdp]:
    server = FakeIdp(audience=AUDIENCE).start()
    try:
        yield server
    finally:
        server.stop()


def _pkce() -> tuple[str, str]:
    verifier = secrets.token_urlsafe(48)
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    return verifier, base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")


def _authorize(idp: FakeIdp, challenge: str) -> str:
    params = {
        "response_type": "code",
        "client_id": CLIENT_ID,
        "redirect_uri": REDIRECT_URI,
        "state": "xyz",
        "code_challenge": challenge,
        "code_challenge_method": "S256",
    }
    response = httpx.get(f"{idp.issuer}/authorize", params=params, follow_redirects=False)
    assert response.status_code == 302
    query = parse_qs(urlsplit(response.headers["location"]).query)
    assert query["state"] == ["xyz"]
    return query["code"][0]


def _token(idp: FakeIdp, data: dict[str, str]) -> httpx.Response:
    return httpx.post(f"{idp.issuer}/token", data={"client_id": CLIENT_ID, **data})


def _exchange(idp: FakeIdp, code: str, verifier: str) -> httpx.Response:
    return _token(
        idp,
        {
            "grant_type": "authorization_code",
            "code": code,
            "code_verifier": verifier,
            "redirect_uri": REDIRECT_URI,
        },
    )


def test_discovery_and_jwks_serve_the_signing_key(idp: FakeIdp) -> None:
    discovery: dict[str, Any] = httpx.get(f"{idp.issuer}/.well-known/openid-configuration").json()
    assert discovery["issuer"] == idp.issuer
    assert discovery["token_endpoint"] == f"{idp.issuer}/token"
    jwks: dict[str, Any] = httpx.get(discovery["jwks_uri"]).json()
    assert [key["alg"] for key in jwks["keys"]] == ["RS256"]


def test_server_binds_loopback_only(idp: FakeIdp) -> None:
    assert idp.issuer.startswith("http://127.0.0.1:")


def test_wrong_verifier_gets_400(idp: FakeIdp) -> None:
    _, challenge = _pkce()
    code = _authorize(idp, challenge)
    response = _exchange(idp, code, "not-the-verifier")
    assert response.status_code == 400
    assert response.json()["error"] == "invalid_grant"


def test_good_flow_returns_signed_tokens(idp: FakeIdp) -> None:
    verifier, challenge = _pkce()
    code = _authorize(idp, challenge)
    response = _exchange(idp, code, verifier)
    assert response.status_code == 200
    body = response.json()
    header = jwt.get_unverified_header(body["access_token"])
    assert header["typ"] == ACCESS_TOKEN_TYPE
    public_key = idp._key.public_key()
    claims = jwt.decode(body["access_token"], public_key, algorithms=["RS256"], audience=AUDIENCE)
    assert claims["iss"] == idp.issuer
    assert claims["sub"] == "fake-user"
    identity = jwt.decode(body["id_token"], public_key, algorithms=["RS256"], audience=CLIENT_ID)
    assert identity["sub"] == "fake-user"


def test_code_is_single_use(idp: FakeIdp) -> None:
    verifier, challenge = _pkce()
    code = _authorize(idp, challenge)
    assert _exchange(idp, code, verifier).status_code == 200
    assert _exchange(idp, code, verifier).status_code == 400


def test_refresh_grant_returns_new_tokens(idp: FakeIdp) -> None:
    verifier, challenge = _pkce()
    first = _exchange(idp, _authorize(idp, challenge), verifier).json()
    response = _token(idp, {"grant_type": "refresh_token", "refresh_token": first["refresh_token"]})
    assert response.status_code == 200
    refreshed = response.json()
    assert refreshed["access_token"]
    assert refreshed["refresh_token"]
    public_key = idp._key.public_key()
    jwt.decode(refreshed["access_token"], public_key, algorithms=["RS256"], audience=AUDIENCE)


def test_unknown_refresh_token_gets_400(idp: FakeIdp) -> None:
    response = _token(idp, {"grant_type": "refresh_token", "refresh_token": "nope"})
    assert response.status_code == 400


def test_config_returns_core_oidc_section(idp: FakeIdp) -> None:
    config = idp.config()
    assert config["issuer"] == idp.issuer
    assert config["audiences"] == [AUDIENCE]
    assert config["token_typ"] == ACCESS_TOKEN_TYPE
