"""Checks which check-all.sh modes report coverage, and that the jscpd report step runs."""

import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts" / "dev" / "check-all.sh"


def _lines_with(text, needle):
    return [line for line in text.splitlines() if needle in line]


def test_pytest_step_takes_the_mode_coverage_arguments():
    text = SCRIPT.read_text(encoding="utf-8")
    lines = _lines_with(text, "step pytest .venv/bin/python -m pytest tests -n auto --maxprocesses")
    assert len(lines) == 1
    assert '"${PY_COV_ARGS[@]}"' in lines[0]


def test_lint_caches_live_under_the_run_scratch_dir():
    text = SCRIPT.read_text(encoding="utf-8")
    assert len(_lines_with(text, 'export MYPY_CACHE_DIR="$RUN_TMP/mypy"')) == 1
    assert len(_lines_with(text, 'export RUFF_CACHE_DIR="$RUN_TMP/ruff"')) == 1


def test_task_and_merge_gates_run_without_coverage():
    text = SCRIPT.read_text(encoding="utf-8")
    assert "  unit|merge) PY_COV_ARGS=(); JS_TEST_SCRIPT=test ;;" in text
    assert (
        "  *) PY_COV_ARGS=(--cov=core --cov=worker --cov-report=term); JS_TEST_SCRIPT=test:cov ;;" in text
    )


def test_final_and_full_enforce_the_coverage_minimum_and_other_modes_do_not():
    text = SCRIPT.read_text(encoding="utf-8")
    fail_under = "--cov-fail-under=90"
    final_full = _lines_with(text, "  final|full) PY_COV_ARGS=(")
    other = _lines_with(text, "  *) PY_COV_ARGS=(")
    unit_merge = _lines_with(text, "  unit|merge) PY_COV_ARGS=(")
    assert len(final_full) == 1 and len(other) == 1 and len(unit_merge) == 1
    assert fail_under in final_full[0]
    assert fail_under not in other[0]
    assert fail_under not in unit_merge[0]


def test_extension_step_runs_the_mode_test_script():
    text = SCRIPT.read_text(encoding="utf-8")
    lines = _lines_with(text, 'npm --prefix extension run "$JS_TEST_SCRIPT"')
    assert len(lines) == 1
    assert "step extension-test" in lines[0]
    assert not _lines_with(text, "npm --prefix extension test")


def test_jscpd_report_runs_in_full_mode_and_never_fails_the_gate():
    text = SCRIPT.read_text(encoding="utf-8")
    lines = _lines_with(text, "jscpd --reporters console")
    assert len(lines) == 1
    # The jscpd command must not go through step(), which exits 1 on failure.
    assert "step " not in lines[0]
    assert "|| echo" in text
    assert (
        "full)  select_shots; start_postgres; run_lint; run_smoke; build_extension; prepare_browser; run_parallel pytest=run_full_tests extension=run_extension_tests browser_firefox=run_browser_firefox browser_chrome=run_browser_chrome editor=run_editor; run_reports ;;"
        in text
    )
    py_arm = _lines_with(text, "  py)")
    assert len(py_arm) == 1
    assert "run_reports" not in py_arm[0]


def test_editor_step_runs_build_and_the_mode_test_script():
    text = SCRIPT.read_text(encoding="utf-8")
    build = _lines_with(text, "npm --prefix editor run build")
    assert len(build) == 1
    assert "step editor-build" in build[0]
    tests = _lines_with(text, 'npm --prefix editor run "$JS_TEST_SCRIPT"')
    assert len(tests) == 1
    assert "step editor-test" in tests[0]


def test_editor_mode_is_a_flag_and_runs_in_full_merge_and_ext():
    text = SCRIPT.read_text(encoding="utf-8")
    assert "--ext|--editor|--setup|--browser|--relay)" in text
    assert "  editor) run_editor ;;" in text
    assert "  ext)   run_extension; run_editor ;;" in text
    assert (
        "merge) start_postgres; run_lint; build_extension; prepare_browser; run_merge_jobs ;;"
        in text
    )
    assert "run_parallel pytest=run_merge_tests extension=run_extension_tests" in text
    assert "run_merge_tests() { run_tests -m 'not e2e and not browser'; }" in text


def test_browser_job_is_separate_and_loads_a_private_extension_copy():
    # build.test.ts and sidepanelBoot.test.ts rebuild extension/dist; the browser job runs on a copy made
    # by build_extension, so it can run beside the extension job.
    text = SCRIPT.read_text(encoding="utf-8")
    assert "run_extension_then_browser" not in text
    assert "browser_firefox=run_browser_firefox browser_chrome=run_browser_chrome" in text
    assert 'cp -R extension/dist "$BROWSER_EXTENSION_DIST"' in text
    assert 'export KATA_BROWSER_EXTENSION_DIST="$BROWSER_EXTENSION_DIST"' in text


def test_editor_flag_cannot_combine_with_ext():
    result = subprocess.run(
        ["bash", str(SCRIPT), "--editor", "--ext"],
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 2
    assert "mode flags cannot be combined" in result.stderr
