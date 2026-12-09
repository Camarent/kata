"""Fake OIDC validator for tests: bearer tokens of the form `fake-oidc:<sub>` pass as that subject.

No signature is checked, so tests never touch a real issuer or JWKS. The real validator is
covered by its own tests (auth/oidc.py).
"""

from __future__ import annotations

from typing import Any

import psycopg
from kata_core.auth.oidc import Claims
from kata_core.config import Config
from kata_core.storage.users import create_user

from support.scratch_db import ScratchDatabase

FAKE_PREFIX = "fake-oidc:"
FAR_FUTURE = 4102444800.0  # 2100-01-01 UTC, later than any test clock


class FakeOidcValidator:
    """Stands in for kata_core.auth.oidc.OidcValidator in the API app (see tests/core/conftest.py)."""

    def validate(self, token: str) -> Claims | None:
        if not token.startswith(FAKE_PREFIX):
            return None
        sub = token[len(FAKE_PREFIX) :]
        if not sub:
            return None
        return Claims(
            subject=sub,
            issuer="https://issuer.test",
            audience="kata-test",
            expires_at=FAR_FUTURE,
            claims={"sub": sub, "iss": "https://issuer.test", "aud": "kata-test"},
        )


def worker_headers(cfg: Config) -> dict[str, str]:
    """The worker's machine token: the fake OIDC prefix plus the configured machine subject prefix."""
    prefix = cfg.get("oidc", "machine_sub_prefix")
    return {"Authorization": f"Bearer {FAKE_PREFIX}{prefix}worker"}


def bearer_for(db: ScratchDatabase, name: str) -> dict[str, str]:
    """Create user `name` (or reuse it), link it to subject `sub-<id>`, return the bearer header."""
    return bearer_and_user(db, name)[1]


def bearer_and_user(db: ScratchDatabase, name: str) -> tuple[int, dict[str, str]]:
    """Like bearer_for, also returning the user id."""
    with db.connect() as conn:
        uid = _user_id(conn, name)
        conn.execute("UPDATE users SET oidc_sub = %s WHERE id = %s", (f"sub-{uid}", uid))
    return uid, {"Authorization": f"Bearer {FAKE_PREFIX}sub-{uid}"}


def _user_id(conn: psycopg.Connection[Any], name: str) -> int:
    row = conn.execute("SELECT id FROM users WHERE name = %s", (name,)).fetchone()
    return int(row[0]) if row is not None else create_user(conn, name)
