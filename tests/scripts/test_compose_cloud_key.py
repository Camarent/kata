"""The server holds no model key: the worker mounts and exports no cloud key."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import yaml

COMPOSE = Path(__file__).parents[2] / "deploy" / "compose.yaml"
CLOUD_KEY_SECRET = "anthropic_api_key"
CLOUD_KEY_ENV = "KATA_ANTHROPIC_API_KEY"


def _compose() -> dict[str, Any]:
    doc = yaml.safe_load(COMPOSE.read_text(encoding="utf-8"))
    assert isinstance(doc, dict)
    return doc


def test_no_service_mounts_the_cloud_key_secret() -> None:
    model = _compose()
    assert CLOUD_KEY_SECRET not in model["secrets"]
    for name, service in model["services"].items():
        assert CLOUD_KEY_SECRET not in service.get("secrets", []), name


def test_worker_command_exports_no_cloud_key() -> None:
    command = " ".join(str(part) for part in _compose()["services"]["worker"]["command"])
    assert CLOUD_KEY_ENV not in command
    assert CLOUD_KEY_SECRET not in command
