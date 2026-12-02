"""API import: upload a skill list, then read the caller's marks, against a real migrated Postgres."""

from __future__ import annotations

from datetime import UTC, datetime

from fastapi.testclient import TestClient
from kata_core.config import Config
from support.oidc import bearer_for
from support.scratch_db import ScratchDatabase

NOW = datetime.now(UTC)  # the API checks tokens against the real clock

GOOD_LIST = "Languages / Python\nLanguages / Rust = Rustlang\n# a comment\n\nMaths / Algebra\n"
BAD_LIST = "Languages / Python\nno separator here\n"


def _user_token(client: TestClient, db: ScratchDatabase, cfg: Config, name: str) -> dict[str, str]:
    """Create user `name`, sign in the user, return the bearer header."""
    return bearer_for(db, name)


def test_import_then_marks_list_for_caller_only(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana = _user_token(client, db, cfg, "ana")
    bob = _user_token(client, db, cfg, "bob")
    resp = client.post("/import", content=GOOD_LIST.encode("utf-8"), headers=ana)
    assert resp.status_code == 200
    assert resp.json() == {"created_topics": 3, "marked": 3}
    ana_marks = client.get("/marks", headers=ana)
    assert ana_marks.status_code == 200
    assert len(ana_marks.json()) == 3
    assert {m["status"] for m in ana_marks.json()} == {"known"}
    assert client.get("/marks", headers=bob).json() == []


def test_bad_line_is_422_with_line_number_and_no_change(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana = _user_token(client, db, cfg, "ana")
    assert client.post("/import", content=GOOD_LIST.encode("utf-8"), headers=ana).status_code == 200
    before = client.get("/marks", headers=ana).json()
    resp = client.post("/import", content=BAD_LIST.encode("utf-8"), headers=ana)
    assert resp.status_code == 422
    assert resp.json()["detail"]["line"] == 2
    assert client.get("/marks", headers=ana).json() == before


def test_bad_line_in_fresh_import_leaves_no_marks(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana = _user_token(client, db, cfg, "ana")
    resp = client.post("/import", content=BAD_LIST.encode("utf-8"), headers=ana)
    assert resp.status_code == 422
    assert client.get("/marks", headers=ana).json() == []


def test_non_utf8_body_is_422(client: TestClient, db: ScratchDatabase, cfg: Config) -> None:
    ana = _user_token(client, db, cfg, "ana")
    resp = client.post("/import", content="Maths / Algèbre".encode("latin-1"), headers=ana)
    assert resp.status_code == 422
    assert client.get("/marks", headers=ana).json() == []


def test_import_without_token_is_401(client: TestClient) -> None:
    resp = client.post("/import", content=GOOD_LIST.encode("utf-8"))
    assert resp.status_code == 401
    assert "detail" in resp.json()


def test_nul_byte_is_422_and_nothing_is_stored(client: TestClient, db: ScratchDatabase, cfg: Config) -> None:
    ana = _user_token(client, db, cfg, "ana")
    resp = client.post("/import", content=b"Maths / Alg\x00bre", headers=ana)
    assert resp.status_code == 422
    assert client.get("/marks", headers=ana).json() == []


def test_body_over_cap_is_413(client: TestClient, db: ScratchDatabase, cfg: Config) -> None:
    ana = _user_token(client, db, cfg, "ana")
    cap = int(cfg.get("importing", "max_bytes"))
    resp = client.post("/import", content=b"a" * (cap + 1), headers=ana)
    assert resp.status_code == 413
