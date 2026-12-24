"""scripts/dev/pg.sh start: the throwaway test server turns durability off through scripts/dev/pg_fast.sql.

Runs the real pg.sh with stub docker, initdb, pg_ctl and psql on PATH. Each stub appends its arguments
to a log; the stubs that receive SQL also log that SQL. The temp directories are removed when each test ends.
"""

from __future__ import annotations

import os
import re
import socket
import subprocess
import tempfile
from collections.abc import Generator
from contextlib import contextmanager
from pathlib import Path

REPO_ROOT = Path(__file__).parents[2]
PG_SCRIPT = REPO_ROOT / "scripts" / "dev" / "pg.sh"
FAST_SQL = REPO_ROOT / "scripts" / "dev" / "pg_fast.sql"
DEPLOY_DIR = REPO_ROOT / "deploy"
FSYNC_OFF = "ALTER SYSTEM SET fsync = off;"

# Stub docker: no container exists yet, so start runs one. "exec -i" copies its stdin (the SQL) to the log.
STUB_DOCKER = """#!/usr/bin/env bash
echo "docker $*" >> "$PG_STUB_LOG"
if [ "$1" = inspect ]; then exit 1; fi
if [ "$1" = exec ] && [ "$2" = -i ]; then cat >> "$PG_STUB_LOG"; fi
exit 0
"""
# Stub psql: "-tAc" prints 1 (the database exists); "-f FILE" appends that file to the log.
STUB_PSQL = """#!/usr/bin/env bash
echo "psql $*" >> "$PG_STUB_LOG"
case "$*" in *-tAc*) echo 1 ;; esac
while [ $# -gt 0 ]; do
  if [ "$1" = -f ]; then cat "$2" >> "$PG_STUB_LOG"; fi
  shift
done
"""
# Stub pg_ctl: "status" reports the server down, so start runs.
STUB_PG_CTL = """#!/usr/bin/env bash
echo "pg_ctl $*" >> "$PG_STUB_LOG"
case " $* " in *" status "*) exit 1 ;; esac
exit 0
"""
STUB_INITDB = """#!/usr/bin/env bash
echo "initdb $*" >> "$PG_STUB_LOG"
exit 0
"""


@contextmanager
def _listening_port() -> Generator[int]:
    """Hold a loopback port open so wait_ready in pg.sh sees a server; the socket closes on exit."""
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        sock.listen(1)
        yield sock.getsockname()[1]


def _start(
    tmp: Path, mode: str, stubs: dict[str, str], port: int
) -> tuple[subprocess.CompletedProcess[str], str]:
    """Run pg.sh start with the stubs first on PATH; return the result and the stub log."""
    bin_dir = tmp / "bin"
    bin_dir.mkdir()
    for name, body in stubs.items():
        stub = bin_dir / name
        stub.write_text(body, encoding="utf-8")
        stub.chmod(0o755)
    log = tmp / "stub.log"
    home = tmp / "home"
    home.mkdir()
    env = dict(
        os.environ,
        PATH=f"{bin_dir}{os.pathsep}{os.environ['PATH']}",
        HOME=str(home),
        PG_STUB_LOG=str(log),
        KATA_PG_MODE=mode,
        KATA_PG_PORT=str(port),
        KATA_PG_DIR=str(tmp / "pgdata"),
    )
    result = subprocess.run(
        ["bash", str(PG_SCRIPT), "start"],
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
        env=env,
    )
    log_text = log.read_text(encoding="utf-8") if log.exists() else ""
    return result, log_text


def test_docker_start_feeds_fast_sql_to_psql_on_stdin() -> None:
    with tempfile.TemporaryDirectory() as tmp, _listening_port() as port:
        result, log = _start(Path(tmp), "docker", {"docker": STUB_DOCKER}, port)
    assert result.returncode == 0, result.stdout + result.stderr
    exec_line = f"docker exec -i kata-pg-{port} psql "
    assert exec_line in log, log
    assert "ON_ERROR_STOP=1" in log.split(exec_line, 1)[1].splitlines()[0], log
    assert FSYNC_OFF in log, log


def test_local_start_runs_fast_sql_file_against_the_server() -> None:
    stubs = {"initdb": STUB_INITDB, "pg_ctl": STUB_PG_CTL, "psql": STUB_PSQL}
    with tempfile.TemporaryDirectory() as tmp, _listening_port() as port:
        result, log = _start(Path(tmp), "local", stubs, port)
    assert result.returncode == 0, result.stdout + result.stderr
    assert f"-v ON_ERROR_STOP=1 -f {FAST_SQL}" in log, log
    assert FSYNC_OFF in log, log


def test_no_deploy_file_turns_fsync_off_or_names_the_fast_sql() -> None:
    offenders = []
    for path in DEPLOY_DIR.rglob("*"):
        if not path.is_file():
            continue
        text = path.read_text(encoding="utf-8", errors="replace")
        if re.search(r"fsync\s*=\s*off", text, re.IGNORECASE) or "pg_fast" in text:
            offenders.append(str(path.relative_to(REPO_ROOT)))
    assert offenders == []
