#!/usr/bin/env python3
"""Bench command: fixture pages through the real scan path, one command prints the numbers.

Starts a core on a scratch database, a worker thread (run_forever) and a node process running
scripts/bench/scan_driver.ts. The driver runs createConceptScanner and startRelayLoop of the
extension against that core, one page after the other, then a second pass over a mutated page
through startRescan and pageMutated. One row per pass and a total row hold parts, model calls,
input tokens, output tokens, seconds to the first done part, seconds to Done and seconds until
matching is quiet. `--json FILE` writes the same numbers.

The provider is an address: by default the fake Anthropic server of the browser tests on
127.0.0.1; --provider-url, --quick-model and --strong-model point it elsewhere. The API key comes
only from the environment variable KATA_BENCH_API_KEY, never from an argument, and is never printed.

The scratch database, temp folder, processes and ports are gone after a run and after a failed run.
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
from collections.abc import Sequence
from contextlib import ExitStack
from dataclasses import replace
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

REPO = Path(__file__).resolve().parents[2]
for _path in (REPO / "core", REPO / "worker", REPO / "tests"):
    sys.path.insert(0, str(_path))

# E402 below: these imports need the sys.path entries set just above (the command runs as a plain file).
import psycopg  # noqa: E402
import uvicorn  # noqa: E402
from browser import live_server  # noqa: E402
from browser.fake_anthropic import LinePlan, fake_anthropic, line_reply  # noqa: E402
from browser.serving import serving  # noqa: E402
from kata_core.api.app import create_app  # noqa: E402
from kata_core.api.deps import get_cfg, get_conn, get_validator  # noqa: E402
from kata_core.config import Config, load_config  # noqa: E402
from kata_core.storage.provision import connect, create_database, drop_database, migrate  # noqa: E402
from kata_core.storage.users import create_user  # noqa: E402
from kata_worker.config import worker_config  # noqa: E402
from kata_worker.loop import run_forever  # noqa: E402
from support.oidc import FakeOidcValidator  # noqa: E402

DEFAULT_PAGES = ["a-07", "a-09", "b-02", "b-07", "b-08"]
FIXTURE_DIR = REPO / "tests" / "fixtures" / "scan_pages"
CONCEPT_MARK = "(C) "
ESBUILD = REPO / "extension" / "node_modules" / ".bin" / "esbuild"
DRIVER_TS = REPO / "scripts" / "bench" / "scan_driver.ts"

WORKER_SECRET = "bench-worker-client-secret"
WORKER_SECRET_ENV = "KATA_WORKER_CLIENT_SECRET"
SERVER_START_TIMEOUT_SECONDS = 10.0
THREAD_JOIN_TIMEOUT_SECONDS = 10.0
QUIET_POLL_SECONDS = 0.1
QUIET_DEADLINE_SECONDS = 180.0
NODE_STOP_TIMEOUT_SECONDS = 15.0
HTTP_TIMEOUT_SECONDS = 10.0

# The line plan the default fake provider answers the scan prompts with (tests/browser/fake_anthropic.py).
PLAN = LinePlan(
    classify_area="Bench",
    classify_topic="Bench topic",
    extract_concepts={"the": "Core idea"},
    graph_reply="\n".join(
        [
            "TOPIC: Bench > Bench topic",
            "CONCEPT: Core idea",
            "POINT: What does the page teach? | The core idea | The page states its core idea | core",
        ]
    ),
    match_reply="ANSWER: new | confidence: high | reason: They are different concepts.",
)

COLUMNS = (
    "page",
    "pass",
    "parts",
    "calls",
    "input_tokens",
    "output_tokens",
    "first_done_s",
    "done_s",
    "quiet_s",
)


class BenchError(RuntimeError):
    """A bench run failed; the message goes to stderr, never the API key."""


class BenchDatabase:
    """A migrated scratch database; every connection it opened is closed in `close`."""

    def __init__(self, cfg: Config, name: str) -> None:
        self.cfg = cfg
        self.name = name
        self._conns: list[psycopg.Connection[Any]] = []

    def connect(self, *, autocommit: bool = False) -> psycopg.Connection[Any]:
        conn = connect(self.cfg, self.name, autocommit=autocommit)
        self._conns.append(conn)
        return conn

    def close(self) -> None:
        for conn in self._conns:
            conn.close()
        self._conns.clear()


class _TokenHandler(BaseHTTPRequestHandler):
    """The OAuth token endpoint the worker's client-credentials request posts to (loopback only)."""

    token = ""

    def do_POST(self) -> None:
        length = int(self.headers.get("Content-Length") or 0)
        self.rfile.read(length)
        basic = self.headers.get("Authorization", "").removeprefix("Basic ")
        try:
            decoded = base64.b64decode(basic).decode("ascii")
        except (ValueError, UnicodeDecodeError):
            decoded = ""
        if decoded.partition(":")[2] != WORKER_SECRET:
            self.send_response(401)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        payload = json.dumps({"access_token": self.token, "expires_in": 300}).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def log_message(self, format: str, *args: Any) -> None:
        return


def _load_page(page_id: str) -> dict[str, str]:
    folder = FIXTURE_DIR / page_id
    if not (folder / "page.md").is_file():
        raise BenchError(f"unknown fixture page: {page_id}")
    truth = json.loads((folder / "truth.json").read_text(encoding="utf-8"))
    text = (folder / "page.md").read_text(encoding="utf-8").replace(CONCEPT_MARK, "")
    return {"page": page_id, "url": str(truth["url"]), "title": str(truth["source"]), "text": text}


def _mutated(page: dict[str, str]) -> dict[str, str]:
    """One paragraph of the page changed: the last line gains one sentence."""
    return {
        **page,
        "text": page["text"].rstrip() + " Bench mutation adds one sentence to this paragraph.",
    }


def _open_job_count(conn: psycopg.Connection[Any]) -> int:
    row = conn.execute("SELECT count(*) FROM jobs WHERE status IN ('queued', 'leased')").fetchone()
    return int(row[0]) if row is not None else 0


def _wait_quiet(conn: psycopg.Connection[Any]) -> float:
    """Block until no job is queued or leased; return the wall-clock time that happened."""
    deadline = time.monotonic() + QUIET_DEADLINE_SECONDS
    while _open_job_count(conn) > 0:
        if time.monotonic() >= deadline:
            raise BenchError("matching did not go quiet in time")
        time.sleep(QUIET_POLL_SECONDS)
    return time.time()


def _read_event(proc: subprocess.Popen[str]) -> dict[str, Any]:
    line = proc.stdout.readline()
    if not line:
        stderr = proc.stderr.read() if proc.stderr is not None else ""
        raise BenchError(f"bench driver exited early: {stderr.strip()}")
    return json.loads(line)


def _send(proc: subprocess.Popen[str], command: dict[str, Any]) -> None:
    assert proc.stdin is not None
    proc.stdin.write(json.dumps(command) + "\n")
    proc.stdin.flush()


def _run_phase(
    proc: subprocess.Popen[str],
    conn: psycopg.Connection[Any],
    command: dict[str, Any],
    pass_name: str,
    answers: list[dict[str, Any]],
) -> dict[str, Any]:
    """Send one scan or mutate command, wait for its phase event and for matching to go quiet."""
    _send(proc, command)
    while True:
        event = _read_event(proc)
        if event.get("type") == "answer":
            answers.append(event)
            continue
        if event.get("type") == "relay_error":
            continue
        break
    if event.get("type") != "phase":
        raise BenchError(f"pass {pass_name} of {command.get('page')} failed: {event}")
    quiet_wall = _wait_quiet(conn)
    # Matching calls answer after the phase event: read them before the rows are counted.
    _send(proc, {"cmd": "flush"})
    while (late := _read_event(proc)).get("type") != "flushed":
        if late.get("type") == "answer":
            answers.append(late)
    phase_answers = answers[:]
    del answers[:]
    calls = len(phase_answers)
    row = {
        "page": str(event["page"]),
        "pass": str(event["pass"]),
        "parts": int(event["parts"]),
        "calls": calls,
        "input_tokens": sum(int(a["input"]) for a in phase_answers),
        "output_tokens": sum(int(a["output"]) for a in phase_answers),
        "first_done_s": round((int(event["firstDone"]) - int(event["start"])) / 1000, 3)
        if event.get("firstDone") is not None
        else 0.0,
        "done_s": round((int(event["done"]) - int(event["start"])) / 1000, 3),
        "quiet_s": round(quiet_wall - int(event["start"]) / 1000, 3),
    }
    return row


def _print_rows(rows: list[dict[str, Any]], total: dict[str, Any]) -> None:
    for row in [dict(zip(COLUMNS, COLUMNS)), *rows, total]:
        print(
            " ".join(
                f"{row[name]!s:>13}" if i >= 2 else f"{row[name]!s:<8}"
                for i, name in enumerate(COLUMNS)
            )
        )


def _total_row(rows: list[dict[str, Any]]) -> dict[str, Any]:
    total: dict[str, Any] = {"page": "total", "pass": "-"}
    for name in COLUMNS[2:]:
        value = sum(row[name] for row in rows)
        total[name] = round(value, 3) if isinstance(value, float) else value
    return total


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Measure the real scan path over fixture pages.")
    parser.add_argument(
        "pages",
        nargs="*",
        default=DEFAULT_PAGES,
        help="fixture page ids (default: the five scan pages)",
    )
    parser.add_argument(
        "--json", dest="json_file", default=None, help="write the rows as JSON to this file"
    )
    parser.add_argument(
        "--provider-url",
        default=None,
        help="provider base URL; default: the fake Anthropic server on 127.0.0.1",
    )
    parser.add_argument(
        "--quick-model", default="claude-haiku-5-5", help="model of the quick cloud level"
    )
    parser.add_argument(
        "--strong-model", default="claude-sonnet-5-6", help="model of the strong cloud level"
    )
    parser.add_argument("--poll-ms", type=int, default=100)
    parser.add_argument("--max-wait-ms", type=int, default=60000)
    return parser.parse_args()


def _setup_database(stack: ExitStack, cfg: Config) -> tuple[BenchDatabase, str, str]:
    """Create the scratch database and the bench user; return the database, its name and the user's bearer."""
    db_name = f"{cfg.get('database', 'name')}_bench{os.getpid()}"
    create_database(cfg, db_name)
    stack.callback(drop_database, cfg, db_name)
    with connect(cfg, db_name) as conn:
        migrate(conn)
    db = BenchDatabase(cfg, db_name)
    stack.callback(db.close)

    # Bench user and its bearer (fake OIDC subject, like the e2e fixtures).
    with db.connect() as conn:
        user_id = create_user(conn, "bench")
        conn.execute("UPDATE users SET oidc_sub = %s WHERE id = %s", (f"sub-{user_id}", user_id))
    return db, db_name, f"fake-oidc:sub-{user_id}"


def _start_token_server(stack: ExitStack, cfg: Config) -> str:
    """Serve the worker's OAuth token endpoint on loopback; return its URL."""
    machine_prefix = str(cfg.get("oidc", "machine_sub_prefix"))
    _TokenHandler.token = f"fake-oidc:{machine_prefix}worker"
    token_server = ThreadingHTTPServer(("127.0.0.1", 0), _TokenHandler)
    stack.enter_context(serving(token_server))
    return f"http://127.0.0.1:{token_server.server_address[1]}/token"


def _start_provider(stack: ExitStack, args: argparse.Namespace) -> str:
    """Return --provider-url, else start the fake Anthropic server and return its URL."""
    if args.provider_url is not None:
        return str(args.provider_url)
    return stack.enter_context(
        fake_anthropic([], answer_for=lambda body: line_reply(body, PLAN))
    )


def _start_core(stack: ExitStack, cfg: Config, db: BenchDatabase, db_name: str) -> str:
    """Run the core on the scratch database, like the e2e live_core fixture; return its URL."""
    app = create_app(cfg)

    def _test_conn() -> Any:
        with db.connect(autocommit=True) as conn:
            yield conn

    app.dependency_overrides[get_conn] = _test_conn
    app.dependency_overrides[get_validator] = FakeOidcValidator
    scratch_cfg = replace(
        cfg,
        sections={**cfg.sections, "database": {**cfg.sections["database"], "name": db_name}},
    )
    app.dependency_overrides[get_cfg] = lambda: scratch_cfg
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=0, log_level="warning"))
    return stack.enter_context(
        live_server.serve(server, "bench-core", SERVER_START_TIMEOUT_SECONDS)
    )


def _start_worker(stack: ExitStack, db_name: str, core_url: str, token_url: str) -> None:
    """Start the worker thread, cloud target only: every model call goes through the relay."""
    os.environ["KATA_DATABASE_NAME"] = db_name
    os.environ[WORKER_SECRET_ENV] = WORKER_SECRET
    os.environ["KATA_LEARN_API_TOKEN_ENDPOINT"] = token_url
    os.environ["KATA_WORKER_CORE_URL"] = core_url
    os.environ["KATA_MODELS_LOCAL_ENABLED"] = "false"
    os.environ["KATA_WORKER_POLL_INTERVAL_SECONDS"] = "1"
    worker_config.cache_clear()
    worker_stop = threading.Event()
    worker_thread = threading.Thread(
        target=run_forever, args=(load_config(), worker_stop), name="bench-worker", daemon=True
    )
    worker_thread.start()
    stack.callback(_stop_worker, worker_thread, worker_stop)


def _start_driver(
    stack: ExitStack, args: argparse.Namespace, core_url: str, token: str, provider_url: str
) -> subprocess.Popen[str]:
    """Bundle scan_driver.ts with esbuild, start it under node and wait for its ready event."""
    if (
        not ESBUILD.exists()
        or subprocess.run(["node", "--version"], capture_output=True).returncode != 0
    ):
        raise BenchError("bench needs node on PATH and `npm ci` run in extension/")
    tmp = stack.enter_context(tempfile.TemporaryDirectory(prefix="kata-bench-"))
    bundle = Path(tmp) / "scan_driver.mjs"
    (Path(tmp) / "node_modules").symlink_to(ESBUILD.parents[1], target_is_directory=True)
    built = subprocess.run(
        [
            str(ESBUILD),
            str(DRIVER_TS),
            "--bundle",
            "--platform=node",
            "--format=esm",
            # jsdom cannot be bundled as ESM: node resolves it through the symlink above.
            "--external:jsdom",
            f"--outfile={bundle}",
        ],
        cwd=REPO / "extension",
        capture_output=True,
        text=True,
    )
    if built.returncode != 0:
        raise BenchError(f"esbuild failed: {built.stderr.strip()}")
    driver_config = {
        "baseUrl": core_url,
        "token": token,
        "providerUrl": provider_url,
        "quickModel": args.quick_model,
        "strongModel": args.strong_model,
        "pollMs": args.poll_ms,
        "maxWaitMs": args.max_wait_ms,
    }
    proc = subprocess.Popen(
        ["node", str(bundle), json.dumps(driver_config)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    stack.callback(_stop_node, proc)

    ready = _read_event(proc)
    if ready.get("type") != "ready":
        raise BenchError(f"bench driver did not start: {ready}")
    return proc


def _setup(
    stack: ExitStack, cfg: Config, args: argparse.Namespace
) -> tuple[subprocess.Popen[str], BenchDatabase]:
    """Bring up the database, the servers, the worker and the node driver; return the driver and the database."""
    db, db_name, token = _setup_database(stack, cfg)
    token_url = _start_token_server(stack, cfg)
    provider_url = _start_provider(stack, args)
    core_url = _start_core(stack, cfg, db, db_name)
    _start_worker(stack, db_name, core_url, token_url)
    proc = _start_driver(stack, args, core_url, token, provider_url)
    return proc, db


def _run(
    stack: ExitStack, db: BenchDatabase, proc: subprocess.Popen[str], pages: Sequence[str]
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Scan and mutate each page through the driver; return the rows and their total."""
    quiet_conn = db.connect(autocommit=True)
    stack.callback(quiet_conn.close)
    rows: list[dict[str, Any]] = []
    answers: list[dict[str, Any]] = []
    for page_id in pages:
        page = _load_page(page_id)
        rows.append(_run_phase(proc, quiet_conn, dict(page, cmd="scan"), "initial", answers))
        rows.append(
            _run_phase(proc, quiet_conn, dict(_mutated(page), cmd="mutate"), "changed", answers)
        )
    _send(proc, {"cmd": "stop"})
    return rows, _total_row(rows)


def _report(rows: list[dict[str, Any]], total: dict[str, Any], json_file: str | None) -> None:
    """Print the rows and the total; write them as JSON when --json is given."""
    _print_rows(rows, total)
    if json_file is not None:
        Path(json_file).write_text(
            json.dumps({"rows": rows, "total": total}, indent=2) + "\n", encoding="utf-8"
        )


def main() -> int:
    args = _parse_args()
    pages = args.pages or DEFAULT_PAGES
    cfg = load_config()
    stack = ExitStack()
    try:
        proc, db = _setup(stack, cfg, args)
        rows, total = _run(stack, db, proc, pages)
        _report(rows, total, args.json_file)
        return 0
    except BenchError as exc:
        print(f"scan_bench: {exc}", file=sys.stderr)
        return 1
    finally:
        stack.close()


def _stop_worker(thread: threading.Thread, stop_event: threading.Event) -> None:
    stop_event.set()
    thread.join(THREAD_JOIN_TIMEOUT_SECONDS)
    worker_config.cache_clear()


def _stop_node(proc: subprocess.Popen[str]) -> None:
    if proc.poll() is None:
        try:
            assert proc.stdin is not None
            proc.stdin.close()
        except OSError:
            pass
        try:
            proc.wait(timeout=NODE_STOP_TIMEOUT_SECONDS)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=NODE_STOP_TIMEOUT_SECONDS)


if __name__ == "__main__":
    sys.exit(main())
