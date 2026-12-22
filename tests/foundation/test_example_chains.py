"""The model chains shipped in the example and host configs: every task class maps to its tiers."""

from __future__ import annotations

from pathlib import Path

import pytest
from kata_core.config import EXAMPLE_PATH, load_config
from kata_core.model_routing import load_routing

REPO_ROOT = Path(__file__).resolve().parents[2]
HOST_PATH = REPO_ROOT / "deploy" / "kata.host.toml"

EXPECTED_CHAINS: dict[str, tuple[str, ...]] = {
    "tag": ("kata-l", "low"),
    "summary": ("kata-l", "low"),
    "batch": ("kata-l", "low"),
    "scan_classify": ("kata-l", "low"),
    "study_quick": ("kata-l", "low"),
    "scan_match": ("kata-l", "low"),
    "quiz_generate": ("kata-l", "low"),
    "generate_course": ("kata-l", "low"),
    "explain": ("kata-l", "low"),
    "scan_extract": ("kata-m", "mid"),
    "exam_analyse": ("kata-m", "mid"),
    "tutor": ("kata-m", "mid"),
    "vision": ("mid",),
}


@pytest.mark.parametrize("config_path", [EXAMPLE_PATH, HOST_PATH], ids=["example", "host"])
def test_shipped_config_chains_match_expected(config_path: Path) -> None:
    routing = load_routing(load_config(config_path, env={}))

    assert dict(routing.chains) == EXPECTED_CHAINS
