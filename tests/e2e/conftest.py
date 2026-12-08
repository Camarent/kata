"""E2E fixtures: a live core on loopback, enrolled devices, a fake model and a running worker.

Reuses the database fixtures of tests/core/conftest.py, loaded by path under a unique module name
so that it does not clash with another conftest in a whole-suite run.
"""

from __future__ import annotations

import base64
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import threading
import time
from collections.abc import Callable, Iterator
from dataclasses import replace
from pathlib import Path
from typing import Any

import httpx
import psycopg
import pytest
import uvicorn
from kata_core.api.app import create_app
from kata_core.api.deps import get_cfg, get_conn, get_validator
from kata_core.config import Config, load_config

TESTS_DIR = Path(__file__).resolve().parents[1]
REPO = TESTS_DIR.parent
WORKER_DIR = REPO / "worker"
CORE_CONFTEST = TESTS_DIR / "core" / "conftest.py"
EXTENSION = REPO / "extension"
DRIVER = TESTS_DIR / "e2e" / "driver.ts"
ESBUILD = EXTENSION / "node_modules" / ".bin" / "esbuild"
DRIVER_TIMEOUT_SECONDS = 60
SERVER_START_TIMEOUT_SECONDS = 10.0
THREAD_JOIN_TIMEOUT_SECONDS = 10.0
WORKER_USER = "worker"
WORKER_DEVICE_LABEL = "worker-device"
WORKER_SECRET_ENV = "KATA_WORKER_CLIENT_SECRET"
WORKER_SECRET = "e2e-worker-client-secret"
WORKER_TOKEN_ENDPOINT = "https://idp.example.test/token"

for _path in (str(WORKER_DIR), str(TESTS_DIR)):
    if _path not in sys.path:
        sys.path.insert(0, _path)

from fakes import fake_model as fake_model_module  # noqa: E402 - sys.path set above
from fakes.fake_model import FakeModel  # noqa: E402 - sys.path set above
from kata_core.learn import credentials  # noqa: E402 - sys.path set above
from kata_worker.loop import run_forever  # noqa: E402 - sys.path set above
from support.oidc import FakeOidcValidator, bearer_and_user  # noqa: E402 - sys.path set above

_spec = importlib.util.spec_from_file_location("kata_e2e_core_conftest", CORE_CONFTEST)
assert _spec is not None and _spec.loader is not None
_core_conftest = importlib.util.module_from_spec(_spec)
sys.modules[_spec.name] = _core_conftest
_spec.loader.exec_module(_core_conftest)

# Re-exported so pytest registers the core database fixtures for the e2e tests.
cfg = _core_conftest.cfg
db = _core_conftest.db
module_db = _core_conftest.module_db
shared_db = _core_conftest.shared_db
no_leaked_test_databases = _core_conftest.no_leaked_test_databases

# The browser harness fixtures for the browser e2e cases, loaded by path like the core conftest.
# A pytest_plugins entry in the test module would load the same file a second time under another name.
_browser_spec = importlib.util.spec_from_file_location(
    "kata_e2e_browser_conftest", TESTS_DIR / "browser" / "conftest.py"
)
assert _browser_spec is not None and _browser_spec.loader is not None
_browser_conftest = importlib.util.module_from_spec(_browser_spec)
sys.modules[_browser_spec.name] = _browser_conftest
_browser_spec.loader.exec_module(_browser_conftest)

browser_name = _browser_conftest.browser_name
color_scheme = _browser_conftest.color_scheme
driver = _browser_conftest.driver
loopback_grant = _browser_conftest.loopback_grant
page_server = _browser_conftest.page_server
granted_hosts = _browser_conftest.granted_hosts


@pytest.fixture
def live_core(cfg: Config, db: _core_conftest.ScratchDatabase) -> Iterator[str]:
    """The core app served by uvicorn on 127.0.0.1 port 0, on the scratch database. Yields its base URL."""
    app = create_app(cfg)

    def _test_conn() -> Iterator[psycopg.Connection[Any]]:
        with db.connect() as conn:
            yield conn

    app.dependency_overrides[get_conn] = _test_conn
    # The live core takes fake OIDC bearer tokens (`fake-oidc:<sub>`), no real issuer.
    app.dependency_overrides[get_validator] = FakeOidcValidator
    # The deep health check opens its own connection from the config: point it at the scratch database,
    # or the panel sees a failing health check and turns its Scan button off.
    scratch_cfg = replace(
        cfg, sections={**cfg.sections, "database": {**cfg.sections["database"], "name": db.name}}
    )
    app.dependency_overrides[get_cfg] = lambda: scratch_cfg
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=0, log_level="warning"))
    thread = threading.Thread(target=server.run, name="e2e-live-core", daemon=True)
    thread.start()
    try:
        deadline = time.monotonic() + SERVER_START_TIMEOUT_SECONDS
        while not server.started:
            if not thread.is_alive() or time.monotonic() > deadline:
                pytest.fail("live core did not start")
            time.sleep(0.01)
        port = server.servers[0].sockets[0].getsockname()[1]
        yield f"http://127.0.0.1:{port}"
    finally:
        server.should_exit = True
        thread.join(THREAD_JOIN_TIMEOUT_SECONDS)
        assert not thread.is_alive(), "live core thread did not stop"


@pytest.fixture
def enrolled(live_core: str, db: _core_conftest.ScratchDatabase) -> Callable[[str, str], str]:
    """Return enrolled(name, label): signs user `name` in and returns its bearer token (fake OIDC subject)."""

    def _enrolled(name: str, _label: str) -> str:
        _uid, headers = bearer_and_user(db, name)
        return headers["Authorization"].removeprefix("Bearer ")

    return _enrolled


@pytest.fixture
def fake_model() -> Iterator[FakeModel]:
    """A scripted OpenAI-compatible model on loopback; stopped and joined at teardown."""
    model = FakeModel()
    fake_model_module.start(model)
    try:
        yield model
    finally:
        fake_model_module.stop(model)


def _token_endpoint(token: str) -> Callable[..., httpx.Response]:
    """Stands in for the OAuth token endpoint: the worker's client-credentials request gets `token`.

    Any other URL goes to the real httpx.post.
    """
    real_post = httpx.post

    def _post(url: str, **kwargs: Any) -> httpx.Response:
        if url != WORKER_TOKEN_ENDPOINT:
            return real_post(url, **kwargs)
        assert "client_secret" not in kwargs["data"]
        # The secret travels in the HTTP Basic header (RFC 6749 2.3.1), not in the form body.
        basic = kwargs["headers"]["Authorization"].removeprefix("Basic ")
        assert base64.b64decode(basic).decode("ascii").partition(":")[2] == WORKER_SECRET
        return httpx.Response(200, json={"access_token": token, "expires_in": 300})

    return _post


@pytest.fixture
def running_worker(
    live_core: str,
    enrolled: Callable[[str, str], str],
    fake_model: FakeModel,
    monkeypatch: pytest.MonkeyPatch,
) -> Iterator[threading.Thread]:
    """The worker pull loop in a thread, using its own device of WORKER_USER. Yields the thread."""
    token = enrolled(WORKER_USER, WORKER_DEVICE_LABEL)
    # The worker authenticates with its client-credentials token source, built for real from the
    # [worker] keys. No OIDC server runs in e2e: the token endpoint answers with the worker user's fake
    # OIDC bearer, the only token the live core accepts here.
    monkeypatch.setenv(WORKER_SECRET_ENV, WORKER_SECRET)
    monkeypatch.setattr(credentials.httpx, "post", _token_endpoint(token))
    worker_cfg = load_config(
        env={
            **os.environ,
            "KATA_LEARN_API_TOKEN_ENDPOINT": WORKER_TOKEN_ENDPOINT,
            "KATA_WORKER_CORE_URL": live_core,
            "KATA_MODEL_BASE_URL": fake_model.url,
            "KATA_WORKER_POLL_INTERVAL_SECONDS": "1",
        }
    )
    stop_event = threading.Event()
    thread = threading.Thread(
        target=run_forever, args=(worker_cfg, stop_event), name="e2e-worker", daemon=True
    )
    thread.start()
    try:
        yield thread
    finally:
        stop_event.set()
        thread.join(THREAD_JOIN_TIMEOUT_SECONDS)
        assert not thread.is_alive(), "worker thread did not stop"


@pytest.fixture
def driver_js(tmp_path: Path) -> Path:
    """Bundle driver.ts with esbuild; jsdom stays inside the bundle."""
    if shutil.which("node") is None or not ESBUILD.exists():
        pytest.fail(
            "e2e tests need node on PATH and `npm ci` run in extension/ (see docs/development.md)"
        )
    out = tmp_path / "driver.mjs"
    # jsdom cannot be bundled as ESM, so it stays external; node resolves it from
    # tmp_path/node_modules, a symlink to the extension's installed modules.
    (tmp_path / "node_modules").symlink_to(EXTENSION / "node_modules", target_is_directory=True)
    proc = subprocess.run(
        [
            str(ESBUILD),
            str(DRIVER),
            "--bundle",
            "--platform=node",
            "--format=esm",
            "--external:jsdom",
            f"--outfile={out}",
        ],
        cwd=EXTENSION,
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, proc.stderr
    return out


@pytest.fixture
def run_driver(driver_js: Path) -> Callable[[dict[str, Any]], subprocess.CompletedProcess[str]]:
    """Return run(payload): runs the bundled driver with node on the JSON payload."""

    def _run(payload: dict[str, Any]) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            ["node", str(driver_js), json.dumps(payload)],
            capture_output=True,
            text=True,
            timeout=DRIVER_TIMEOUT_SECONDS,
            check=False,
        )

    return _run
