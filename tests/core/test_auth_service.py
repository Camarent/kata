"""Auth service and admin CLI against a real migrated Postgres, plus the OIDC bearer dependencies."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient
from kata_core.api.app import create_app
from kata_core.api.deps import get_conn, get_validator, machine_or_user
from kata_core.auth.admin import AdminError, run
from kata_core.auth.oidc import Claims, OidcValidator
from kata_core.auth.service import (
    DeviceGrant,
    TokenAuthenticator,
    authenticate,
    hash_secret,
    new_enrolment,
    redeem,
    revoke,
)
from kata_core.config import Config
from kata_core.storage.users import create_user
from support.oidc import FAR_FUTURE, FakeOidcValidator
from support.scratch_db import ScratchDatabase

NOW = datetime(2026, 11, 13, 12, 0, tzinfo=UTC)


def _enrol_and_redeem(db: ScratchDatabase, cfg: Config, name: str) -> tuple[int, str]:
    """Create user `name`, issue a code, redeem it. Return (user_id, raw device token)."""
    with db.connect() as conn:
        uid = create_user(conn, name)
        code = new_enrolment(conn, uid, cfg, NOW)
    with db.connect() as conn:
        token = redeem(conn, code, "phone", NOW)
    assert token is not None
    return uid, token


def test_redeem_token_authenticates(db: ScratchDatabase, cfg: Config) -> None:
    uid, token = _enrol_and_redeem(db, cfg, "ana")
    with db.connect() as conn:
        grant = authenticate(conn, token)
    assert grant is not None
    assert grant.user_id == uid
    assert isinstance(grant, DeviceGrant)


def test_code_reuse_returns_none(db: ScratchDatabase, cfg: Config) -> None:
    with db.connect() as conn:
        uid = create_user(conn, "ben")
        code = new_enrolment(conn, uid, cfg, NOW)
        assert redeem(conn, code, "phone", NOW) is not None
        assert redeem(conn, code, "tablet", NOW) is None


def test_expired_code_returns_none(db: ScratchDatabase, cfg: Config) -> None:
    with db.connect() as conn:
        uid = create_user(conn, "cy")
        code = new_enrolment(conn, uid, cfg, NOW - timedelta(days=2))
        assert redeem(conn, code, "phone", NOW) is None


def test_unknown_code_returns_none(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        assert redeem(conn, "no-such-code", "phone", NOW) is None


def test_wrong_token_returns_none(db: ScratchDatabase, cfg: Config) -> None:
    _enrol_and_redeem(db, cfg, "dee")
    with db.connect() as conn:
        assert authenticate(conn, "not-a-real-token") is None


def test_revoked_token_returns_none(db: ScratchDatabase, cfg: Config) -> None:
    _, token = _enrol_and_redeem(db, cfg, "eli")
    with db.connect() as conn:
        grant = authenticate(conn, token)
        assert grant is not None
        assert revoke(conn, grant.device_id) is True
        assert authenticate(conn, token) is None


def test_token_authenticator_seam(db: ScratchDatabase, cfg: Config) -> None:
    _, token = _enrol_and_redeem(db, cfg, "fay")
    with db.connect() as conn:
        assert TokenAuthenticator().authenticate(conn, token) == authenticate(conn, token)
        assert TokenAuthenticator().authenticate(conn, "nope") is None


def test_db_holds_no_raw_code_or_token(db: ScratchDatabase, cfg: Config) -> None:
    with db.connect() as conn:
        uid = create_user(conn, "gus")
        code = new_enrolment(conn, uid, cfg, NOW)
        token = redeem(conn, code, "phone", NOW)
    assert token is not None
    with db.connect() as conn:
        codes = conn.execute("SELECT * FROM enrolment_codes").fetchall()
        devices = conn.execute("SELECT * FROM devices").fetchall()
    assert code not in repr(codes)
    assert token not in repr(devices)
    assert code not in repr(devices)
    assert hash_secret(code) in repr(codes)
    assert hash_secret(token) in repr(devices)


def test_admin_create_enrol_revoke(db: ScratchDatabase, cfg: Config) -> None:
    with db.connect() as conn:
        out = run(conn, ["create-user", "hal"], cfg, NOW)
        assert out.startswith("created user ")
        out = run(conn, ["enrol", "hal"], cfg, NOW)
        code = out.rsplit(": ", 1)[1]
        token = redeem(conn, code, "phone", NOW)
        assert token is not None
        grant = authenticate(conn, token)
        assert grant is not None
        assert run(conn, ["revoke", str(grant.device_id)], cfg, NOW) == (
            f"revoked device {grant.device_id}"
        )
        assert authenticate(conn, token) is None


def test_admin_unknown_user_and_device_fail(db: ScratchDatabase, cfg: Config) -> None:
    with db.connect() as conn:
        with pytest.raises(AdminError):
            run(conn, ["enrol", "nobody"], cfg, NOW)
        with pytest.raises(AdminError):
            run(conn, ["revoke", "999999"], cfg, NOW)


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


def test_oidc_empty_issuer_is_401(db: ScratchDatabase, cfg: Config) -> None:
    assert not cfg.get("oidc", "issuer")
    app = _app_for(db, cfg, OidcValidator(cfg))
    with TestClient(app) as http:
        resp = http.get("/auth/me", headers={"Authorization": "Bearer fake-oidc:someone"})
    assert resp.status_code == 401


def test_machine_or_user_allows_machine_only_on_listed_routes(db: ScratchDatabase, cfg: Config) -> None:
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
