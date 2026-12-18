"""One timeout budget end to end: the relay answer budget, the relay timeout and lease, the job and
analysis leases and the extension job waits must nest in order. Reads the two config templates and
extension/src/config.ts. No network."""

from __future__ import annotations

import re
import tomllib
from pathlib import Path
from typing import Any

import pytest

REPO_ROOT = Path(__file__).parents[2]
CONFIG_TS = REPO_ROOT / "extension" / "src" / "config.ts"
TOML_FILES = (
    REPO_ROOT / "config" / "kata.example.toml",
    REPO_ROOT / "deploy" / "kata.host.toml",
)
CONFIG_DOC = REPO_ROOT / "docs" / "configuration.md"
MODEL_ROUTING_PY = REPO_ROOT / "core" / "kata_core" / "model_routing.py"
RELAY_TIMEOUT_PARAGRAPH = "`relay.timeout_seconds` defaults to 210"
MS_PER_S = 1000


def _ts_constants() -> dict[str, int]:
    """Return every `export const NAME = <integer>;` of CONFIG_TS, in milliseconds."""
    text = CONFIG_TS.read_text(encoding="utf-8")
    pairs = re.findall(r"^export const (\w+) = (\d+);", text, re.MULTILINE)
    return {name: int(value) for name, value in pairs}


def _toml(path: Path) -> dict[str, Any]:
    """Return the parsed TOML document at PATH."""
    return tomllib.loads(path.read_text(encoding="utf-8"))


@pytest.mark.parametrize("path", TOML_FILES, ids=lambda p: p.name)
def test_relay_timeout_fits_answer_budget_and_lease(path: Path) -> None:
    relay = _toml(path)["relay"]
    budget_ms = _ts_constants()["RELAY_ANSWER_BUDGET_MS"]
    relay_timeout_ms = relay["timeout_seconds"] * MS_PER_S
    relay_lease_ms = relay["lease_seconds"] * MS_PER_S
    assert budget_ms < relay_timeout_ms < relay_lease_ms


@pytest.mark.parametrize("path", TOML_FILES, ids=lambda p: p.name)
def test_local_and_cloud_calls_fit_answer_budget(path: Path) -> None:
    constants = _ts_constants()
    budget_ms = constants["RELAY_ANSWER_BUDGET_MS"]
    local_plus_cloud_ms = constants["LOCAL_MODEL_TIMEOUT_MS"] + constants["CLOUD_CALL_TIMEOUT_MS"]
    assert local_plus_cloud_ms <= budget_ms
    assert _toml(path)["relay"]["timeout_seconds"] * MS_PER_S > budget_ms


@pytest.mark.parametrize("path", TOML_FILES, ids=lambda p: p.name)
def test_every_chain_fits_answer_budget(path: Path) -> None:
    data = _toml(path)
    budget_ms = _ts_constants()["RELAY_ANSWER_BUDGET_MS"]
    deadlines_s = {name: tier["deadline_seconds"] for name, tier in data["model_tiers"].items()}
    for task_class, names in data["model_chains"].items():
        chain_ms = sum(deadlines_s[name] for name in names) * MS_PER_S
        assert chain_ms <= budget_ms, task_class


@pytest.mark.parametrize("path", TOML_FILES, ids=lambda p: p.name)
def test_leases_outlast_two_relay_calls(path: Path) -> None:
    data = _toml(path)
    twice_relay_timeout_s = 2 * data["relay"]["timeout_seconds"]
    assert data["jobs"]["lease_seconds"] > twice_relay_timeout_s
    assert data["exam_mode"]["analysis_lease_seconds"] > twice_relay_timeout_s


@pytest.mark.parametrize("path", TOML_FILES, ids=lambda p: p.name)
def test_scan_job_wait_outlasts_two_relay_calls(path: Path) -> None:
    relay_timeout_ms = _toml(path)["relay"]["timeout_seconds"] * MS_PER_S
    assert _ts_constants()["SCAN_JOB_MAX_WAIT_MS"] > 2 * relay_timeout_ms


def test_core_answer_budget_equals_addon_answer_budget() -> None:
    """The core chain check and the add-on deadline cap read one budget: same value in both."""
    text = MODEL_ROUTING_PY.read_text(encoding="utf-8")
    match = re.search(r"^ANSWER_BUDGET_SECONDS = (\d+)$", text, re.MULTILINE)
    assert match is not None
    core_budget_ms = int(match.group(1)) * MS_PER_S
    assert core_budget_ms == _ts_constants()["RELAY_ANSWER_BUDGET_MS"]


def test_configuration_doc_states_relay_timeout_relation() -> None:
    text = CONFIG_DOC.read_text(encoding="utf-8")
    paragraphs = [line for line in text.splitlines() if line.startswith(RELAY_TIMEOUT_PARAGRAPH)]
    assert len(paragraphs) == 1
    paragraph = paragraphs[0]
    assert "RELAY_ANSWER_BUDGET_MS" in paragraph
    assert "must stay above" not in paragraph
