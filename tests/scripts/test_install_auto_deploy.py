"""scripts/dev/install-auto-deploy.sh: unit copy, repo path fill-in, systemctl calls, uninstall.

systemctl is a fake on PATH that logs its arguments; the unit dir is a temp dir. No real systemd.
"""

from __future__ import annotations

import getpass
import os
import re
import socket
import subprocess
from pathlib import Path

REPO_ROOT = Path(__file__).parents[2]
SCRIPT = REPO_ROOT / "scripts" / "dev" / "install-auto-deploy.sh"
UNITS = REPO_ROOT / "deploy" / "local"
UNIT_NAMES = ("kata-auto-deploy.service", "kata-auto-deploy.timer")

FAKE_SYSTEMCTL = """#!/bin/sh
printf '%s\\n' "$*" >> "$FAKE_SYSTEMCTL_LOG"
"""


def _setup(tmp_path: Path, monkeypatch) -> tuple[Path, Path]:
    """Put a fake systemctl first on PATH; return (unit dir, call log)."""
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    fake = bin_dir / "systemctl"
    fake.write_text(FAKE_SYSTEMCTL, encoding="utf-8")
    fake.chmod(0o755)
    log = tmp_path / "systemctl.log"
    units = tmp_path / "units"
    monkeypatch.setenv("PATH", f"{bin_dir}{os.pathsep}{os.environ['PATH']}")
    monkeypatch.setenv("FAKE_SYSTEMCTL_LOG", str(log))
    monkeypatch.setenv("KATA_SYSTEMD_USER_DIR", str(units))
    return units, log


def _run(args: list[str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["bash", str(SCRIPT), *args],
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )


def _calls(log: Path) -> list[str]:
    return log.read_text(encoding="utf-8").splitlines() if log.exists() else []


def test_install_writes_both_units_with_repo_path(tmp_path: Path, monkeypatch):
    units, _ = _setup(tmp_path, monkeypatch)
    result = _run([])
    assert result.returncode == 0, result.stderr
    for name in UNIT_NAMES:
        assert (units / name).is_file()
    service = (units / "kata-auto-deploy.service").read_text(encoding="utf-8")
    assert f"WorkingDirectory={REPO_ROOT}" in service
    assert (
        f"ExecStart=/usr/bin/sg docker -c '/usr/bin/bash {REPO_ROOT}/scripts/dev/deploy-web.sh --auto'"
        in service
    )
    assert "EnvironmentFile=%h/.config/secrets.env" in service
    assert "@REPO_DIR@" not in service


def test_install_reloads_then_enables_timer(tmp_path: Path, monkeypatch):
    _, log = _setup(tmp_path, monkeypatch)
    assert _run([]).returncode == 0
    assert _calls(log) == [
        "--user daemon-reload",
        "--user enable --now kata-auto-deploy.timer",
    ]


def test_uninstall_removes_units_and_disables_timer(tmp_path: Path, monkeypatch):
    units, log = _setup(tmp_path, monkeypatch)
    assert _run([]).returncode == 0
    result = _run(["--uninstall"])
    assert result.returncode == 0, result.stderr
    for name in UNIT_NAMES:
        assert not (units / name).exists()
    assert "--user disable --now kata-auto-deploy.timer" in _calls(log)


def test_unknown_argument_exits_nonzero(tmp_path: Path, monkeypatch):
    _setup(tmp_path, monkeypatch)
    result = _run(["--bogus"])
    assert result.returncode != 0
    assert "unknown argument" in result.stderr


def test_unit_files_hold_no_host_or_user():
    host = socket.gethostname()
    user = getpass.getuser()
    for name in UNIT_NAMES:
        # ExecStart carries the repo path placeholder, whose words (e.g. "scripts/dev") may
        # equal the host name; the other lines must not name a host or user.
        text = "\n".join(
            line
            for line in (UNITS / name).read_text(encoding="utf-8").splitlines()
            if not line.startswith("ExecStart=")
        )
        assert not re.search(rf"\b{re.escape(host)}\b", text)
        assert not re.search(rf"\b{re.escape(user)}\b", text)
        assert "User=" not in text
        assert "Group=" not in text
