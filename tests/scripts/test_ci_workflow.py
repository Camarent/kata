""".github/workflows/ci.yml: jobs call the gate script's --ci-* modes (parsed as YAML)."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

import pytest
import yaml
from workflow_pins import pin_failures

REPO_ROOT = Path(__file__).parents[2]
CI = REPO_ROOT / ".github" / "workflows" / "ci.yml"
GATE = REPO_ROOT / "scripts" / "dev" / "check-all.sh"
JOB_NAMES = [
    "checks",
    "js",
    "browser-chrome",
    "browser-firefox",
    "extension-package",
    "secrets",
    "privacy",
]
GATE_MODE_CASE = re.compile(r"^\s*((?:--ci-[a-z]+)(?:\|--ci-[a-z]+)*)\)", re.MULTILINE)
CI_FLAG = re.compile(r"--ci-[a-z]+")
JOB_HEADER = re.compile(r"^  [\w-]+:$", re.MULTILINE)


def _workflow() -> tuple[str, dict[Any, Any]]:
    text = CI.read_text(encoding="utf-8")
    doc = yaml.safe_load(text)
    assert isinstance(doc, dict)
    return text, doc


def _job_text(text: str, job_name: str) -> str:
    start = text.index(f"  {job_name}:\n")
    following = JOB_HEADER.search(text, start + 1)
    end = following.start() if following else len(text)
    return text[start:end]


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


@pytest.mark.parametrize("job_name", JOB_NAMES)
def test_no_job_continues_on_error(job_name: str):
    _, doc = _workflow()
    assert "continue-on-error" not in doc["jobs"][job_name]


def _run_steps(job_name: str) -> list[str]:
    _, doc = _workflow()
    return [str(step.get("run", "")) for step in doc["jobs"][job_name]["steps"]]


def test_checks_job_runs_the_python_gate_mode():
    assert _run_steps("checks")[-1] == "scripts/dev/check-all.sh --ci-python"


def test_checks_job_applies_fast_settings_to_postgres_before_the_gate():
    _, doc = _workflow()
    steps = doc["jobs"]["checks"]["steps"]
    runs = [str(step.get("run", "")) for step in steps]
    names = [str(step.get("name", "")) for step in steps]
    fast = [i for i, run in enumerate(runs) if "pg_fast.sql" in run]
    assert len(fast) == 1
    client = names.index("PostgreSQL 19 client tools")
    gate = runs.index("scripts/dev/check-all.sh --ci-python")
    assert client < fast[0] < gate
    assert runs[fast[0]].strip() == (
        "psql -h 127.0.0.1 -p 54329 -U kata_dev -d kata_dev -v ON_ERROR_STOP=1 "
        "-f scripts/dev/pg_fast.sql"
    )


def test_js_job_runs_the_js_gate_mode_without_python_or_postgres():
    text, doc = _workflow()
    job = doc["jobs"]["js"]
    assert "services" not in job
    assert _run_steps("js")[-1] == "scripts/dev/check-all.sh --ci-js"
    assert not any("setup-uv" in str(step.get("uses", "")) for step in job["steps"])
    assert "uv venv" not in _job_text(text, "js")


def test_js_job_sets_up_node_from_nvmrc_with_the_extension_package_pin():
    _, doc = _workflow()
    setup = [
        s
        for s in doc["jobs"]["js"]["steps"]
        if str(s.get("uses", "")).startswith("actions/setup-node@")
    ]
    assert len(setup) == 1
    assert setup[0]["with"] == {"node-version-file": ".nvmrc"}
    package_setup = [
        s
        for s in doc["jobs"]["extension-package"]["steps"]
        if str(s.get("uses", "")).startswith("actions/setup-node@")
    ]
    assert setup[0]["uses"] == package_setup[0]["uses"]


def test_browser_chrome_job_is_secretless_and_runs_the_chrome_mode():
    text, _ = _workflow()
    assert "secrets." not in _job_text(text, "browser-chrome")
    assert "scripts/dev/check-all.sh --ci-chrome" in _run_steps("browser-chrome")
    assert "npm --prefix extension run build" in _run_steps("browser-chrome")


def _chrome_steps() -> list[dict[str, Any]]:
    _, doc = _workflow()
    return doc["jobs"]["browser-chrome"]["steps"]


def _firefox_steps() -> list[dict[str, Any]]:
    _, doc = _workflow()
    return doc["jobs"]["browser-firefox"]["steps"]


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


def test_browser_chrome_uploads_screenshots_always_with_no_files_ignored():
    uploads = {step["with"]["name"]: step for step in _uploads(_chrome_steps())}
    shots = uploads["browser-shots"]
    assert shots["if"] == "always()"
    assert shots["with"]["path"] == "tests/browser-shots"
    assert shots["with"]["if-no-files-found"] == "ignore"
    assert shots["uses"] == uploads["browser-failures"]["uses"]


def test_browser_chrome_checkout_fetches_full_history_for_the_ui_selector():
    checkout = _chrome_steps()[0]
    assert str(checkout.get("uses", "")).startswith("actions/checkout@")
    assert checkout["with"]["fetch-depth"] == 0


def test_chrome_gate_step_gets_the_pull_request_base_ref_through_env_only():
    step = _named(_chrome_steps(), "Chrome browser tier")
    assert step["run"] == "scripts/dev/check-all.sh --ci-chrome"
    base = str(step["env"]["KATA_UI_BASE_REF"])
    assert "github.event_name == 'pull_request'" in base
    assert "format('origin/{0}', github.base_ref)" in base
    assert "github.base_ref" not in step["run"]


def test_browser_firefox_job_is_secretless_and_mirrors_chrome_checkout():
    text, _ = _workflow()
    assert "secrets." not in _job_text(text, "browser-firefox")
    checkout = _firefox_steps()[0]
    assert str(checkout.get("uses", "")).startswith("actions/checkout@")
    assert checkout["with"]["fetch-depth"] == 0


def test_browser_firefox_installs_pinned_browsers_before_the_firefox_mode():
    runs = _run_steps("browser-firefox")
    assert "scripts/dev/install-browsers.sh" in runs
    assert runs.index("scripts/dev/install-browsers.sh") < runs.index(
        "scripts/dev/check-all.sh --ci-firefox"
    )


def test_browser_firefox_gate_step_gets_the_pull_request_base_ref_through_env_only():
    step = _named(_firefox_steps(), "Firefox browser tier")
    assert step["run"] == "scripts/dev/check-all.sh --ci-firefox"
    assert "format('origin/{0}', github.base_ref)" in str(step["env"]["KATA_UI_BASE_REF"])


def test_browser_firefox_uploads_use_the_firefox_artifact_names():
    uploads = {step["with"]["name"]: step for step in _uploads(_firefox_steps())}
    assert set(uploads) == {"browser-failures-firefox", "browser-shots-firefox"}
    assert uploads["browser-failures-firefox"]["if"] == "failure()"
    assert uploads["browser-failures-firefox"]["with"]["path"] == "tests/browser-failures"
    assert uploads["browser-shots-firefox"]["if"] == "always()"
    assert uploads["browser-shots-firefox"]["with"]["path"] == "tests/browser-shots"


def test_every_uses_line_is_sha_pinned():
    text, _ = _workflow()
    assert pin_failures(text) == []


def test_extension_package_waits_for_checks_and_js():
    _, doc = _workflow()
    assert doc["jobs"]["extension-package"]["needs"] == ["checks", "js"]


def test_checks_job_timeout_is_unchanged():
    _, doc = _workflow()
    assert doc["jobs"]["checks"]["timeout-minutes"] == 20


def test_every_ci_flag_in_the_workflow_is_a_gate_mode_and_each_mode_is_used_by_one_job():
    _, doc = _workflow()
    case = GATE_MODE_CASE.search(GATE.read_text(encoding="utf-8"))
    assert case, "check-all.sh has no --ci-* case line"
    script_modes = set(case.group(1).split("|"))
    users: dict[str, list[str]] = {}
    for job_name, job in doc["jobs"].items():
        for step in job["steps"]:
            for flag in CI_FLAG.findall(str(step.get("run", ""))):
                users.setdefault(flag, []).append(job_name)
    assert set(users) == script_modes
    assert {flag: len(jobs) for flag, jobs in users.items()} == {flag: 1 for flag in script_modes}
