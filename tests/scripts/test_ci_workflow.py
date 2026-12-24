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


def test_browser_chrome_uploads_failure_artifacts_only_on_failure():
    _, doc = _workflow()
    steps = doc["jobs"]["browser-chrome"]["steps"]
    uploads = [
        step for step in steps if str(step.get("uses", "")).startswith("actions/upload-artifact@")
    ]
    assert len(uploads) == 1
    upload = uploads[0]
    assert str(upload.get("if", "")).strip() == "failure()"
    assert upload["with"]["path"] == "tests/browser-failures"
    assert upload["with"]["if-no-files-found"] == "ignore"


def test_every_uses_line_is_sha_pinned():
    text, _ = _workflow()
    assert pin_failures(text) == []
