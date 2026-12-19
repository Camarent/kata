"""scripts/dev/deploy-web.sh: skip when unchanged, refuse on red CI, fail clearly on a missing env
file, remove the worktree when ship fails, quiet exit under a held lock, stay out of a running
pipeline run, refuse when the VM host config lacks a template key, and record the commit
only after the core answers 200.

Each test runs the script with fake git, gh, curl, pgrep, flock, ssh and ship first on PATH, in a
temp dir that is removed when the test ends. No network, no real ssh, no real home directory.
"""

from __future__ import annotations

import os
import subprocess
import tempfile
from collections.abc import Iterator
from dataclasses import dataclass, field
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).parents[2]
DEPLOY_WEB = REPO_ROOT / "scripts" / "dev" / "deploy-web.sh"
MASTER_SHA = "0123456789abcdef0123456789abcdef01234567"
OLD_SHA = "fedcba9876543210fedcba9876543210fedcba98"

FAKE_GIT = """echo "git $*" >> "$FAKE_LOG"
if [ "$1" = -C ]; then shift 2; fi
case "$1 $2" in
  "rev-parse origin/master") echo "$FAKE_MASTER_SHA" ;;
  "worktree add")
    mkdir -p "$4/deploy" "$4/scripts/deploy"
    cp "$FAKE_TEMPLATE" "$4/deploy/kata.host.toml"
    cp "$FAKE_COMPARER" "$4/scripts/deploy/host_config_keys.py"
    mkdir -p "$4/core/kata_core"
    cp "$FAKE_CORE_CONFIG" "$4/core/kata_core/config.py"
    ;;
  "worktree remove") rm -rf "$4" ;;
esac
exit 0
"""

FAKE_SSH = """echo "ssh $*" >> "$FAKE_LOG"
case "$*" in
  *"test -e"*) exit "$FAKE_SSH_TEST_RC" ;;
  *"cat "*) cat "$FAKE_VM_FILE" ;;
esac
exit 0
"""

# core.host has no default in the core config (a no-default key); core.url and core.token have defaults.
VM_TEMPLATE = """[core]
host = "template-host"
url = "template-url"
token = "template-token"
[jobs]
source_read_lease_seconds = 7200
"""

VM_MATCHING = """[core]
host = "vm-host"
url = "vm-only-value"
token = "vm-token"
[jobs]
source_read_lease_seconds = 60
"""

VM_MISSING_KEY = """[core]
url = "vm-only-value"
token = "vm-token"
"""

# Lacks only jobs.source_read_lease_seconds, a key with a default in the core config.
VM_MISSING_DEFAULTED_KEY = """[core]
host = "vm-host"
url = "vm-only-value"
token = "vm-token"
"""

FAKE_GH = """echo "gh $*" >> "$FAKE_LOG"
commit=""
workflow=""
while [ $# -gt 0 ]; do
  if [ "$1" = --commit ]; then commit="$2"; fi
  if [ "$1" = --workflow ]; then workflow="$2"; fi
  shift
done
# FAKE_GH_IGNORE_COMMIT=1 models a gh that drops the --commit filter and returns the newest run.
# FAKE_OTHER_STATE is a newer run of another workflow for the same commit: gh returns it unless --workflow names FAKE_CI_WORKFLOW.
if [ -n "$commit" ] && [ -z "$FAKE_GH_IGNORE_COMMIT" ] && [ "$commit" != "$FAKE_CI_COMMIT" ]; then
  echo "no run"
elif [ -n "$FAKE_OTHER_STATE" ] && [ "$workflow" != "$FAKE_CI_WORKFLOW" ]; then
  echo "$FAKE_RUN_SHA $FAKE_OTHER_STATE"
else
  echo "$FAKE_RUN_SHA $FAKE_CI_STATE"
fi
"""

FAKE_CURL = """echo "curl $*" >> "$FAKE_LOG"
echo "$FAKE_CURL_CODE"
"""

FAKE_PGREP = """echo "pgrep $*" >> "$FAKE_LOG"
exit "$FAKE_PGREP_RC"
"""

FAKE_FLOCK = """echo "flock $*" >> "$FAKE_LOG"
exit "$FAKE_FLOCK_RC"
"""

FAKE_SHIP = """echo "ship cwd=$(pwd) target=$KATA_SHIP_TARGET dir=$KATA_SHIP_DIR" >> "$FAKE_LOG"
exit "$FAKE_SHIP_RC"
"""


@dataclass
class Sandbox:
    root: Path
    bin_dir: Path
    env_file: Path
    state_file: Path
    log: Path
    env: dict[str, str] = field(default_factory=dict)

    def run(self, *args: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            ["bash", str(DEPLOY_WEB), *args],
            env=self.env,
            capture_output=True,
            text=True,
            check=False,
        )

    def log_text(self) -> str:
        return self.log.read_text() if self.log.exists() else ""


def _write_fake(bin_dir: Path, name: str, body: str) -> Path:
    path = bin_dir / name
    path.write_text("#!/usr/bin/env bash\n" + body)
    path.chmod(0o755)
    return path


@pytest.fixture
def sandbox() -> Iterator[Sandbox]:
    with tempfile.TemporaryDirectory(prefix="kata-deploy-web-test-") as name:
        root = Path(name)
        bin_dir = root / "bin"
        bin_dir.mkdir()
        for fake_name, body in (
            ("git", FAKE_GIT),
            ("gh", FAKE_GH),
            ("curl", FAKE_CURL),
            ("pgrep", FAKE_PGREP),
            ("flock", FAKE_FLOCK),
        ):
            _write_fake(bin_dir, fake_name, body)
        _write_fake(bin_dir, "ssh", FAKE_SSH)
        ship = _write_fake(bin_dir, "fake-ship", FAKE_SHIP)
        template = root / "template.toml"
        template.write_text(VM_TEMPLATE)
        vm_file = root / "vm-matching.toml"
        vm_file.write_text(VM_MATCHING)
        state_dir = root / "state"
        env_file = root / "deploy.env"
        env_file.write_text(
            "KATA_SHIP_TARGET=deploy@vm.invalid\n"
            "KATA_SHIP_DIR=/srv/kata\n"
            "KATA_CORE_URL=https://core.invalid\n"
            f"KATA_DEPLOY_STATE_FILE={state_dir / 'deployed.sha'}\n"
            f"KATA_DEPLOY_LOCK_FILE={state_dir / 'deploy.lock'}\n"
        )
        log = root / "calls.log"
        env = {
            "PATH": f"{bin_dir}{os.pathsep}{os.environ.get('PATH', '')}",
            "HOME": str(root / "home"),
            "FAKE_LOG": str(log),
            "FAKE_MASTER_SHA": MASTER_SHA,
            "FAKE_CI_STATE": "completed success",
            "FAKE_CI_COMMIT": MASTER_SHA,
            "FAKE_CI_WORKFLOW": "ci",
            "FAKE_OTHER_STATE": "",
            "FAKE_RUN_SHA": MASTER_SHA,
            "FAKE_GH_IGNORE_COMMIT": "",
            "FAKE_CURL_CODE": "200",
            "FAKE_PGREP_RC": "1",
            "FAKE_FLOCK_RC": "0",
            "FAKE_SHIP_RC": "0",
            "FAKE_SSH_TEST_RC": "0",
            "FAKE_VM_FILE": str(vm_file),
            "FAKE_TEMPLATE": str(template),
            "FAKE_COMPARER": str(REPO_ROOT / "scripts" / "deploy" / "host_config_keys.py"),
            "FAKE_CORE_CONFIG": str(REPO_ROOT / "core" / "kata_core" / "config.py"),
            "KATA_DEPLOY_ENV_FILE": str(env_file),
            "KATA_DEPLOY_SHIP": str(ship),
        }
        yield Sandbox(
            root=root,
            bin_dir=bin_dir,
            env_file=env_file,
            state_file=state_dir / "deployed.sha",
            log=log,
            env=env,
        )


def test_skips_when_master_is_already_recorded(sandbox: Sandbox) -> None:
    sandbox.state_file.parent.mkdir(parents=True)
    sandbox.state_file.write_text(MASTER_SHA + "\n")

    result = sandbox.run()

    assert result.returncode == 0
    assert "already deployed; skipping" in result.stdout
    assert "ship cwd=" not in sandbox.log_text()


def test_force_deploys_an_unchanged_master(sandbox: Sandbox) -> None:
    sandbox.state_file.parent.mkdir(parents=True)
    sandbox.state_file.write_text(MASTER_SHA + "\n")

    result = sandbox.run("--force")

    assert result.returncode == 0, result.stderr
    assert "ship cwd=" in sandbox.log_text()


def test_records_the_commit_after_ship_and_core_check(sandbox: Sandbox) -> None:
    sandbox.state_file.parent.mkdir(parents=True)
    sandbox.state_file.write_text(OLD_SHA + "\n")

    result = sandbox.run()

    assert result.returncode == 0, result.stderr
    assert sandbox.state_file.read_text() == MASTER_SHA + "\n"
    assert "/v1/oidc/extension-settings" in sandbox.log_text()
    assert "target=deploy@vm.invalid dir=/srv/kata" in sandbox.log_text()


def test_refuses_when_master_ci_is_red(sandbox: Sandbox) -> None:
    sandbox.env["FAKE_CI_STATE"] = "completed failure"

    result = sandbox.run()

    assert result.returncode != 0
    assert "not green" in result.stderr
    assert "ship cwd=" not in sandbox.log_text()
    assert not sandbox.state_file.exists()


def test_asks_gh_for_the_run_of_the_deployed_commit(sandbox: Sandbox) -> None:
    result = sandbox.run()

    assert result.returncode == 0, result.stderr
    assert f"--commit {MASTER_SHA} --limit 1" in sandbox.log_text()


def test_refuses_when_only_another_workflow_is_green_for_the_commit(sandbox: Sandbox) -> None:
    sandbox.env["FAKE_CI_STATE"] = "completed failure"
    sandbox.env["FAKE_OTHER_STATE"] = "completed success"

    result = sandbox.run()

    assert result.returncode != 0
    assert "not green" in result.stderr
    assert "ship cwd=" not in sandbox.log_text()
    assert not sandbox.state_file.exists()


def test_refuses_when_no_master_run_exists_for_the_commit(sandbox: Sandbox) -> None:
    sandbox.env["FAKE_CI_COMMIT"] = OLD_SHA

    result = sandbox.run()

    assert result.returncode != 0
    assert "no master CI run" in result.stderr
    assert "ship cwd=" not in sandbox.log_text()
    assert not sandbox.state_file.exists()


def test_refuses_when_the_run_for_the_commit_is_in_progress(sandbox: Sandbox) -> None:
    sandbox.env["FAKE_CI_STATE"] = "in_progress None"

    result = sandbox.run()

    assert result.returncode != 0
    assert "not green" in result.stderr
    assert "ship cwd=" not in sandbox.log_text()


def test_green_run_for_another_commit_does_not_pass(sandbox: Sandbox) -> None:
    # gh ignores --commit and serves the newest green run, which is for OLD_SHA.
    sandbox.env["FAKE_GH_IGNORE_COMMIT"] = "1"
    sandbox.env["FAKE_RUN_SHA"] = OLD_SHA

    result = sandbox.run()

    assert result.returncode != 0
    assert "is for fedcba987654" in result.stderr
    assert "ship cwd=" not in sandbox.log_text()
    assert not sandbox.state_file.exists()


def test_missing_env_file_fails_clearly(sandbox: Sandbox) -> None:
    sandbox.env["KATA_DEPLOY_ENV_FILE"] = str(sandbox.root / "absent.env")

    result = sandbox.run()

    assert result.returncode != 0
    assert "env file" in result.stderr
    assert "is missing" in result.stderr
    assert sandbox.log_text() == ""


def test_removes_worktree_when_ship_fails(sandbox: Sandbox) -> None:
    sandbox.env["FAKE_SHIP_RC"] = "1"

    result = sandbox.run()

    assert result.returncode != 0
    ship_line = next(
        line for line in sandbox.log_text().splitlines() if line.startswith("ship cwd=")
    )
    worktree = Path(ship_line.split(" target=")[0].removeprefix("ship cwd="))
    assert not worktree.exists()
    assert "worktree remove --force" in sandbox.log_text()
    assert not sandbox.state_file.exists()


def test_second_run_exits_quietly_while_lock_is_held(sandbox: Sandbox) -> None:
    sandbox.env["FAKE_FLOCK_RC"] = "1"

    result = sandbox.run()

    assert result.returncode == 0
    assert result.stdout == ""
    assert "ship cwd=" not in sandbox.log_text()


def test_auto_stays_out_of_a_running_pipeline_run(sandbox: Sandbox) -> None:
    sandbox.env["FAKE_PGREP_RC"] = "0"

    result = sandbox.run("--auto")

    assert result.returncode == 0
    assert "pgrep -x " in sandbox.log_text()
    assert "git " not in sandbox.log_text()


def test_refuses_when_core_does_not_answer_200(sandbox: Sandbox) -> None:
    sandbox.env["FAKE_CURL_CODE"] = "503"

    result = sandbox.run()

    assert result.returncode != 0
    assert "returned 503, expected 200" in result.stderr
    assert not sandbox.state_file.exists()


def test_refuses_when_vm_host_config_lacks_a_template_key(sandbox: Sandbox) -> None:
    short = sandbox.root / "vm-short.toml"
    short.write_text(VM_MISSING_KEY)
    sandbox.env["FAKE_VM_FILE"] = str(short)

    result = sandbox.run()

    assert result.returncode != 0
    assert "core.host" in result.stdout
    assert "without a default" in result.stderr
    assert "ship cwd=" not in sandbox.log_text()
    assert not sandbox.state_file.exists()
    combined = result.stdout + result.stderr
    assert "vm-only-value" not in combined
    assert "deploy@vm.invalid" not in combined


def test_deploys_when_vm_host_config_has_every_template_key(sandbox: Sandbox) -> None:
    result = sandbox.run()

    assert result.returncode == 0, result.stderr
    assert "ship cwd=" in sandbox.log_text()
    assert sandbox.state_file.read_text() == MASTER_SHA + "\n"


def test_deploys_when_vm_host_config_lacks_only_a_defaulted_key(sandbox: Sandbox) -> None:
    lacking = sandbox.root / "vm-defaulted.toml"
    lacking.write_text(VM_MISSING_DEFAULTED_KEY)
    sandbox.env["FAKE_VM_FILE"] = str(lacking)

    result = sandbox.run()

    assert result.returncode == 0, result.stderr
    assert "jobs.source_read_lease_seconds: default used" in result.stdout
    assert "ship cwd=" in sandbox.log_text()
    assert sandbox.state_file.read_text() == MASTER_SHA + "\n"


def test_missing_vm_host_config_passes_so_ship_copies_the_template(sandbox: Sandbox) -> None:
    sandbox.env["FAKE_SSH_TEST_RC"] = "1"

    result = sandbox.run()

    assert result.returncode == 0, result.stderr
    assert "ship cwd=" in sandbox.log_text()


def test_refuses_when_ssh_to_the_vm_fails(sandbox: Sandbox) -> None:
    sandbox.env["FAKE_SSH_TEST_RC"] = "255"

    result = sandbox.run()

    assert result.returncode != 0
    assert "cannot check the VM host config over ssh" in result.stderr
    assert "ship cwd=" not in sandbox.log_text()
    assert "deploy@vm.invalid" not in result.stdout + result.stderr
