"""The worker takes an optional cloud key from `secrets/anthropic_api_key`, an empty file means none."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import yaml

COMPOSE = Path(__file__).parents[2] / "deploy" / "compose.yaml"


def _compose() -> dict[str, Any]:
    doc = yaml.safe_load(COMPOSE.read_text(encoding="utf-8"))
    assert isinstance(doc, dict)
    return doc


def test_worker_mounts_the_optional_cloud_key_secret() -> None:
    model = _compose()
    assert "anthropic_api_key" in model["services"]["worker"]["secrets"]
    assert model["secrets"]["anthropic_api_key"] == {"file": "./secrets/anthropic_api_key"}


def test_worker_exports_the_key_only_when_the_file_is_not_empty() -> None:
    command = " ".join(str(part) for part in _compose()["services"]["worker"]["command"])
    assert "[ -s /run/secrets/anthropic_api_key ]" in command
    assert "KATA_ANTHROPIC_API_KEY" in command
    assert command.index("[ -s /run/secrets/anthropic_api_key ]") < command.index("exec python")


def test_core_does_not_get_the_cloud_key() -> None:
    assert "anthropic_api_key" not in _compose()["services"]["core"].get("secrets", [])
