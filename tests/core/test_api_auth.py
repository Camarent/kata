"""API auth: current user (OIDC bearer) against a real migrated Postgres."""

from __future__ import annotations

import json
from typing import Any

import jwt
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient
from kata_core.api.app import create_app
from kata_core.api.deps import get_conn, get_validator, machine_or_user
from kata_core.auth.oidc import Claims, OidcValidator
from kata_core.config import Config
from support.oidc import FAR_FUTURE, FakeOidcValidator, bearer_and_user
from support.scratch_db import ScratchDatabase


def test_me_returns_the_oidc_user(client: TestClient, db: ScratchDatabase) -> None:
    uid, headers = bearer_and_user(db, "ana")
    me = client.get("/auth/me", headers=headers)
    assert me.status_code == 200
    assert me.json() == {"user_id": uid, "name": "ana"}


def test_me_without_header_is_401(client: TestClient) -> None:
    resp = client.get("/auth/me")
    assert resp.status_code == 401
    assert "detail" in resp.json()


def test_enrol_route_is_gone(client: TestClient) -> None:
    assert client.post("/auth/enrol", json={"code": "x", "label": "phone"}).status_code == 404


class _ClaimsValidator:
    """Fake validator for `claims:<sub>|<name>` tokens: the name becomes the `name` claim."""

    def validate(self, token: str) -> Claims | None:
        if not token.startswith("claims:"):
            return None
        sub, _, name = token[len("claims:") :].partition("|")
        claims: dict[str, Any] = {"sub": sub, "name": name}
        return Claims(sub, "https://issuer.test", "kata-test", FAR_FUTURE, claims)


def _app_for(db: ScratchDatabase, cfg: Config, validator: Any) -> FastAPI:
    """The full API app with the test database and the given validator."""
    app = create_app(cfg)

    def _test_conn() -> Any:
        with db.connect() as conn:
            yield conn

    app.dependency_overrides[get_conn] = _test_conn
    app.dependency_overrides[get_validator] = lambda: validator
    return app


def test_oidc_interactive_token_auto_provisions_user(db: ScratchDatabase, cfg: Config) -> None:
    app = _app_for(db, cfg, _ClaimsValidator())
    with TestClient(app) as http:
        resp = http.get("/auth/me", headers={"Authorization": "Bearer claims:sub-ana|Ana Lopes"})
    assert resp.status_code == 200
    assert resp.json()["name"] == "Ana Lopes"
    with db.connect() as conn:
        row = conn.execute("SELECT name FROM users WHERE oidc_sub = %s", ("sub-ana",)).fetchone()
    assert row is not None
    assert row[0] == "Ana Lopes"


def test_oidc_first_sight_bearer_creates_user_row(db: ScratchDatabase, cfg: Config) -> None:
    app = _app_for(db, cfg, FakeOidcValidator())
    with TestClient(app) as http:
        resp = http.get("/auth/me", headers={"Authorization": "Bearer fake-oidc:sub-first-sight"})
    assert resp.status_code == 200
    with db.connect() as conn:
        row = conn.execute(
            "SELECT id FROM users WHERE oidc_sub = %s", ("sub-first-sight",)
        ).fetchone()
    assert row is not None


def test_oidc_machine_token_is_403_and_creates_no_user(db: ScratchDatabase, cfg: Config) -> None:
    app = _app_for(db, cfg, FakeOidcValidator())
    with TestClient(app) as http:
        resp = http.get("/auth/me", headers={"Authorization": "Bearer fake-oidc:client-svc"})
    assert resp.status_code == 403
    with db.connect() as conn:
        row = conn.execute("SELECT id FROM users WHERE oidc_sub = %s", ("client-svc",)).fetchone()
    assert row is None


def test_oidc_empty_machine_prefix_refuses_every_bearer(db: ScratchDatabase, cfg: Config) -> None:
    """No `machine_sub_prefix` means machine tokens cannot be told apart: fail closed, create no user."""
    oidc = {**cfg.sections["oidc"], "machine_sub_prefix": ""}
    no_prefix = Config(sections={**cfg.sections, "oidc": oidc})
    app = _app_for(db, no_prefix, FakeOidcValidator())
    with TestClient(app) as http:
        resp = http.get("/auth/me", headers={"Authorization": "Bearer fake-oidc:client-svc"})
    assert resp.status_code == 503
    with db.connect() as conn:
        row = conn.execute("SELECT id FROM users WHERE oidc_sub = %s", ("client-svc",)).fetchone()
    assert row is None


def test_oidc_bad_token_and_missing_bearer_are_401(db: ScratchDatabase, cfg: Config) -> None:
    app = _app_for(db, cfg, FakeOidcValidator())
    with TestClient(app) as http:
        assert http.get("/auth/me", headers={"Authorization": "Bearer nonsense"}).status_code == 401
        assert http.get("/auth/me").status_code == 401


def test_unlisted_audience_401(db: ScratchDatabase, cfg: Config) -> None:
    """A real signed token whose `aud` is not in oidc.audiences is refused before any user is made."""
    issuer = "https://idp.test"
    private = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    jwk = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(private.public_key()))
    jwk.update({"kid": "k1", "alg": "RS256", "use": "sig"})
    jwks = json.dumps({"keys": [jwk]}).encode()
    oidc = {**cfg.sections["oidc"], "issuer": issuer, "audience": "", "audiences": ["kata-api"]}
    listed_cfg = Config(sections={**cfg.sections, "oidc": oidc})
    validator = OidcValidator(listed_cfg, fetch=lambda _url: jwks)
    payload = {"sub": "stranger", "iss": issuer, "aud": "other-api", "exp": FAR_FUTURE}
    token = jwt.encode(payload, private, algorithm="RS256", headers={"typ": "at+jwt", "kid": "k1"})
    app = _app_for(db, listed_cfg, validator)
    with TestClient(app) as http:
        resp = http.get("/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert resp.status_code == 401
    with db.connect() as conn:
        row = conn.execute("SELECT id FROM users WHERE oidc_sub = %s", ("stranger",)).fetchone()
    assert row is None


def test_oidc_empty_issuer_is_401(db: ScratchDatabase, cfg: Config) -> None:
    assert not cfg.get("oidc", "issuer")
    app = _app_for(db, cfg, OidcValidator(cfg))
    with TestClient(app) as http:
        resp = http.get("/auth/me", headers={"Authorization": "Bearer fake-oidc:someone"})
    assert resp.status_code == 401


def test_machine_or_user_allows_machine_only_on_listed_routes(
    db: ScratchDatabase, cfg: Config
) -> None:
    listed = str(cfg.get("oidc", "machine_routes")[0])
    app = FastAPI()
    app.state.cfg = cfg

    def _test_conn() -> Any:
        with db.connect() as conn:
            yield conn

    app.dependency_overrides[get_conn] = _test_conn
    app.dependency_overrides[get_validator] = lambda: FakeOidcValidator()

    listed_dep = Depends(machine_or_user(listed))
    unlisted_dep = Depends(machine_or_user("not.a.listed.route"))

    @app.get("/listed")
    def listed_route(ctx: Any = listed_dep) -> dict[str, Any]:
        return {"machine": ctx.machine}

    @app.get("/unlisted")
    def unlisted_route(ctx: Any = unlisted_dep) -> dict[str, Any]:
        return {"machine": ctx.machine}

    headers = {"Authorization": "Bearer fake-oidc:client-svc"}
    with TestClient(app) as http:
        ok = http.get("/listed", headers=headers)
        assert ok.status_code == 200
        assert ok.json() == {"machine": True}
        assert http.get("/unlisted", headers=headers).status_code == 403
        assert http.get("/unlisted").status_code == 401
