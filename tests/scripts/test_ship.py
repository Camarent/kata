"""deploy/ship.sh: dry run, dirty tree, copy list, tag written, rollback, missing target.

Each test works in its own temp dir: a copy of deploy/ and scripts/deploy/ in a fresh git repo,
and fake docker and ssh first on PATH. Nothing reaches a real Docker daemon or VM; the temp dir
is removed when the test ends.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import tarfile
from collections.abc import Iterator
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).parents[2]
SHIP = REPO_ROOT / "deploy" / "ship.sh"

FAKE_DOCKER = """#!/usr/bin/env bash
echo "docker $*" >> "$FAKE_LOG"
case " $* " in *" build "*) echo "build-env KATA_TAILNET_NAME=${KATA_TAILNET_NAME:-unset}" >> "$FAKE_LOG" ;; esac
for arg in "$@"; do
  if [ "$arg" = config ]; then cat "$FAKE_MODEL"; exit 0; fi
done
if [ "$1" = save ]; then echo IMAGE-BYTES; fi
exit 0
"""

FAKE_SSH = """#!/usr/bin/env bash
echo "ssh $*" >> "$FAKE_LOG"
case "$*" in
  *"test -e"*) exit "${FAKE_HOST_CONFIG_RC:-1}" ;;
  *"--status running"*) echo "${FAKE_RUNNING_SERVICES:-}" ;;
  *"pg_dump"*) exit "${FAKE_DUMP_RC:-0}" ;;
  *"test -s"*) exit "${FAKE_DUMP_SIZE_RC:-0}" ;;
  *"image ls"*) printf '%s\n' "${FAKE_IMAGES:-}" ;;
  *"cat "*) cat "$FAKE_VM_HOST_CONFIG_FILE"; exit $? ;;
  *"-xf -"*) cat > "$FAKE_LOG_DIR/tar.bin" ;;
  *) cat > /dev/null ;;
esac
exit 0
"""

# A normalised compose model that passes every validate_stack rule (the shape docker compose config prints).
MODEL = {
    "services": {
        "postgres": {"image": "postgres:17", "mem_limit": 1073741824},
        "migrate": {"image": "kata:validate", "mem_limit": 805306368},
        "core": {
            "image": "kata:validate",
            "mem_limit": 805306368,
            "depends_on": {"migrate": {"condition": "service_completed_successfully"}},
        },
        "worker": {
            "image": "kata:validate",
            "mem_limit": 268435456,
            "depends_on": {"core": {"condition": "service_healthy"}},
        },
        "caddy": {
            "image": "caddy:2.11-alpine",
            "mem_limit": 134217728,
            "ports": [{"target": 443, "published": "9443", "host_ip": "127.0.0.1"}],
        },
    },
    "secrets": {"worker_token": {"file": "/run/secrets/worker_token"}},
}


def _git(repo: Path, *args: str) -> str:
    result = subprocess.run(
        ["git", "-C", str(repo), "-c", "user.name=test", "-c", "user.email=test@example.com",
         "-c", "commit.gpgsign=false", *args],
        capture_output=True,
        text=True,
        timeout=60,
        check=True,
    )
    return result.stdout.strip()


@pytest.fixture
def work(tmp_path: Path) -> Iterator[Path]:
    """Temp dir with a repo copy (committed, clean), fake docker and ssh, and the model file."""
    repo = tmp_path / "repo"
    shutil.copytree(REPO_ROOT / "deploy", repo / "deploy", ignore=shutil.ignore_patterns("__pycache__"))
    shutil.copytree(REPO_ROOT / "scripts" / "deploy", repo / "scripts" / "deploy",
                    ignore=shutil.ignore_patterns("__pycache__"))
    # host_config_keys.py loads the core config module for its defaults, found above the script.
    (repo / "core" / "kata_core").mkdir(parents=True)
    shutil.copy(REPO_ROOT / "core" / "kata_core" / "config.py", repo / "core" / "kata_core" / "config.py")
    (repo / "config").mkdir()
    shutil.copy(REPO_ROOT / "config" / "kata.example.toml", repo / "config" / "kata.example.toml")
    shutil.copy(REPO_ROOT / ".dockerignore", repo / ".dockerignore")
    (repo / "deploy" / "secrets").mkdir()
    (repo / "deploy" / "secrets" / "worker_token").write_text("not-a-real-token\n", encoding="utf-8")
    _git(repo, "init", "-q")
    _git(repo, "add", "-A")
    _git(repo, "commit", "-q", "-m", "init")

    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    for name, body in (("docker", FAKE_DOCKER), ("ssh", FAKE_SSH)):
        fake = bin_dir / name
        fake.write_text(body, encoding="utf-8")
        fake.chmod(0o755)
    model = tmp_path / "model.json"
    model.write_text(json.dumps(MODEL), encoding="utf-8")
    yield tmp_path


def _ship(
    work: Path,
    *args: str,
    drop: tuple[str, ...] = (),
    overrides: dict[str, str] | None = None,
) -> subprocess.CompletedProcess[str]:
    env = {
        **os.environ,
        "PATH": f"{work / 'bin'}{os.pathsep}{os.environ['PATH']}",
        "FAKE_LOG": str(work / "ship.log"),
        "FAKE_LOG_DIR": str(work),
        "FAKE_MODEL": str(work / "model.json"),
        "FAKE_VM_HOST_CONFIG_FILE": str(work / "repo" / "deploy" / "kata.host.toml"),
        "KATA_SHIP_TARGET": "vm.example",
        "KATA_SHIP_DIR": "/srv/kata/deploy",
        "KATA_SHIP_HEALTH_WAIT": "0",
        **(overrides or {}),
    }
    for key in drop:
        env.pop(key)
    return subprocess.run(
        ["bash", str(work / "repo" / "deploy" / "ship.sh"), *args],
        env=env,
        cwd=work / "repo",
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
    )


def _log(work: Path) -> str:
    log = work / "ship.log"
    return log.read_text(encoding="utf-8") if log.exists() else ""


def _short_sha(work: Path) -> str:
    return _git(work / "repo", "rev-parse", "--short", "HEAD")


def test_dry_run_prints_steps_and_runs_nothing(work: Path):
    result = _ship(work, "--dry-run")
    assert result.returncode == 0, result.stderr
    assert "dry-run: build kata:" in result.stdout
    assert "dry-run: copy deploy files" in result.stdout
    assert "dry-run: back up the database" in result.stdout
    assert "dry-run: prune old kata images" in result.stdout
    assert "dry-run: no step ran" in result.stdout
    assert _log(work) == ""


def test_dirty_tree_is_refused(work: Path):
    (work / "repo" / "deploy" / "versions.env").write_text("PY_BASE_IMAGE=changed\n", encoding="utf-8")
    result = _ship(work)
    assert result.returncode == 1
    assert "dirty" in result.stderr
    assert _log(work) == ""


def test_secrets_and_dockerfile_never_in_copy_list(work: Path):
    result = _ship(work)
    assert result.returncode == 0, result.stderr
    with tarfile.open(work / "tar.bin") as archive:
        names = {member.name.removeprefix("./") for member in archive.getmembers()}
    assert "compose.yaml" in names
    assert not [name for name in names if name == "secrets" or name.startswith("secrets/")]
    assert "Dockerfile" not in names


def _tar_names(work: Path) -> set[str]:
    with tarfile.open(work / "tar.bin") as archive:
        return {member.name.removeprefix("./") for member in archive.getmembers()}


def test_host_config_is_copied_on_first_ship(work: Path):
    """No kata.host.toml on the VM (test -e exits 1): the file is shipped."""
    result = _ship(work)
    assert result.returncode == 0, result.stderr
    assert "kata.host.toml" in _tar_names(work)
    assert "keeping the VM copy" not in result.stdout


def test_existing_host_config_on_vm_is_kept(work: Path):
    """kata.host.toml exists on the VM: it is left out of the tar and the other files still ship."""
    result = _ship(work, overrides={"FAKE_HOST_CONFIG_RC": "0"})
    assert result.returncode == 0, result.stderr
    names = _tar_names(work)
    assert "kata.host.toml" not in names
    assert "compose.yaml" in names
    assert "keeping the VM copy" in result.stdout
    assert "test -e /srv/kata/deploy/kata.host.toml" in _log(work)


def test_reset_host_config_overwrites_existing_file(work: Path):
    """--reset-host-config ships kata.host.toml even when the VM already has one, and never checks the VM."""
    result = _ship(work, "--reset-host-config", overrides={"FAKE_HOST_CONFIG_RC": "0"})
    assert result.returncode == 0, result.stderr
    assert "kata.host.toml" in _tar_names(work)
    assert "test -e" not in _log(work)


def test_vm_host_config_missing_defaulted_key_still_ships(work: Path):
    """The kept VM copy lacks only a key with a default: the ship lists it and goes on."""
    vm_file = work / "vm-kata.host.toml"
    template = (work / "repo" / "deploy" / "kata.host.toml").read_text(encoding="utf-8")
    vm_file.write_text(template.replace("source_read_lease_seconds = 7200", ""), encoding="utf-8")
    tmp_dir = work / "tmp"
    tmp_dir.mkdir()
    result = _ship(
        work,
        overrides={
            "FAKE_HOST_CONFIG_RC": "0",
            "FAKE_VM_HOST_CONFIG_FILE": str(vm_file),
            "TMPDIR": str(tmp_dir),
        },
    )
    assert result.returncode == 0, result.stderr
    assert "lacks key jobs.source_read_lease_seconds: default used" in result.stdout
    assert "keeping the VM copy" in result.stdout
    assert "compose.yaml" in _tar_names(work)
    assert list(tmp_dir.iterdir()) == [], "the VM config copy must not outlive the ship"


def test_vm_host_config_missing_no_default_key_refuses_and_lists_it(work: Path):
    """The kept VM copy lacks a no-default key: the ship exits 1, names the key, copies nothing."""
    vm_file = work / "vm-kata.host.toml"
    template = (work / "repo" / "deploy" / "kata.host.toml").read_text(encoding="utf-8")
    vm_file.write_text(template.replace('host = "0.0.0.0"\n', "", 1), encoding="utf-8")
    tmp_dir = work / "tmp"
    tmp_dir.mkdir()
    result = _ship(
        work,
        overrides={
            "FAKE_HOST_CONFIG_RC": "0",
            "FAKE_VM_HOST_CONFIG_FILE": str(vm_file),
            "TMPDIR": str(tmp_dir),
        },
    )
    assert result.returncode == 1
    assert "lacks key core.host: no default" in result.stdout
    assert "refusing to ship" in result.stderr
    assert "keeping the VM copy" in result.stdout
    assert not (work / "tar.bin").exists()
    assert list(tmp_dir.iterdir()) == [], "the VM config copy must not outlive the ship"


def test_vm_host_config_differs_warns(work: Path):
    """The kept VM copy has every key but a different value: the ship warns, keeps the VM copy and exits 0."""
    vm_file = work / "vm-kata.host.toml"
    template = (work / "repo" / "deploy" / "kata.host.toml").read_text(encoding="utf-8")
    vm_file.write_text(template.replace("port = 8080", "port = 9090"), encoding="utf-8")
    result = _ship(work, overrides={"FAKE_HOST_CONFIG_RC": "0", "FAKE_VM_HOST_CONFIG_FILE": str(vm_file)})
    assert result.returncode == 0, result.stderr
    assert "WARNING" in result.stdout
    assert "--reset-host-config" in result.stdout
    assert "kata.host.toml" not in _tar_names(work)


def test_vm_host_config_same_no_warning(work: Path):
    """The kept VM copy matches deploy/kata.host.toml: no warning, the VM copy is still kept."""
    vm_file = work / "repo" / "deploy" / "kata.host.toml"
    result = _ship(work, overrides={"FAKE_HOST_CONFIG_RC": "0", "FAKE_VM_HOST_CONFIG_FILE": str(vm_file)})
    assert result.returncode == 0, result.stderr
    assert "keeping the VM copy" in result.stdout
    assert "WARNING" not in result.stdout


def test_vm_host_config_unreadable_refuses(work: Path):
    """The read of the kept VM copy fails over ssh: the VM state is unknown, so the ship refuses and copies nothing."""
    missing = work / "missing-kata.host.toml"
    tmp_dir = work / "tmp"
    tmp_dir.mkdir()
    result = _ship(
        work,
        overrides={
            "FAKE_HOST_CONFIG_RC": "0",
            "FAKE_VM_HOST_CONFIG_FILE": str(missing),
            "TMPDIR": str(tmp_dir),
        },
    )
    assert result.returncode == 1
    assert "cannot read" in result.stderr
    assert not (work / "tar.bin").exists()
    assert list(tmp_dir.iterdir()) == [], "the VM config copy must not outlive the ship"


def test_reset_host_config_no_warning(work: Path):
    """--reset-host-config overwrites the VM copy, so it never reads it back and never warns."""
    vm_file = work / "vm-kata.host.toml"
    vm_file.write_text("toml = 2\n", encoding="utf-8")
    result = _ship(
        work, "--reset-host-config",
        overrides={"FAKE_HOST_CONFIG_RC": "0", "FAKE_VM_HOST_CONFIG_FILE": str(vm_file)},
    )
    assert result.returncode == 0, result.stderr
    assert "kata.host.toml" in _tar_names(work)
    assert "WARNING" not in result.stdout
    assert "cat " not in _log(work)


def test_unreachable_vm_stops_before_copy(work: Path):
    """ssh exit 255 (VM unreachable) is not 'missing': the ship stops and copies nothing."""
    result = _ship(work, overrides={"FAKE_HOST_CONFIG_RC": "255"})
    assert result.returncode == 1
    assert "could not check" in result.stderr
    assert not (work / "tar.bin").exists()
    assert "-xf -" not in _log(work)


def test_dry_run_prints_host_config_choice(work: Path):
    result = _ship(work, "--dry-run")
    assert result.returncode == 0, result.stderr
    assert "dry-run: kata.host.toml is kept if it exists on the VM" in result.stdout
    result = _ship(work, "--dry-run", "--reset-host-config")
    assert result.returncode == 0, result.stderr
    assert "dry-run: kata.host.toml is overwritten on the VM" in result.stdout
    assert _log(work) == ""


def test_tag_is_written_to_vm_env_and_stack_started(work: Path):
    result = _ship(work)
    assert result.returncode == 0, result.stderr
    sha = _short_sha(work)
    log = _log(work)
    assert f"docker save kata:{sha}" in log
    assert "ssh -- vm.example docker load" in log
    assert f"KATA_IMAGE_TAG={sha}" in log
    assert "env/small.env" in log
    assert "up -d" in log
    assert "exec -T core" in log


def test_deep_health_loads_versions_env_like_start(work: Path):
    """compose interpolates image pins on every call; exec without versions.env failed on the first real ship."""
    result = _ship(work)
    assert result.returncode == 0, result.stderr
    line = next(ln for ln in _log(work).splitlines() if "exec -T core" in ln)
    assert ". ./versions.env" in line


def test_build_gets_the_env_profile_and_a_build_only_tailnet_name(work: Path):
    """Compose refuses to build without the resource limits and the tailnet name (found on the first real ship)."""
    result = _ship(work)
    assert result.returncode == 0, result.stderr
    log = _log(work)
    assert "compose --env-file deploy/env/small.env -f deploy/compose.yaml -f deploy/compose.build.yaml build" in log
    assert "build-env KATA_TAILNET_NAME=unset" not in log
    assert "build-env KATA_TAILNET_NAME=build.invalid" in log


def test_build_uses_the_repo_profile_not_the_vm_env_file(work: Path):
    """The VM env file exists only on the VM: a ship with env/vm.env must still build from a repo profile."""
    result = _ship(work, overrides={"KATA_SHIP_ENV_FILE": "env/vm.env"})
    assert result.returncode == 0, result.stderr
    log = _log(work)
    assert "compose --env-file deploy/env/small.env -f deploy/compose.yaml" in log
    assert "deploy/env/vm.env" not in log
    assert "KATA_IMAGE_TAG=" in log and "env/vm.env" in log


def test_rollback_ships_the_given_tag_without_building(work: Path):
    result = _ship(work, "--rollback", "v1.2")
    assert result.returncode == 0, result.stderr
    log = _log(work)
    assert "docker image inspect kata:v1.2" in log
    assert "docker save kata:v1.2" in log
    assert "KATA_IMAGE_TAG=v1.2" in log
    assert "build" not in log


def test_unsafe_remote_dir_is_refused_before_any_ssh(work: Path):
    result = _ship(work, overrides={"KATA_SHIP_DIR": "/srv/kata;touch /tmp/pwned"})
    assert result.returncode == 2
    assert "letters, digits" in result.stderr
    assert _log(work) == ""


def test_target_with_leading_dash_is_refused_before_any_ssh(work: Path):
    result = _ship(work, overrides={"KATA_SHIP_TARGET": "-oProxyCommand=touch_pwned"})
    assert result.returncode == 2
    assert "KATA_SHIP_TARGET must look like" in result.stderr
    assert _log(work) == ""


def test_missing_target_fails(work: Path):
    result = _ship(work, drop=("KATA_SHIP_TARGET",))
    assert result.returncode != 0
    assert "KATA_SHIP_TARGET is required" in result.stderr
    assert _log(work) == ""


def _log_lines_with(work: Path, text: str) -> list[str]:
    return [line for line in _log(work).splitlines() if text in line]


def test_backup_dumps_before_compose_up(work: Path):
    """postgres runs on the VM: the custom-format dump is taken before compose up, and checked non-empty."""
    result = _ship(work, overrides={"FAKE_RUNNING_SERVICES": "postgres"})
    assert result.returncode == 0, result.stderr
    log = _log(work)
    assert "pg_dump" in log
    assert "test -s backup/kata-" in log
    assert log.index("pg_dump") < log.index("up -d")


def test_backup_skipped_when_postgres_absent(work: Path):
    """First ship: postgres is not running, so no dump is taken and the ship goes on."""
    result = _ship(work)
    assert result.returncode == 0, result.stderr
    assert "skipping the database backup" in result.stdout
    assert "pg_dump" not in _log(work)
    assert "up -d" in _log(work)


def test_failed_dump_stops_before_compose_up(work: Path):
    result = _ship(work, overrides={"FAKE_RUNNING_SERVICES": "postgres", "FAKE_DUMP_RC": "1"})
    assert result.returncode == 1
    assert "failed or is empty" in result.stderr
    assert "up -d" not in _log(work)
    assert _log_lines_with(work, "rm -f backup/kata-")


def test_empty_dump_stops_before_compose_up(work: Path):
    result = _ship(work, overrides={"FAKE_RUNNING_SERVICES": "postgres", "FAKE_DUMP_SIZE_RC": "1"})
    assert result.returncode == 1
    assert "failed or is empty" in result.stderr
    assert "up -d" not in _log(work)
    assert _log_lines_with(work, "rm -f backup/kata-")


def test_old_images_pruned_keeping_shipped_and_previous_tag(work: Path):
    """Four kata tags on the VM: the shipped one and the newest other (previous) stay, the two oldest go."""
    sha = _short_sha(work)
    images = "\n".join([f"kata:{sha}", "kata:prev", "kata:old1", "kata:old2"])
    result = _ship(work, overrides={"FAKE_IMAGES": images})
    assert result.returncode == 0, result.stderr
    removals = _log_lines_with(work, "image rm")
    assert len(removals) == 1
    assert "kata:old1" in removals[0]
    assert "kata:old2" in removals[0]
    assert "kata:prev" not in removals[0]
    assert f"kata:{sha}" not in removals[0]
