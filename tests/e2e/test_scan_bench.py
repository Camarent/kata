"""The scan bench command: scripts/bench/scan_bench.py over the real core, worker and extension path.

Each test runs the bench as a subprocess with the Postgres the dev script starts (scripts/dev/pg.sh).
The bench itself owns its scratch database, temp folder, processes and ports and cleans them up.
"""

from __future__ import annotations

import json
import os
import shlex
import socket
import struct
import subprocess
import threading
from collections.abc import Generator, Mapping
from contextlib import contextmanager
from pathlib import Path

import psycopg
import pytest

TESTS_DIR = Path(__file__).resolve().parents[1]
REPO = TESTS_DIR.parent

DEFAULT_PAGES = ["a-07", "a-09", "b-02", "b-07", "b-08"]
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
# The fake Anthropic server of the browser tests answers every request with this usage.
FAKE_INPUT_TOKENS = 11
FAKE_OUTPUT_TOKENS = 4
KEY_SENTINEL = "sk-bench-xxxxxxxxxxxx"  # a fake, low in entropy so the secret scan passes it
RUN_TIMEOUT_SECONDS = 600


PG_SCRIPT = REPO / "scripts" / "dev" / "pg.sh"
DEFAULT_DATABASE_PORT = "54329"


def _database_answers(base_env: Mapping[str, str]) -> bool:
    """True when a Postgres server answers on KATA_DATABASE_PORT: a connection, or a server error reply."""
    try:
        with psycopg.connect(
            host="127.0.0.1",
            port=int(base_env.get("KATA_DATABASE_PORT", DEFAULT_DATABASE_PORT)),
            user=base_env.get("KATA_DATABASE_USER", "kata_dev"),
            dbname=base_env.get("KATA_DATABASE_NAME", "kata_dev"),
            sslmode="disable",
            connect_timeout=1,
        ):
            return True
    except psycopg.OperationalError:
        return False


def _bench_env(script: Path, base_env: Mapping[str, str]) -> dict[str, str]:
    """Start Postgres through script only when nothing answers, then take the KATA_* exports from it."""
    port = base_env.get("KATA_DATABASE_PORT", DEFAULT_DATABASE_PORT)
    if not _database_answers(base_env):
        started = subprocess.run(
            ["bash", str(script), "start"], cwd=REPO, check=False, capture_output=True, text=True
        )
        if started.returncode != 0:
            raise RuntimeError(
                f"no Postgres answers on 127.0.0.1:{port} and pg.sh start failed: "
                f"{started.stderr.strip()}"
            )
    env_out = subprocess.run(
        ["bash", str(script), "env"], cwd=REPO, check=True, capture_output=True, text=True
    ).stdout
    env = dict(base_env)
    for line in env_out.splitlines():
        if line.startswith("export "):
            assignment = shlex.split(line[len("export ") :])[0]
            key, _, value = assignment.partition("=")
            env[key] = value
    return env


@pytest.fixture(scope="module")
def bench_env() -> dict[str, str]:
    """Postgres started by the dev script, and the KATA_* variables that point at it."""
    return _bench_env(PG_SCRIPT, os.environ)


def _read_exact(conn: socket.socket, size: int) -> bytes:
    """Read exactly size bytes from conn; a short read means the client went away."""
    data = b""
    while len(data) < size:
        chunk = conn.recv(size - len(data))
        if not chunk:
            raise OSError("client closed before the startup packet was complete")
        data += chunk
    return data


def _reply_once(server: socket.socket) -> None:
    """Accept one connection, read its startup packet and answer it as a Postgres server does."""
    try:
        conn, _ = server.accept()
    except OSError:
        return
    with conn:
        conn.settimeout(5)
        length = struct.unpack("!I", _read_exact(conn, 4))[0]
        _read_exact(conn, length - 4)
        # AuthenticationOk, then ReadyForQuery: the client connects, and the stub waits for it to close.
        conn.sendall(b"R" + struct.pack("!II", 8, 0) + b"Z" + struct.pack("!I", 5) + b"I")
        conn.recv(1024)


@contextmanager
def _postgres_reply_port() -> Generator[int]:
    """A loopback port with a stub server that answers the first connection, like a Postgres does."""
    with socket.socket() as server:
        server.bind(("127.0.0.1", 0))
        server.listen(1)
        server.settimeout(5)
        port = server.getsockname()[1]
        thread = threading.Thread(target=_reply_once, args=(server,), daemon=True)
        thread.start()
        try:
            yield port
        finally:
            thread.join(timeout=10)
            assert not thread.is_alive(), "stub server thread did not finish"


def test_bench_env_reuses_a_server_that_answers(tmp_path: Path) -> None:
    marker = tmp_path / "start-ran"
    stub = tmp_path / "pg.sh"
    stub.write_text(
        "#!/usr/bin/env bash\n"
        'case "$1" in\n'
        f"  start) touch {shlex.quote(str(marker))}; exit 1 ;;\n"
        "  env) exit 0 ;;\n"
        "esac\n",
        encoding="utf-8",
    )
    with _postgres_reply_port() as port:
        base_env = dict(os.environ, KATA_DATABASE_PORT=str(port))
        env = _bench_env(stub, base_env)
    assert not marker.exists()
    assert env["KATA_DATABASE_PORT"] == str(port)


def test_bench_env_names_the_port_when_nothing_answers_and_start_fails(tmp_path: Path) -> None:
    stub = tmp_path / "pg.sh"
    stub.write_text('#!/usr/bin/env bash\necho "stub start failed" >&2\nexit 1\n', encoding="utf-8")
    with socket.socket() as free:
        free.bind(("127.0.0.1", 0))
        port = free.getsockname()[1]
    base_env = dict(os.environ, KATA_DATABASE_PORT=str(port))
    with pytest.raises(RuntimeError, match=f"127.0.0.1:{port}"):
        _bench_env(stub, base_env)


def run_bench(
    bench_env: dict[str, str], *args: str, key: str | None = None
) -> subprocess.CompletedProcess[str]:
    """Run the bench command with the dev Postgres env; returns the completed process."""
    env = dict(bench_env)
    if key is not None:
        env["KATA_BENCH_API_KEY"] = key
    return subprocess.run(
        [".venv/bin/python", "scripts/bench/scan_bench.py", *args],
        cwd=REPO,
        env=env,
        capture_output=True,
        text=True,
        timeout=RUN_TIMEOUT_SECONDS,
    )


def parse_rows(stdout: str) -> list[dict[str, str]]:
    """The printed rows: one dict per row of the bench table, keyed by the column names."""
    rows: list[dict[str, str]] = []
    for line in stdout.splitlines():
        fields = line.split()
        if len(fields) == len(COLUMNS) and (fields[0] in DEFAULT_PAGES or fields[0] == "total"):
            rows.append(dict(zip(COLUMNS, fields)))
    return rows


def _databases(bench_env: dict[str, str]) -> set[str]:
    """Names of the databases on the dev Postgres right now."""
    from kata_core.config import load_config
    from kata_core.storage.provision import connect

    cfg = load_config(env=bench_env)
    with connect(cfg, autocommit=True) as conn:
        rows = conn.execute("SELECT datname FROM pg_database").fetchall()
    return {str(row[0]) for row in rows}


def _driver_procs(temp_dir: Path) -> set[str]:
    """Pids of live processes running a bench driver bundle under temp_dir."""
    found: set[str] = set()
    for entry in os.listdir("/proc"):
        if not entry.isdigit():
            continue
        try:
            cmdline = (
                (Path("/proc") / entry / "cmdline").read_bytes().decode("utf-8", errors="replace")
            )
        except OSError:
            continue
        if "scan_driver" in cmdline and str(temp_dir) in cmdline:
            found.add(entry)
    return found


def test_bench_prints_one_row_per_page(bench_env: dict[str, str]) -> None:
    result = run_bench(bench_env)
    assert result.returncode == 0, result.stderr
    rows = parse_rows(result.stdout)
    initial = [row for row in rows if row["pass"] == "initial"]
    changed = [row for row in rows if row["pass"] == "changed"]
    total = [row for row in rows if row["page"] == "total"]
    assert [row["page"] for row in initial] == DEFAULT_PAGES
    assert [row["page"] for row in changed] == DEFAULT_PAGES
    assert len(total) == 1
    for row in rows:
        for name in COLUMNS[2:]:
            float(row[name])
        assert int(row["parts"]) >= 1
        assert int(row["calls"]) >= 1
        assert float(row["done_s"]) > 0


def test_bench_json_matches_the_fake_provider_counts(
    bench_env: dict[str, str], tmp_path: Path
) -> None:
    json_file = tmp_path / "bench.json"
    result = run_bench(bench_env, "a-07", "--json", str(json_file))
    assert result.returncode == 0, result.stderr
    data = json.loads(json_file.read_text(encoding="utf-8"))
    total = data["total"]
    # The default provider is the fake Anthropic server: one recorded request per call,
    # answered with 11 input and 4 output tokens.
    assert int(total["calls"]) >= 1
    assert int(total["input_tokens"]) == int(total["calls"]) * FAKE_INPUT_TOKENS
    assert int(total["output_tokens"]) == int(total["calls"]) * FAKE_OUTPUT_TOKENS
    # The JSON holds the same numbers the command printed.
    printed = {row["page"] + row["pass"]: row for row in parse_rows(result.stdout)}
    for row in data["rows"]:
        printed_row = printed[row["page"] + row["pass"]]
        for name in COLUMNS[2:]:
            assert float(printed_row[name]) == float(row[name]), (name, printed_row, row)


def test_bench_reports_the_changed_page_pass(bench_env: dict[str, str]) -> None:
    result = run_bench(bench_env, "a-07", "b-07")
    assert result.returncode == 0, result.stderr
    rows = parse_rows(result.stdout)
    changed = [row for row in rows if row["pass"] == "changed"]
    assert [row["page"] for row in changed] == ["a-07", "b-07"]
    for row in changed:
        assert int(row["parts"]) >= 1
        assert int(row["calls"]) >= 1
        assert float(row["done_s"]) > 0


def test_bench_never_prints_the_key(bench_env: dict[str, str], tmp_path: Path) -> None:
    json_file = tmp_path / "bench.json"
    result = run_bench(bench_env, "a-07", "--json", str(json_file), key=KEY_SENTINEL)
    assert result.returncode == 0, result.stderr
    assert KEY_SENTINEL not in result.stdout
    assert KEY_SENTINEL not in result.stderr
    assert KEY_SENTINEL not in json_file.read_text(encoding="utf-8")


def test_bench_uses_the_fake_without_a_url(bench_env: dict[str, str]) -> None:
    result = run_bench(bench_env, "a-07")
    assert result.returncode == 0, result.stderr
    rows = parse_rows(result.stdout)
    assert any(row["page"] == "a-07" and row["pass"] == "initial" for row in rows)


def test_bench_cleans_up(bench_env: dict[str, str], tmp_path: Path) -> None:
    # A temp folder of its own and the run's own database name: parallel tests do not disturb the check.
    env = {**bench_env, "TMPDIR": str(tmp_path)}
    base = _base_database_name(bench_env)
    for page, succeeds in (("a-07", True), ("zz-99", False)):
        with subprocess.Popen(
            [".venv/bin/python", "scripts/bench/scan_bench.py", page],
            cwd=REPO,
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        ) as proc:
            _, stderr = proc.communicate(timeout=RUN_TIMEOUT_SECONDS)
        assert (proc.returncode == 0) is succeeds, stderr
        assert succeeds or "zz-99" in stderr
        assert f"{base}_bench{proc.pid}" not in _databases(bench_env)
        # node may leave its compile cache there; nothing of the bench stays.
        assert not list(tmp_path.glob("kata-bench-*"))
        assert _driver_procs(tmp_path) == set()


def _base_database_name(bench_env: dict[str, str]) -> str:
    from kata_core.config import load_config

    return str(load_config(env=bench_env).get("database", "name"))
