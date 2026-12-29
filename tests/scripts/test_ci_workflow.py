""".github/workflows/ci.yml: Dependabot pull requests stay covered by `checks` (parsed as YAML)."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

import pytest
import yaml
from workflow_pins import pin_failures

REPO_ROOT = Path(__file__).parents[2]
CI = REPO_ROOT / ".github" / "workflows" / "ci.yml"
JOB_NAMES = ["checks", "browser-chrome", "extension-package", "secrets", "privacy"]


def _workflow() -> tuple[str, dict[Any, Any]]:
    text = CI.read_text(encoding="utf-8")
    doc = yaml.safe_load(text)
    assert isinstance(doc, dict)
    return text, doc


def test_pull_request_trigger_present_so_dependabot_prs_run():
    text, doc = _workflow()
    assert re.search(r"^  pull_request:", text, re.MULTILINE)
    on = doc.get("on", doc.get(True))  # PyYAML reads the unquoted `on:` key as boolean True
    assert isinstance(on, dict)
    assert "pull_request" in on


@pytest.mark.parametrize("job_name", JOB_NAMES)
def test_job_does_not_gate_on_github_actor(job_name: str):
    # A Dependabot PR must never be exempted from a job by an actor condition.
    _, doc = _workflow()
    condition = str(doc["jobs"][job_name].get("if", ""))
    assert "github.actor" not in condition


def test_checks_job_runs_the_full_pytest_suite():
    _, doc = _workflow()
    runs = [str(step.get("run", "")) for step in doc["jobs"]["checks"]["steps"]]
    assert any("pytest tests" in run for run in runs)


def test_checks_job_applies_fast_settings_to_postgres_before_pytest():
    _, doc = _workflow()
    steps = doc["jobs"]["checks"]["steps"]
    runs = [str(step.get("run", "")) for step in steps]
    names = [str(step.get("name", "")) for step in steps]
    fast = [i for i, run in enumerate(runs) if "pg_fast.sql" in run]
    assert len(fast) == 1
    client = names.index("PostgreSQL 19 client tools")
    pytest_step = next(i for i, run in enumerate(runs) if "pytest tests" in run)
    assert client < fast[0] < pytest_step
    assert runs[fast[0]].strip() == (
        "psql -h 127.0.0.1 -p 54329 -U kata_dev -d kata_dev -v ON_ERROR_STOP=1 "
        "-f scripts/dev/pg_fast.sql"
    )


def test_browser_chrome_job_is_secretless_and_runs_the_chrome_tier():
    text, doc = _workflow()
    job = doc["jobs"]["browser-chrome"]
    assert (
        "secrets." not in text[text.index("  browser-chrome:") : text.index("  extension-package:")]
    )
    runs = [str(step.get("run", "")) for step in job["steps"]]
    assert any("-m 'browser and chrome'" in run for run in runs)
    assert any("npm --prefix extension run build" in run for run in runs)


def _chrome_steps() -> list[dict[str, Any]]:
    _, doc = _workflow()
    return doc["jobs"]["browser-chrome"]["steps"]


def _named(steps: list[dict[str, Any]], name: str) -> dict[str, Any]:
    matches = [step for step in steps if step.get("name") == name]
    assert len(matches) == 1, name
    return matches[0]


def _uploads(steps: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [
        step for step in steps if str(step.get("uses", "")).startswith("actions/upload-artifact@")
    ]


def test_browser_chrome_uploads_failure_artifacts_only_on_failure():
    uploads = {step["with"]["name"]: step for step in _uploads(_chrome_steps())}
    assert set(uploads) == {"browser-failures", "browser-shots"}
    upload = uploads["browser-failures"]
    assert str(upload.get("if", "")).strip() == "failure()"
    assert upload["with"]["path"] == "tests/browser-failures"
    assert upload["with"]["if-no-files-found"] == "ignore"


def test_browser_chrome_checkout_fetches_full_history_for_the_ui_selector():
    checkout = _chrome_steps()[0]
    assert str(checkout.get("uses", "")).startswith("actions/checkout@")
    assert checkout["with"]["fetch-depth"] == 0


def test_ui_selector_gets_the_pull_request_base_ref_through_env_only():
    step = _named(_chrome_steps(), "Select the screenshot tests (exit 10 means no UI file changed)")
    assert step["id"] == "select"
    assert "scripts/dev/ui_changed.py" in step["run"]
    base = str(step["env"]["KATA_UI_BASE_REF"])
    assert "github.event_name == 'pull_request'" in base
    assert "format('origin/{0}', github.base_ref)" in base
    assert "github.base_ref" not in step["run"]


def test_only_exit_10_skips_the_screenshot_tests():
    step = _named(_chrome_steps(), "Select the screenshot tests (exit 10 means no UI file changed)")
    run = step["run"]
    assert "-ne 0" not in run
    assert 'exit "$status"' not in run
    assert "skip_shots=true" in run
    assert run.index("skip_shots=true") > run.index("-eq 10")
    assert run.index("else") > run.index("skip_shots=true")
    assert run.index("skip_shots=false") > run.index("else")
    skip_step = _named(_chrome_steps(), "Browser tests without screenshots")
    assert skip_step["if"] == "steps.select.outputs.skip_shots == 'true'"
    assert "-m 'browser and chrome and not shots'" in skip_step["run"]


def test_screenshot_run_sets_shots_dir_and_uploads_the_pictures():
    steps = _chrome_steps()
    shots_step = _named(steps, "Browser tests with screenshots")
    assert shots_step["if"] == "steps.select.outputs.skip_shots == 'false'"
    assert shots_step["env"]["KATA_BROWSER_SHOTS_DIR"] == "tests/browser-shots"
    assert "-m 'browser and chrome'" in shots_step["run"]
    select = _named(steps, "Select the screenshot tests (exit 10 means no UI file changed)")
    assert "--review-dir tests/browser-shots" in select["run"]
    upload = {step["with"]["name"]: step for step in _uploads(steps)}["browser-shots"]
    assert upload["if"] == "always() && steps.select.outputs.skip_shots == 'false'"
    assert upload["with"]["path"] == "tests/browser-shots"
    assert upload["uses"] == _uploads(steps)[0]["uses"]


def test_browser_chrome_job_stays_secretless_with_the_selector():
    text, _ = _workflow()
    job_text = text[text.index("  browser-chrome:") : text.index("  extension-package:")]
    assert "secrets." not in job_text


def test_every_uses_line_is_sha_pinned():
    text, _ = _workflow()
    assert pin_failures(text) == []


def _checks_run(fragment: str) -> str:
    _, doc = _workflow()
    runs = [str(step.get("run", "")) for step in doc["jobs"]["checks"]["steps"]]
    matches = [run for run in runs if fragment in run]
    assert len(matches) == 1, fragment
    return matches[0]


def test_checks_pytest_enforces_the_line_minimum_for_core_and_worker():
    run = _checks_run("pytest tests")
    assert "-m 'not flaky and not browser'" in run
    assert "--cov=core" in run
    assert "--cov=worker" in run
    assert "--cov-report=term" in run
    assert "--cov-fail-under=90" in run


def test_checks_job_timeout_is_unchanged():
    _, doc = _workflow()
    assert doc["jobs"]["checks"]["timeout-minutes"] == 20


@pytest.mark.parametrize("package", ["extension", "editor"])
def test_vitest_step_passes_the_coverage_switch_of_test_cov(package: str):
    # test:cov in each package runs `vitest run --coverage`; CI must apply the same thresholds.
    assert _checks_run(f"npm --prefix {package} test -- --coverage") == (
        f"npm --prefix {package} test -- --coverage"
    )


def test_screenshot_selector_runs_with_ci_flag():
    select = _named(_chrome_steps(), "Select the screenshot tests (exit 10 means no UI file changed)")
    assert "scripts/dev/ui_changed.py --ci --review-dir tests/browser-shots" in select["run"]
