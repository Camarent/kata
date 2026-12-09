"""The server holds no model key: the worker mounts and exports no cloud key."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import yaml

COMPOSE = Path(__file__).parents[2] / "deploy" / "compose.yaml"
CLOUD_KEY_SECRET = "anthropic_api_key"
CLOUD_KEY_ENV = "KATA_ANTHROPIC_API_KEY"
# Env names that would hand the worker a model key or a model endpoint.
MODEL_KEY_WORDS = ("ANTHROPIC", "OPENAI", "OLLAMA", "MODEL_URL", "API_KEY")
# Compose services that run a model; the worker must not wait on or reach one.
MODEL_SERVICE_NAMES = frozenset({"ollama", "model", "models"})


def _compose() -> dict[str, Any]:
    doc = yaml.safe_load(COMPOSE.read_text(encoding="utf-8"))
    assert isinstance(doc, dict)
    return doc


def test_cloud_key_secret_is_mounted_by_no_service() -> None:
    model = _compose()
    assert CLOUD_KEY_SECRET not in model["secrets"]
    for name, service in model["services"].items():
        assert CLOUD_KEY_SECRET not in service.get("secrets", []), name


def test_worker_command_has_no_cloud_key_export() -> None:
    command = " ".join(str(part) for part in _compose()["services"]["worker"]["command"])
    assert CLOUD_KEY_ENV not in command
    assert CLOUD_KEY_SECRET not in command


def test_worker_environment_has_no_model_key_or_model_service() -> None:
    worker = _compose()["services"]["worker"]
    environment = worker.get("environment", {})
    keys = (
        list(environment)
        if isinstance(environment, dict)
        else [str(item).split("=", 1)[0] for item in environment]
    )
    for key in keys:
        assert not any(word in key.upper() for word in MODEL_KEY_WORDS), key
    dependencies = set(worker.get("depends_on", {}))
    assert not dependencies & MODEL_SERVICE_NAMES, dependencies
