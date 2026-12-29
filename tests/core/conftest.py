"""Live Postgres fixtures: session config, a throwaway database per test, and one per module (module_db)."""

from __future__ import annotations

import sys
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import psycopg
import pytest
from fastapi.testclient import TestClient
from kata_core.api.app import create_app
from kata_core.api.deps import get_conn, get_validator
from kata_core.config import Config, load_config, process_config
from kata_core.relay import service as relay_service
from kata_core.storage.provision import connect

TESTS_DIR = Path(__file__).resolve().parents[1]
WORKER_DIR = TESTS_DIR.parent / "worker"
# test_worker_scan_match.py lives here (the tier pin keeps tests/worker unmarked) and imports kata_worker
for _path in (str(TESTS_DIR), str(WORKER_DIR)):
    if _path not in sys.path:
        sys.path.insert(0, _path)

from support.oidc import FakeOidcValidator  # noqa: E402 - sys.path set above
from support.scratch_db import (  # noqa: E402 - sys.path set above
    CREATED_DB_NAMES,
    ScratchDatabase,
    acquire_pooled_database,
    close_scratch_database,
    drop_pooled_database,
    drop_template_database,
    open_scratch_database,
    release_pooled_database,
    truncate_rows,
)


@pytest.fixture
def no_polls(monkeypatch: pytest.MonkeyPatch) -> None:
    """Empty the add-on poll memory, so each presence test starts with no recorded poll."""
    monkeypatch.setattr(relay_service, "_last_poll", {})


@pytest.fixture(scope="session")
def cfg() -> Config:
    """Config from KATA_CONFIG. Fails, does not skip, when Postgres is unreachable."""
    config = load_config()
    try:
        with connect(config, autocommit=True):
            pass
    except psycopg.OperationalError as exc:
        pytest.fail(f"Postgres unreachable for tests (check [database] in KATA_CONFIG): {exc}")
    return config


def list_test_databases(cfg: Config) -> list[str]:
    """Names of every database on the configured server that starts with the test prefix."""
    prefix = f"{cfg.get('database', 'name')}_t"
    with connect(cfg, autocommit=True) as conn:
        rows = conn.execute("SELECT datname FROM pg_database").fetchall()
    return sorted(str(row[0]) for row in rows if str(row[0]).startswith(prefix))


@pytest.fixture(autouse=True)
def _fresh_process_config() -> Iterator[None]:
    """Each test reads its own config: process_config is cached per process, so clear it around every test."""
    process_config.cache_clear()
    yield
    process_config.cache_clear()


@pytest.fixture(scope="session", autouse=True)
def no_leaked_test_databases() -> Iterator[None]:
    """After the whole session, no test database this run created may remain on the server.

    Other test runs sharing the server create their own databases; only this run's names count.
    Config and Postgres load only when this run actually created a database, so tests that
    never touch the database (config-only) run without KATA_CONFIG or a server.
    """
    yield
    if not CREATED_DB_NAMES:
        return
    drop_pooled_database(load_config())
    drop_template_database(load_config())
    existing = set(list_test_databases(load_config()))
    leaked = sorted(name for name in CREATED_DB_NAMES if name in existing)
    assert not leaked, f"test databases left behind: {leaked}"


@pytest.fixture
def db(cfg: Config) -> Iterator[ScratchDatabase]:
    """The pooled scratch database, emptied after the test. Released even when the test fails."""
    database = acquire_pooled_database(cfg)
    try:
        yield database
    finally:
        release_pooled_database(database)


@pytest.fixture(scope="module")
def module_db(cfg: Config) -> Iterator[ScratchDatabase]:
    """One migrated scratch database for a whole module. Its tests call truncate_rows before they start."""
    database = open_scratch_database(cfg)
    yield database
    close_scratch_database(database)


@pytest.fixture
def shared_db(module_db: ScratchDatabase) -> ScratchDatabase:
    """The module's shared database, emptied so the test starts with no rows. The only place that resets it."""
    truncate_rows(module_db)
    return module_db


@pytest.fixture
def client(db: ScratchDatabase, cfg: Config) -> Iterator[TestClient]:
    """HTTP client on the API app; requests use the test database instead of the configured one."""
    app = create_app(cfg)

    def _test_conn() -> Iterator[psycopg.Connection[Any]]:
        with db.connect() as conn:
            yield conn

    app.dependency_overrides[get_conn] = _test_conn
    app.dependency_overrides[get_validator] = FakeOidcValidator
    with TestClient(app) as http:
        yield http
