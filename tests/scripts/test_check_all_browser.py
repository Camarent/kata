"""scripts/dev/check-all.sh: --browser is its own mode, every other pytest -m excludes the browser marker.

Static checks on the script text, one argument-parsing run, and runs of a copy of the script in a
temp sandbox with stub tools (no venv, npm or Postgres). The sandbox is removed when each test ends.
"""

from __future__ import annotations

import importlib.util
import os
import re
import subprocess
import tempfile
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).parents[2]
SCRIPT = REPO_ROOT / "scripts" / "dev" / "check-all.sh"
CONFTEST = REPO_ROOT / "tests" / "conftest.py"

# Stub for KATA_QRUN: each step runs nothing and exits 0, except a step whose argument list
# holds the STUB_FAIL value, which exits 1.
STUB_QRUN = """import os
import sys

if os.environ.get("STUB_FAIL") in sys.argv[2:]:
    sys.exit(1)
# A step whose argument list holds STUB_MARK_ARG prints STUB_MARK_LINE and exits STUB_MARK_EXIT.
# run_parallel prints a red job's whole log only after it waits for that job, so the line shows
# the run waited for the job. No sleep or polling is needed.
if os.environ.get("STUB_MARK_ARG") in sys.argv[2:]:
    print("STUB_MARK_LINE", flush=True)
    sys.exit(int(os.environ.get("STUB_MARK_EXIT", "0")))
"""
STUB_PG = "#!/usr/bin/env bash\nexit 0\n"
# install-browsers.sh: --print-dir prints a path, --status fails (browsers missing).
STUB_BROWSERS = """#!/usr/bin/env bash
case "$1" in
  --print-dir) echo /nonexistent ;;
  *) exit 1 ;;
esac
"""

# The -m argument of a pytest call: an unquoted token or one single-quoted string.
# The lookbehind skips the interpreter flag in "python -m pytest".
M_ARG = re.compile(r"(?<!python)\s-m\s+('[^']*'|\S+)")
BROWSER_VALUE = "browser"
# The -m value of the browser engine step: a shell variable filled by run_browser_engine's caller.
ENGINE_STEP_VALUE = '"$expr"'
ENGINE_EXPRESSIONS = (
    "browser and firefox",
    "browser and chrome",
    "browser and smoke",
    "browser and firefox and core",
    "browser and chrome and core",
)


def _m_args(text: str) -> list[str]:
    """Every -m value on the non-comment lines of TEXT, quotes kept."""
    values: list[str] = []
    for line in text.splitlines():
        if line.lstrip().startswith("#"):
            continue
        values.extend(match.group(1) for match in M_ARG.finditer(line))
    return values


def _excludes_browser(value: str) -> bool:
    """True when a -m value is the plain browser selection, or names the browser marker without
    selecting it (the BROWSER_OPT_IN_PATTERN from conftest does not match it).

    A value that does not name the browser marker at all (such as "not flaky") is not counted
    here: the script must exclude the browser marker by name.
    """
    expr = value.strip("'")
    if expr == BROWSER_VALUE:
        return True
    return BROWSER_VALUE in expr and _load_browser_opt_in_pattern().search(expr) is None


def _load_browser_opt_in_pattern() -> re.Pattern[str]:
    """BROWSER_OPT_IN_PATTERN from tests/conftest.py, loaded by path (tests/ is not a package)."""
    spec = importlib.util.spec_from_file_location("kata_tests_root_conftest", CONFTEST)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    pattern = module.BROWSER_OPT_IN_PATTERN
    assert isinstance(pattern, re.Pattern)
    return pattern


@pytest.mark.parametrize(
    ("markexpr", "opted_in"),
    [
        ("browser", True),
        ("browser and firefox", True),
        ("browser and chrome", True),
        ("not browser", False),
        ("not (browser)", False),
        ("not browser and not flaky", False),
        ("not (browser or flaky)", False),
        ("not  browser", False),
        ("browser or flaky", True),
        ("unit", False),
    ],
)
def test_browser_opt_in_pattern_matches_only_a_selected_browser_marker(
    markexpr: str, opted_in: bool
) -> None:
    pattern = _load_browser_opt_in_pattern()
    assert (pattern.search(markexpr) is not None) is opted_in


def test_browser_mode_cannot_combine_with_another_mode() -> None:
    result = subprocess.run(
        ["bash", str(SCRIPT), "--browser", "--py"],
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )
    assert result.returncode == 2, result.stderr
    assert "mode flags cannot be combined" in result.stderr


def test_every_other_pytest_marker_excludes_browser() -> None:
    text = SCRIPT.read_text(encoding="utf-8")
    values = _m_args(text)
    # Non-vacuous: the script has the unit, smoke, py, merge, full and browser selections.
    assert len(values) >= 6, values
    # The engine step passes its expression through ENGINE_STEP_VALUE; the engine expressions are
    # checked at their run_browser_firefox and run_browser_chrome calls below.
    offenders = [v for v in values if v != ENGINE_STEP_VALUE and not _excludes_browser(v)]
    assert offenders == [], offenders
    assert values.count(ENGINE_STEP_VALUE) == 1, values
    engines = re.findall(r"run_browser_engine \w+ '([^']*)'", text)
    assert sorted(engines) == sorted(ENGINE_EXPRESSIONS), engines


@pytest.mark.parametrize(
    ("value", "excludes"),
    [
        ("'not browser'", True),
        ("'not (browser)'", True),
        ("'browser'", True),
        ("'(browser)'", False),
        ("'not flaky'", False),
        ("'not (browser or flaky)'", True),
        ("'not  browser'", True),
        ("'browser or flaky'", False),
    ],
)
def test_excludes_browser_matches_the_browser_opt_in_forms(value: str, excludes: bool) -> None:
    assert _excludes_browser(value) is excludes


def test_check_detects_a_marker_without_browser_exclusion() -> None:
    # Decoy: a line like the old flaky-only selection must be flagged.
    decoy = "    step pytest .venv/bin/python -m pytest tests -m 'not flaky'\n"
    values = _m_args(decoy)
    assert values == ["'not flaky'"]
    assert not _excludes_browser(values[0])


def _sandbox(root: Path, browsers_present: bool = False) -> None:
    """Copy check-all.sh into ROOT with stub pg.sh, install-browsers.sh and qrun, and the dirs it checks.

    BROWSERS_PRESENT makes the install-browsers stub report browsers as installed (--status exits 0).
    """
    (root / "scripts" / "dev").mkdir(parents=True)
    (root / "scripts" / "dev" / "check-all.sh").write_text(
        SCRIPT.read_text(encoding="utf-8"), encoding="utf-8"
    )
    for rel in ("scripts/dev/paths_changed.py", "scripts/dev/extension-paths.txt"):
        (root / rel).write_text((REPO_ROOT / rel).read_text(encoding="utf-8"), encoding="utf-8")
    browsers = (
        STUB_BROWSERS.replace("*) exit 1", "*) exit 0") if browsers_present else STUB_BROWSERS
    )
    for rel, text in (
        ("scripts/dev/pg.sh", STUB_PG),
        ("scripts/dev/install-browsers.sh", browsers),
    ):
        (root / rel).write_text(text, encoding="utf-8")
        (root / rel).chmod(0o755)
    (root / "qrun.py").write_text(STUB_QRUN, encoding="utf-8")
    (root / ".venv" / "bin").mkdir(parents=True)
    # A venv on the 3.14 pin: setup_python keeps it, so no uv venv call runs in the sandbox.
    (root / ".venv" / "bin" / "python").write_text(
        '#!/usr/bin/env bash\necho "Python 3.14.0"\n', encoding="utf-8"
    )
    (root / ".venv" / "bin" / "python").chmod(0o755)
    # extension/dist: build_extension copies it into RUN_TMP after the (stubbed) build.
    for rel in (
        "extension/node_modules",
        "extension/dist",
        "editor/node_modules",
        "extension/tools-js/node_modules",
    ):
        (root / rel).mkdir(parents=True)


def _sandbox_git_repo(root: Path, changed_path: str | None) -> None:
    """Make the sandbox a git repo: one commit of the sandbox, then a second that adds changed_path.

    The first commit is HEAD~1 for the merge base. With changed_path None there is no second commit.
    """
    identity = ("-c", "user.name=merge-test", "-c", "user.email=merge-test@example.invalid")
    git = ["git", *identity, "-C", str(root)]
    subprocess.run([*git, "init", "-q"], capture_output=True, check=True)
    subprocess.run([*git, "add", "-A"], capture_output=True, check=True)
    subprocess.run([*git, "commit", "-q", "-m", "sandbox"], capture_output=True, check=True)
    if changed_path is None:
        return
    target = root / changed_path
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text("changed\n", encoding="utf-8")
    subprocess.run([*git, "add", "-A"], capture_output=True, check=True)
    subprocess.run([*git, "commit", "-q", "-m", "change"], capture_output=True, check=True)


def _run_merge_sandbox(
    root: Path,
    fail_arg: str | None,
    mode: str | None = "--merge",
    editor_exit: int = 0,
    merge_base: str | None = None,
) -> subprocess.CompletedProcess[str]:
    env = dict(
        os.environ, KATA_QRUN=str(root / "qrun.py"), TMPDIR=str(root), XDG_STATE_HOME=str(root)
    )
    env.pop("STUB_FAIL", None)
    env.pop("KATA_MERGE_BASE", None)
    env["STUB_MARK_ARG"] = "editor"
    env["STUB_MARK_EXIT"] = str(editor_exit)
    if fail_arg is not None:
        env["STUB_FAIL"] = fail_arg
    if merge_base is not None:
        env["KATA_MERGE_BASE"] = merge_base
    return subprocess.run(
        ["bash", str(root / "scripts" / "dev" / "check-all.sh"), *([mode] if mode else [])],
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
        env=env,
    )


def test_merge_red_job_fails_the_run_after_waiting() -> None:
    # "-n" is an argument of the pytest job only: that job goes red, the other concurrent jobs stay green.
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        _sandbox(root)
        # The editor job is red too: its log is printed only once the run has waited for it.
        result = _run_merge_sandbox(root, fail_arg="-n", editor_exit=1)
    assert result.returncode == 1, result.stdout + result.stderr
    assert "STUB_MARK_LINE" in result.stdout, "run ended before the slower editor job finished"
    assert "CHECK-ALL FAILED at pytest" in result.stdout
    assert "CHECK-ALL OK" not in result.stdout
    # The failing job's log shows its step once, and the run prints the FAILED line once.
    assert result.stdout.count("CHECK-ALL FAILED at pytest") == 1, result.stdout


def test_browser_deps_install_runs_before_the_jobs_and_its_failure_ends_the_run() -> None:
    # Browsers present: the install runs in the parent (one installer for .venv). "uv" is an argument of
    # the browser-deps step only, so that install goes red and the run stops before any job starts.
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        _sandbox(root, browsers_present=True)
        result = _run_merge_sandbox(root, fail_arg="uv")
    assert result.returncode == 1, result.stdout + result.stderr
    assert "CHECK-ALL FAILED at browser-deps" in result.stdout
    assert "CHECK-ALL OK" not in result.stdout


def test_merge_green_run_skips_browser_without_ending_the_run() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        _sandbox(root)
        result = _run_merge_sandbox(root, fail_arg=None)
    assert result.returncode == 0, result.stdout + result.stderr
    assert "check-all: browser tests skipped" in result.stdout
    assert "CHECK-ALL OK (merge)" in result.stdout


# In merge, the browser tier is always the smoke ("browser and smoke"): a diff that touches the
# extension does not add the full engine jobs. STUB_FAIL on "browser and chrome" would turn a full
# engine job red, so these tests pin that no such job runs, whatever the diff.
def test_merge_runs_only_the_smoke_when_the_diff_touches_the_extension() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        _sandbox(root)
        _sandbox_git_repo(root, "extension/src/panel.ts")
        result = _run_merge_sandbox(root, fail_arg="browser and chrome", merge_base="HEAD~1")
    assert result.returncode == 0, result.stdout + result.stderr
    assert "CHECK-ALL OK (merge)" in result.stdout


def test_merge_runs_only_the_smoke_when_the_diff_misses_the_extension() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        _sandbox(root)
        _sandbox_git_repo(root, "docs/notes.md")
        result = _run_merge_sandbox(root, fail_arg="browser and chrome", merge_base="HEAD~1")
    assert result.returncode == 0, result.stdout + result.stderr
    assert "CHECK-ALL OK (merge)" in result.stdout


def test_merge_ignores_the_base_and_runs_only_the_smoke() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        _sandbox(root)
        _sandbox_git_repo(root, None)
        result = _run_merge_sandbox(root, fail_arg="browser and chrome", merge_base="no-such-ref")
    assert result.returncode == 0, result.stdout + result.stderr
    assert "CHECK-ALL OK (merge)" in result.stdout
    assert "running the full browser tier" not in result.stderr


def test_final_runs_the_core_engine_jobs_and_fails_on_a_red_core_job() -> None:
    # STUB_FAIL on "browser and chrome and core" turns only the final chrome core job red.
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        _sandbox(root)
        result = _run_merge_sandbox(root, fail_arg="browser and chrome and core", mode="--final")
    assert result.returncode == 1, result.stdout + result.stderr
    assert "CHECK-ALL FAILED at browser_chrome" in result.stdout


def test_final_green_run_passes_the_core_engine_jobs() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        _sandbox(root)
        result = _run_merge_sandbox(root, fail_arg=None, mode="--final")
    assert result.returncode == 0, result.stdout + result.stderr
    assert "CHECK-ALL OK (final)" in result.stdout


def test_final_cannot_combine_with_another_mode() -> None:
    result = subprocess.run(
        ["bash", str(SCRIPT), "--final", "--merge"],
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )
    assert result.returncode == 2, result.stderr
    assert "mode flags cannot be combined" in result.stderr


def test_chrome_job_runs_without_the_firefox_gate() -> None:
    # Browsers absent, full run (no mode flag): the chrome step still runs (STUB_FAIL turns that step red), and only
    # the firefox job prints the skip line. --merge runs the smoke job instead, which needs firefox.
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        _sandbox(root)
        result = _run_merge_sandbox(root, fail_arg="browser and chrome", mode=None)
    assert result.returncode == 1, result.stdout + result.stderr
    assert "CHECK-ALL FAILED at browser_chrome" in result.stdout
    assert result.stdout.count("browser tests skipped") == 1, result.stdout
    assert "browser tests skipped: firefox or geckodriver missing" in result.stdout


def test_browser_pytest_step_runs_under_xdist_with_a_worker_cap() -> None:
    # The browser step runs its cases in parallel workers: -n auto, capped by BROWSER_MAX_WORKERS.
    script = (REPO_ROOT / "scripts" / "dev" / "check-all.sh").read_text(encoding="utf-8")
    lines = [line for line in script.splitlines() if "-m pytest tests/browser" in line]
    assert len(lines) == 1, lines
    assert " -n auto " in lines[0], lines[0]
    assert '--maxprocesses "$BROWSER_MAX_WORKERS"' in lines[0], lines[0]
    assert re.search(r"^BROWSER_MAX_WORKERS=2$", script, re.MULTILINE), "worker cap must be 2"


def test_browser_workers_are_capped() -> None:
    # BROWSER_MAX_WORKERS bounds the browser xdist workers: a number of at most 2, passed as --maxprocesses.
    script = (REPO_ROOT / "scripts" / "dev" / "check-all.sh").read_text(encoding="utf-8")
    match = re.search(r"^BROWSER_MAX_WORKERS=(\S+)$", script, re.MULTILINE)
    assert match is not None, "BROWSER_MAX_WORKERS must be set at the top level"
    cap = match.group(1)
    assert cap.isdigit() and int(cap) <= 2, cap
    lines = [line for line in script.splitlines() if "-m pytest tests/browser" in line]
    assert len(lines) == 1, lines
    assert '--maxprocesses "$BROWSER_MAX_WORKERS"' in lines[0], lines[0]


def test_build_runs_once_before_browser_jobs() -> None:
    # The build runs once in the parent, before the parallel jobs start; no job rebuilds extension/dist.
    script = (REPO_ROOT / "scripts" / "dev" / "check-all.sh").read_text(encoding="utf-8")
    body = script.split('\ncase "$MODE" in\n', 1)[1]
    for prefix, job_runner in (("merge)", "run_merge_jobs"), ("full)", "run_parallel")):
        line = next(x for x in body.splitlines() if x.lstrip().startswith(prefix))
        assert line.count("build_extension") == 1, line
        assert line.index("build_extension") < line.index(job_runner), line
    assert script.count("step extension-build") == 1, "only build_extension may build the extension"
    extension_job = script.split("run_extension_tests() {\n", 1)[1].split("\n}\n", 1)[0]
    assert "build_extension" not in extension_job, extension_job
    assert "extension-build" not in extension_job, extension_job


def test_browser_step_runs_after_extension_build_in_every_mode() -> None:
    # The browser cases load extension/dist: the build must finish before any browser step starts.
    script = (REPO_ROOT / "scripts" / "dev" / "check-all.sh").read_text(encoding="utf-8")
    body = script.split('\ncase "$MODE" in\n', 1)[1]
    merge_line = next(line for line in body.splitlines() if line.lstrip().startswith("merge)"))
    assert merge_line.index("build_extension") < merge_line.index("run_merge_jobs"), merge_line
    full_line = next(line for line in body.splitlines() if line.lstrip().startswith("full)"))
    assert full_line.index("build_extension") < full_line.index("run_parallel"), full_line
    browser_line = next(line for line in body.splitlines() if line.lstrip().startswith("browser)"))
    assert browser_line.index("build_extension") < browser_line.index("run_browser"), browser_line


def test_browser_job_runs_beside_the_extension_job_in_merge_and_full() -> None:
    # Sequential browser-after-extension is gone: the browser cases are their own concurrent job.
    script = (REPO_ROOT / "scripts" / "dev" / "check-all.sh").read_text(encoding="utf-8")
    assert "run_extension_then_browser" not in script
    body = script.split('\ncase "$MODE" in\n', 1)[1]
    full_line = next(x for x in body.splitlines() if x.lstrip().startswith("full)"))
    merge_jobs = script.split("run_merge_jobs() {\n", 1)[1].split("\n}\n", 1)[0]
    assert "extension=run_extension_tests" in merge_jobs, merge_jobs
    assert "extension=run_extension_tests" in full_line, full_line
    # --merge runs the browser smoke job alone, whatever the diff touches: no merge_touches_extension.
    assert "browser_smoke=run_browser_smoke" in merge_jobs, merge_jobs
    assert "run_browser_firefox" not in merge_jobs, merge_jobs
    assert "run_browser_chrome" not in merge_jobs, merge_jobs
    assert "merge_touches_extension" not in script, "merge must not check the diff"
    # --full runs every browser case in two engine jobs.
    assert "browser_firefox=run_browser_firefox" in full_line, full_line
    assert "browser_chrome=run_browser_chrome" in full_line, full_line


def test_browser_job_loads_a_copy_of_the_extension_taken_after_the_build() -> None:
    # The extension job rebuilds extension/dist; the browser job must load a copy made before that.
    script = (REPO_ROOT / "scripts" / "dev" / "check-all.sh").read_text(encoding="utf-8")
    build = script.split("build_extension() {\n", 1)[1].split("\n}\n", 1)[0]
    assert build.index("step extension-build") < build.index(
        'cp -R extension/dist "$BROWSER_EXTENSION_DIST"'
    ), build
    assert 'export KATA_BROWSER_EXTENSION_DIST="$BROWSER_EXTENSION_DIST"' in build, build
    conftest = (REPO_ROOT / "tests" / "browser" / "conftest.py").read_text(encoding="utf-8")
    assert 'os.environ.get("KATA_BROWSER_EXTENSION_DIST")' in conftest


def test_browser_mode_without_browsers_exits_zero_without_building() -> None:
    # The extension build is red here, but without browsers the browser arm builds nothing: rc 0.
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        _sandbox(root)
        result = _run_merge_sandbox(root, fail_arg="build", mode="--browser")
    assert result.returncode == 0, result.stdout + result.stderr
    assert "check-all: browser tests skipped" in result.stdout
    assert "extension-build" not in result.stdout
