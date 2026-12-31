"""scripts/dev/check-all.sh CI job modes (--ci-python, --ci-js, --ci-chrome, --ci-firefox).

Each run copies check-all.sh into a sandbox with stubs: a qrun stub that logs every step's argv and
does not run it, a Postgres stub that writes a marker when called, a browser installer stub, a selector
stub, and a venv python that answers --version and runs the selector. The sandbox, its HOME and TMPDIR
live in tmp_path and are removed by pytest. No venv, npm or Postgres runs.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest

REPO_ROOT = Path(__file__).parents[2]
SCRIPT = REPO_ROOT / "scripts" / "dev" / "check-all.sh"

STUB_SELECTOR = """import os
import sys
from pathlib import Path

folder = Path(sys.argv[sys.argv.index("--review-dir") + 1])
folder.mkdir(parents=True, exist_ok=True)
(folder / "REVIEW.txt").write_text("scope: changed\\n", encoding="utf-8")
sys.exit(int(os.environ["STUB_SELECTOR_EXIT"]))
"""
STUB_QRUN = """import json
import os
import sys

with open(os.environ["STUB_LOG"], "a", encoding="utf-8") as log:
    step = {"argv": sys.argv[2:], "shots": os.environ.get("KATA_BROWSER_SHOTS_DIR", "")}
    log.write(json.dumps(step) + "\\n")
"""
STUB_PG = '#!/usr/bin/env bash\necho called >> "$STUB_PG_LOG"\n'
STUB_BROWSERS = "#!/usr/bin/env bash\nexit ${STUB_BROWSERS_EXIT:-0}\n"
# Answers --version for setup_python; any other call runs the real interpreter (the selector stub).
STUB_VENV_PYTHON = (
    '#!/usr/bin/env bash\nif [ "$1" = "--version" ]; then echo "Python 3.14.0"; exit 0; fi\n'
    'exec "{python}" "$@"\n'
)
# Tools the script needs while PATH holds only the sandbox bin.
NEEDED_TOOLS = (
    "bash",
    "dirname",
    "mktemp",
    "rm",
    "cat",
    "grep",
    "nproc",
    "cp",
    "mkdir",
    "python3",
    "env",
    "flock",
)
DIRS = (
    "extension/node_modules",
    "extension/dist",
    "editor/node_modules",
    "extension/tools-js/node_modules",
)


@pytest.fixture
def test_subprocess_env_home(tmp_path: Path) -> dict[str, str]:
    """The environment of every subprocess run: HOME, XDG_STATE_HOME and TMPDIR inside tmp_path."""
    env = dict(os.environ, HOME=str(tmp_path / "home"), XDG_STATE_HOME=str(tmp_path / "state"))
    env["TMPDIR"] = str(tmp_path)
    for name in (
        "KATA_BROWSER_SHOTS_DIR",
        "KATA_BROWSER_TIMING_DIR",
        "PYTEST_ADDOPTS",
        "STUB_BROWSERS_EXIT",
    ):
        env.pop(name, None)
    (tmp_path / "home").mkdir()
    for key in ("HOME", "XDG_STATE_HOME", "TMPDIR"):
        assert Path(env[key]).is_relative_to(tmp_path), f"{key} escapes tmp_path"
    return env


@pytest.fixture
def sandbox(tmp_path: Path) -> Path:
    """A copy of check-all.sh with the stubs it calls and the dirs it checks."""
    root = tmp_path / "root"
    dev = root / "scripts" / "dev"
    dev.mkdir(parents=True)
    shutil.copy(SCRIPT, dev / "check-all.sh")
    (dev / "ui_changed.py").write_text(STUB_SELECTOR, encoding="utf-8")
    (dev / "pg.sh").write_text(STUB_PG, encoding="utf-8")
    (dev / "install-browsers.sh").write_text(STUB_BROWSERS, encoding="utf-8")
    (root / ".venv" / "bin").mkdir(parents=True)
    (root / ".venv" / "bin" / "python").write_text(
        STUB_VENV_PYTHON.format(python=sys.executable), encoding="utf-8"
    )
    (root / "qrun.py").write_text(STUB_QRUN, encoding="utf-8")
    for rel in DIRS:
        (root / rel).mkdir(parents=True)
    for path in (dev / "pg.sh", dev / "install-browsers.sh", root / ".venv" / "bin" / "python"):
        path.chmod(0o755)
    return root


def _link_needed_tools(bin_dir: Path) -> None:
    """Symlink the tools the script needs into bin_dir, so PATH can hold only bin_dir."""
    for tool in NEEDED_TOOLS:
        found = shutil.which(tool)
        assert found, f"{tool} not found on PATH"
        (bin_dir / tool).symlink_to(found)


def _chrome_bin(bin_dir: Path) -> Path:
    """A bin dir with google-chrome and chromedriver exit-0 stubs and the tools the script needs."""
    bin_dir.mkdir()
    for tool in ("google-chrome", "chromedriver"):
        (bin_dir / tool).write_text("#!/usr/bin/env bash\nexit 0\n", encoding="utf-8")
        (bin_dir / tool).chmod(0o755)
    _link_needed_tools(bin_dir)
    return bin_dir


def _run(
    sandbox: Path,
    env: dict[str, str],
    mode: str,
    *,
    selector_exit: int = 0,
    browsers_exit: int = 0,
    path: str | None = None,
) -> tuple[subprocess.CompletedProcess[str], list[dict[str, Any]], bool]:
    """Run check-all.sh MODE. Return the result, the logged steps and whether Postgres was called."""
    log = sandbox.parent / f"steps-{mode.strip('-')}-{selector_exit}-{browsers_exit}.jsonl"
    pg_log = sandbox.parent / "pg-called.txt"
    log.unlink(missing_ok=True)  # a repeat run of the same mode in one sandbox starts a fresh log
    run_env = dict(
        env,
        KATA_QRUN=str(sandbox / "qrun.py"),
        STUB_LOG=str(log),
        STUB_PG_LOG=str(pg_log),
        STUB_SELECTOR_EXIT=str(selector_exit),
        STUB_BROWSERS_EXIT=str(browsers_exit),
    )
    if path is not None:
        run_env["PATH"] = path
    result = subprocess.run(
        ["bash", str(sandbox / "scripts" / "dev" / "check-all.sh"), mode],
        cwd=sandbox,
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
        env=run_env,
    )
    steps = (
        [json.loads(line) for line in log.read_text(encoding="utf-8").splitlines()]
        if log.exists()
        else []
    )
    return result, steps, pg_log.exists()


def _argvs(steps: list[dict[str, Any]]) -> list[list[str]]:
    return [step["argv"] for step in steps]


def _marker(argv: list[str]) -> str | None:
    """The -m expression given to pytest in argv, or None for a non-pytest step."""
    if "pytest" not in argv:
        return None
    index = argv.index("-m", argv.index("pytest"))
    return argv[index + 1]


def _pytest_expr(steps: list[dict[str, Any]]) -> list[str]:
    """The -m expression of every pytest step, in run order."""
    return [marker for argv in _argvs(steps) if (marker := _marker(argv)) is not None]


# Final-mode marker expressions whose cases a CI engine's full expression already runs (the two C7
# exceptions): the merge browser smoke and each engine's final core tier.
FINAL_EXPR_TO_FULL_ENGINE = {
    "browser and smoke": "browser and firefox",
    "browser and firefox and core": "browser and firefox",
    "browser and firefox and (core or shots)": "browser and firefox",
    "browser and chrome and core": "browser and chrome",
    "browser and chrome and (core or shots)": "browser and chrome",
}


def _key(argv: list[str], expr_map: dict[str, str] | None = None) -> tuple[str, ...]:
    """A step argv with the run-dir and junit paths made run-independent; the -m value stays.

    expr_map rewrites -m values (the final-mode exceptions map to the engine's full expression);
    without it the expression is compared as logged.
    """
    out = []
    skip_next = False
    for arg in argv:
        if skip_next:
            out.append(expr_map.get(arg, arg) if expr_map else arg)
            skip_next = False
        elif arg == "-m":
            out.append(arg)
            skip_next = True
        elif arg.startswith("--junitxml="):
            out.append("--junitxml=J")
        else:
            out.append(arg)
    return tuple(out)


@pytest.mark.parametrize("mode", ["--ci-js", "--ci-python"], ids=["js", "python"])
def test_rejects_ci_flag_combined_with_another_mode(
    sandbox: Path, test_subprocess_env_home: dict[str, str], mode: str
) -> None:
    combined = subprocess.run(
        ["bash", str(sandbox / "scripts" / "dev" / "check-all.sh"), mode, "--unit"],
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
        env=test_subprocess_env_home,
    )
    assert combined.returncode == 2
    assert "mode flags cannot be combined" in combined.stderr


def test_rejects_unknown_argument_with_exit_2(
    sandbox: Path, test_subprocess_env_home: dict[str, str]
) -> None:
    result = subprocess.run(
        ["bash", str(sandbox / "scripts" / "dev" / "check-all.sh"), "--ci-js", "--bogus"],
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
        env=test_subprocess_env_home,
    )
    assert result.returncode == 2
    assert "unknown argument: --bogus" in result.stderr


def test_ci_python_runs_final_coverage_and_e2e_without_postgres(
    sandbox: Path, test_subprocess_env_home: dict[str, str]
) -> None:
    result, steps, pg_called = _run(sandbox, test_subprocess_env_home, "--ci-python")
    argvs = _argvs(steps)
    merge = [a for a in argvs if _marker(a) == "not e2e and not browser"]
    e2e = [a for a in argvs if _marker(a) == "e2e and not browser"]
    assert result.returncode == 0, result.stdout + result.stderr
    assert any("--cov-fail-under=90" in a for a in merge)
    assert e2e and not any(arg.startswith("--cov") for arg in e2e[0])
    assert not pg_called


def test_ci_python_mypy_includes_worker_package(
    sandbox: Path, test_subprocess_env_home: dict[str, str]
) -> None:
    _, steps, _ = _run(sandbox, test_subprocess_env_home, "--ci-python")
    mypy = [a for a in _argvs(steps) if any(arg.endswith("mypy") for arg in a)]
    assert mypy and "worker/kata_worker" in mypy[0]


def test_ci_js_runs_extension_then_editor_in_order(
    sandbox: Path, test_subprocess_env_home: dict[str, str]
) -> None:
    result, steps, _ = _run(sandbox, test_subprocess_env_home, "--ci-js")
    names = [" ".join(a) for a in _argvs(steps)]
    wanted = [
        "--prefix extension run build",
        "--prefix extension run test:cov",
        "baseline-gate.mjs madge",
        "baseline-gate.mjs knip",
        "--prefix editor run build",
        "--prefix editor run test:cov",
    ]
    positions = [next(i for i, n in enumerate(names) if w in n) for w in wanted]
    assert result.returncode == 0, result.stdout + result.stderr
    assert positions == sorted(positions)


@pytest.fixture
def chrome_bin(sandbox: Path) -> Path:
    """A stub bin dir holding google-chrome and chromedriver: the PATH of every --ci-chrome run here."""
    return _chrome_bin(sandbox.parent / "bin-chrome")


def test_ci_chrome_fails_without_chrome_on_path(
    sandbox: Path, test_subprocess_env_home: dict[str, str]
) -> None:
    bin_dir = sandbox.parent / "bin-no-chrome"
    bin_dir.mkdir()
    _link_needed_tools(bin_dir)
    result, steps, _ = _run(sandbox, test_subprocess_env_home, "--ci-chrome", path=str(bin_dir))
    assert result.returncode == 1
    assert "CHECK-ALL FAILED at browser_chrome" in result.stdout
    assert not steps


def test_ci_chrome_runs_full_chrome_tier_when_present(
    sandbox: Path, test_subprocess_env_home: dict[str, str], chrome_bin: Path
) -> None:
    result, steps, _ = _run(sandbox, test_subprocess_env_home, "--ci-chrome", path=str(chrome_bin))
    assert result.returncode == 0, result.stdout + result.stderr
    assert _pytest_expr(steps) == ["browser and chrome"]


def test_ci_firefox_fails_when_browsers_missing(
    sandbox: Path, test_subprocess_env_home: dict[str, str]
) -> None:
    result, steps, _ = _run(sandbox, test_subprocess_env_home, "--ci-firefox", browsers_exit=1)
    assert result.returncode == 1
    assert "CHECK-ALL FAILED at browser_firefox" in result.stdout
    assert not steps


@pytest.mark.parametrize(
    ("selector_exit", "expr", "shots"),
    [
        (0, "browser and firefox", "tests/browser-shots"),
        (10, "browser and firefox and not shots", ""),
    ],
    ids=["ui-change", "no-ui-change"],
)
def test_ci_firefox_shots_follow_selector_exit(
    sandbox: Path,
    test_subprocess_env_home: dict[str, str],
    selector_exit: int,
    expr: str,
    shots: str,
) -> None:
    result, steps, _ = _run(
        sandbox, test_subprocess_env_home, "--ci-firefox", selector_exit=selector_exit
    )
    assert result.returncode == 0, result.stdout + result.stderr
    assert _pytest_expr(steps) == [expr]
    assert [step["shots"] for step in steps if "-m" in step["argv"]] == [shots]


def test_ci_firefox_selector_crash_still_runs_shots(
    sandbox: Path, test_subprocess_env_home: dict[str, str]
) -> None:
    result, steps, _ = _run(sandbox, test_subprocess_env_home, "--ci-firefox", selector_exit=1)
    assert result.returncode == 0, result.stdout + result.stderr
    assert _pytest_expr(steps) == ["browser and firefox"]
    assert [step["shots"] for step in steps if "-m" in step["argv"]] == ["tests/browser-shots"]


def _ci_union(
    sandbox: Path, env: dict[str, str], chrome_bin: Path, modes: tuple[str, ...]
) -> set[tuple[str, ...]]:
    """The _key of every step the --ci-* modes log. --ci-chrome runs on the stub chrome bin."""
    union: set[tuple[str, ...]] = set()
    for mode in modes:
        path = str(chrome_bin) if mode == "--ci-chrome" else None
        _, steps, _ = _run(sandbox, env, mode, path=path)
        union.update(_key(argv) for argv in _argvs(steps))
    return union


def _final_steps(sandbox: Path, env: dict[str, str], chrome_bin: Path) -> list[dict[str, Any]]:
    """The logged steps of --final. Its chrome engine job needs chrome, so it runs on the stub chrome bin."""
    _, steps, _ = _run(sandbox, env, "--final", path=str(chrome_bin))
    return steps


def _assert_final_covered_by_ci(sandbox: Path, env: dict[str, str], chrome_bin: Path) -> None:
    final_steps = _final_steps(sandbox, env, chrome_bin)
    union = _ci_union(
        sandbox, env, chrome_bin, ("--ci-python", "--ci-js", "--ci-chrome", "--ci-firefox")
    )
    missing = [a for a in _argvs(final_steps) if _key(a, FINAL_EXPR_TO_FULL_ENGINE) not in union]
    # Exceptions pinned elsewhere: start_postgres is replaced by the workflow service (no step logged),
    # select_shots is covered by the --ci-* selector call (no step logged).
    assert missing == []


def _assert_core_tiers_mapped(sandbox: Path, env: dict[str, str], chrome_bin: Path) -> None:
    final_steps = _final_steps(sandbox, env, chrome_bin)
    core = [a for a in _argvs(final_steps) if (marker := _marker(a)) and "core" in marker]
    assert len(core) == 2
    union = _ci_union(sandbox, env, chrome_bin, ("--ci-chrome", "--ci-firefox"))
    for argv in core:
        assert _key(argv) not in union
        assert _key(argv, FINAL_EXPR_TO_FULL_ENGINE) in union


def test_final_and_ci_modes_cover_every_final_check_step(
    sandbox: Path, test_subprocess_env_home: dict[str, str], chrome_bin: Path
) -> None:
    """Drift guard: every check step of --final has an equal step in the union of the --ci-* modes."""
    _assert_final_covered_by_ci(sandbox, test_subprocess_env_home, chrome_bin)


def test_drift_guard_holds_without_chrome_on_ambient_path(
    sandbox: Path,
    test_subprocess_env_home: dict[str, str],
    chrome_bin: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The drift guard holds with no google-chrome or chromedriver on the ambient PATH."""
    ambient = sandbox.parent / "bin-ambient-no-chrome"
    ambient.mkdir()
    _link_needed_tools(ambient)
    monkeypatch.setenv("PATH", str(ambient))
    env = dict(test_subprocess_env_home, PATH=os.environ["PATH"])
    _assert_final_covered_by_ci(sandbox, env, chrome_bin)
    _assert_core_tiers_mapped(sandbox, env, chrome_bin)
    union = _ci_union(sandbox, env, chrome_bin, ("--ci-chrome",))
    assert "browser and chrome" in {_marker(list(key)) for key in union}


def test_drift_guard_maps_final_smoke_to_full_firefox_engine(
    sandbox: Path, test_subprocess_env_home: dict[str, str], chrome_bin: Path
) -> None:
    """Exception pinned: final's browser smoke step is covered by ci-firefox's full expression."""
    final_steps = _final_steps(sandbox, test_subprocess_env_home, chrome_bin)
    _, firefox_steps, _ = _run(sandbox, test_subprocess_env_home, "--ci-firefox")
    smoke = [a for a in _argvs(final_steps) if _marker(a) == "browser and smoke"]
    full = {_key(a) for a in _argvs(firefox_steps)}
    assert smoke
    assert _key(smoke[0]) not in full
    assert _key(smoke[0], FINAL_EXPR_TO_FULL_ENGINE) in full


def test_drift_guard_maps_final_core_tiers_to_full_engine_expressions(
    sandbox: Path, test_subprocess_env_home: dict[str, str], chrome_bin: Path
) -> None:
    """Exception pinned: each final engine core tier is covered by that engine's full expression."""
    _assert_core_tiers_mapped(sandbox, test_subprocess_env_home, chrome_bin)


def test_no_home_path_in_tracked_files(test_subprocess_env_home: dict[str, str]) -> None:
    home = str(Path.home())
    tracked = subprocess.run(
        ["git", "ls-files", "-z"],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        timeout=60,
        check=True,
        env=test_subprocess_env_home,
    ).stdout.split("\0")
    hits = []
    for rel in filter(None, tracked):
        path = REPO_ROOT / rel
        if path.is_file() and home in path.read_text(encoding="utf-8", errors="ignore"):
            hits.append(rel)
    assert hits == []


def test_link_needed_tools_rejects_missing_tool_by_name(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    real_which = shutil.which
    missing = "flock"

    def which_without_flock(name: str, *args: Any, **kwargs: Any) -> str | None:
        return None if name == missing else real_which(name, *args, **kwargs)

    monkeypatch.setattr(shutil, "which", which_without_flock)
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    with pytest.raises(AssertionError, match=missing):
        _link_needed_tools(bin_dir)
