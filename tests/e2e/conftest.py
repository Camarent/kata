"""E2E fixtures: a live core on loopback, enrolled devices, a fake model and a running worker.

Reuses the database fixtures of tests/core/conftest.py, loaded by path under a unique module name
so that it does not clash with another conftest in a whole-suite run.
"""

from __future__ import annotations

import base64
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import threading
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
HTTP_TIMEOUT_SECONDS = 10.0
WORKER_USER = "worker"
WORKER_DEVICE_LABEL = "worker-device"
WORKER_SECRET_ENV = "KATA_WORKER_CLIENT_SECRET"
LOCAL_ENABLED_ENV = "KATA_MODELS_LOCAL_ENABLED"
WORKER_SECRET = "e2e-worker-client-secret"
WORKER_TOKEN_ENDPOINT = "https://idp.example.test/token"
# The add-on's side of the relay: it leases the local engine's calls and answers each one.
RELAY_TARGET = "local"
RELAY_NEXT_PATH = "/relay/next"
RELAY_POLL_SECONDS = 0.05
RELAY_FAILURE_REASON = "model_error"
# The scan.match judge's task class (kata_worker.handlers.scan_match MATCH_CLASS). Every judge call gets one
# numbered reply line per candidate of its request: the pairs are new, so no merge or match question is
# applied and the job still ends done.
MATCH_TASK_CLASS = "scan_match"
MATCH_CANDIDATE_NUMBER = re.compile(r"^Candidate (\d+): ", re.MULTILINE)
MATCH_JUDGE_LINE = "ANSWER: {number} | new | confidence: high | reason: two different concepts."


def match_judge_reply(user: str) -> str:
    """One `ANSWER: <number> | ...` line for each `Candidate <number>:` header of a judge request."""
    return "\n".join(
        MATCH_JUDGE_LINE.format(number=number) for number in MATCH_CANDIDATE_NUMBER.findall(user)
    )


for _path in (str(WORKER_DIR), str(TESTS_DIR)):
    if _path not in sys.path:
        sys.path.insert(0, _path)

from fakes import fake_model as fake_model_module  # noqa: E402 - sys.path set above
from fakes.fake_model import FakeModel  # noqa: E402 - sys.path set above
from browser import live_server  # noqa: E402 - sys.path set above
from browser.timing import record_phase_seconds  # noqa: E402 - sys.path set above
from kata_core.learn import credentials  # noqa: E402 - sys.path set above
from kata_worker.config import worker_config  # noqa: E402 - sys.path set above
from kata_worker.loop import run_forever  # noqa: E402 - sys.path set above
from support.oidc import FakeOidcValidator, bearer_and_user, worker_headers  # noqa: E402 - sys.path set above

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
browser_run_root = _browser_conftest.browser_run_root
# Phase durations of the e2e cases (browser.timing), without the browser failure artifacts.
pytest_runtest_makereport = record_phase_seconds


@pytest.fixture
def live_core(cfg: Config, db: _core_conftest.ScratchDatabase) -> Iterator[str]:
    """The core app served by uvicorn on 127.0.0.1 port 0, on the scratch database. Yields its base URL."""
    app = create_app(cfg)

    def _test_conn() -> Iterator[psycopg.Connection[Any]]:
        # Autocommit: a yield dependency's teardown, where `with conn:` commits, runs only
        # after the response is sent (FastAPI function scope), so a client that issues its
        # next request at once can miss the write. Autocommit makes every write durable
        # before its response, like the explicit conn.commit() the lease routes already do.
        with db.connect(autocommit=True) as conn:
            yield conn

    app.dependency_overrides[get_conn] = _test_conn
    # The live core takes fake OIDC bearer tokens (`fake-oidc:<sub>`), no real issuer.
    app.dependency_overrides[get_validator] = FakeOidcValidator
    # The deep health check opens its own connection from the config: point it at the scratch database,
    # or the panel sees a failing health check and turns its Scan button off.
    scratch_cfg = replace(
        cfg,
        sections={
            **cfg.sections,
            "database": {**cfg.sections["database"], "name": db.name},
        },
    )
    app.dependency_overrides[get_cfg] = lambda: scratch_cfg
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=0, log_level="warning"))
    with live_server.serve(server, "e2e-live-core", SERVER_START_TIMEOUT_SECONDS) as url:
        yield url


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


def _serve_relay_calls(
    live_core: str,
    token: str,
    fake_model: FakeModel,
    polled: threading.Event,
    stop_event: threading.Event,
    errors: list[BaseException],
) -> None:
    """Run `_answer_relay_calls`; a failure is kept in `errors` for the fixture to re-raise.

    An exception in a thread is otherwise lost: the test would only see the missing answer.
    """
    try:
        _answer_relay_calls(live_core, token, fake_model, polled, stop_event)
    except BaseException as exc:  # noqa: BLE001 - any failure of the add-on must reach the fixture, not die in the thread
        errors.append(exc)


def _answer_relay_calls(
    live_core: str,
    token: str,
    fake_model: FakeModel,
    polled: threading.Event,
    stop_event: threading.Event,
) -> None:
    """Stands in for the add-on's local engine: leases each relay call of the user and answers it.

    The worker reaches a model only through the relay, so the add-on answers from the scripted
    `fake_model`: a str entry is the reply text, an int entry fails the call with `model_error`.
    Each leased call is recorded in `fake_model.requests` like a model call was. `polled` is set on
    the first poll, which is what makes the worker see the add-on as present.
    """
    headers = {"Authorization": f"Bearer {token}"}
    with httpx.Client(base_url=live_core, headers=headers, timeout=HTTP_TIMEOUT_SECONDS) as client:
        while not stop_event.is_set():
            lease = client.get("/relay/next", params={"format": 2, "target": RELAY_TARGET})
            assert lease.status_code in (200, 204), lease.text
            polled.set()
            if lease.status_code == 204:
                stop_event.wait(RELAY_POLL_SECONDS)
                continue
            call = lease.json()
            body = json.loads(call["request"])
            # Only calls of this add-on's own target are the model calls the fake model stands for. Safety check:
            # the lease above already asks for RELAY_TARGET only.
            if call["target"] == RELAY_TARGET:
                fake_model.record(
                    fake_model_module.RecordedModelRequest(
                        path=RELAY_NEXT_PATH,
                        authorization=headers["Authorization"],
                        body=body,
                    )
                )
            lease_query = {"lease_expires_at": call["lease_expires_at"]}
            # scan.match judge calls are answered with one fixed reply, not from the script: how many
            # candidates each match job judges depends on the scan, so judge calls must never consume
            # the scripted replies queued for the jobs in order.
            entry = (
                match_judge_reply(str(body.get("user", "")))
                if body.get("task_class") == MATCH_TASK_CLASS
                else fake_model.next_entry()
            )
            if isinstance(entry, int):
                answered = client.post(
                    f"/relay/{call['id']}/fail",
                    json={"reason": RELAY_FAILURE_REASON},
                    params=lease_query,
                )
            else:
                neutral = {"v": 2, "engine": RELAY_TARGET, "text": entry}
                answered = client.post(
                    f"/relay/{call['id']}/result", json={"result": neutral}, params=lease_query
                )
            assert answered.status_code == 204, answered.text


@pytest.fixture
def relay_addon(
    live_core: str,
    enrolled: Callable[[str, str], str],
    fake_model: FakeModel,
) -> Iterator[threading.Thread]:
    """The add-on of WORKER_USER that answers the worker's relay calls from `fake_model`. Yields its thread once
    it has polled.

    Opt-in: only a test that requests it runs this add-on. Every add-on leases the same `local` target, so a
    second one would race a test's own add-on for the same calls."""
    # The add-on is an interactive user (its relay routes take a user token); the worker is a machine.
    addon_token = enrolled(WORKER_USER, WORKER_DEVICE_LABEL)
    addon_stop = threading.Event()
    addon_polled = threading.Event()
    addon_errors: list[BaseException] = []
    addon = threading.Thread(
        target=_serve_relay_calls,
        args=(live_core, addon_token, fake_model, addon_polled, addon_stop, addon_errors),
        name="e2e-relay-addon",
        daemon=True,
    )
    try:
        addon.start()
        # The worker reads the add-on as present only after its first poll, so wait for that before any job.
        addon_polled.wait(THREAD_JOIN_TIMEOUT_SECONDS)
        assert not addon_errors, f"relay add-on failed: {addon_errors[0]!r}"
        assert addon_polled.is_set(), "relay add-on never polled"
        yield addon
    finally:
        # Always stop the add-on, even when setup failed part way: it must not outlive the core.
        addon_stop.set()
        if addon.ident is not None:
            addon.join(THREAD_JOIN_TIMEOUT_SECONDS)
            assert not addon.is_alive(), "relay add-on thread did not stop"
        assert not addon_errors, f"relay add-on failed: {addon_errors[0]!r}"


@pytest.fixture
def running_worker(
    live_core: str,
    cfg: Config,
    db: _core_conftest.ScratchDatabase,
    fake_model: FakeModel,
    monkeypatch: pytest.MonkeyPatch,
    request: pytest.FixtureRequest,
) -> Iterator[threading.Thread]:
    """The worker pull loop in a thread, using its machine token. Yields the worker thread.

    No add-on runs here: a test whose relay calls must be answered also requests `relay_addon`."""
    token = worker_headers(cfg)["Authorization"].removeprefix("Bearer ")
    stop_event = threading.Event()
    thread: threading.Thread | None = None
    # The worker's scan.match handler opens its own connection from the cached `worker_config()`, read from
    # the environment: point its [database] name at the scratch database the live core uses.
    monkeypatch.setenv("KATA_DATABASE_NAME", db.name)
    worker_config.cache_clear()
    try:
        # The worker authenticates with its client-credentials token source, built for real from the
        # [worker] keys. No OIDC server runs in e2e: the token endpoint answers with the worker user's fake
        # OIDC bearer, the only token the live core accepts here.
        monkeypatch.setenv(WORKER_SECRET_ENV, WORKER_SECRET)
        monkeypatch.setattr(credentials.httpx, "post", _token_endpoint(token))
        worker_cfg = load_config(
            env={
                # The example config ships local_enabled off, which drops every local tier. The worker here is
                # pointed at the fake local model (KATA_MODEL_BASE_URL below), so it turns the local path on;
                # a test that sets the variable itself keeps its value.
                LOCAL_ENABLED_ENV: "true",
                **os.environ,
                "KATA_LEARN_API_TOKEN_ENDPOINT": WORKER_TOKEN_ENDPOINT,
                "KATA_WORKER_CORE_URL": live_core,
                "KATA_MODEL_BASE_URL": fake_model.url,
                "KATA_WORKER_POLL_INTERVAL_SECONDS": "1",
            }
        )
        thread = threading.Thread(
            target=run_forever, args=(worker_cfg, stop_event), name="e2e-worker", daemon=True
        )
        thread.start()
        yield thread
    finally:
        # Always stop the worker, even when setup failed part way.
        stop_event.set()
        if thread is not None:
            thread.join(THREAD_JOIN_TIMEOUT_SECONDS)
            assert not thread.is_alive(), "worker thread did not stop"
        # Drop the cached config so no later test in this process sees the scratch database name.
        worker_config.cache_clear()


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
