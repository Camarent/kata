"""build_router: each task class targets the engine of the first tier in its model chain."""

from __future__ import annotations

import logging
from pathlib import Path
from typing import cast

import pytest
from kata_core.config import EXAMPLE_PATH, Config, load_config
from kata_worker.core_client import CoreClient
from kata_worker.providers.base import TASK_CLASSES
from kata_worker.providers.router import Router, build_router

EXPLAIN = "explain"
TAG = "tag"
CONFIG_LOGGER = "kata_core.config"


class _RelayAbsent:
    """Stands in for the relay: build_router only passes it to the client providers, never calls it."""


def _config_with_local_enabled(local_enabled: bool) -> Config:
    cfg = load_config(EXAMPLE_PATH, env={})
    models = {**cfg.sections["models"], "local_enabled": local_enabled}
    return Config(sections={**cfg.sections, "models": models})


def _build(cfg: Config) -> Router:
    return build_router(cfg, cast(CoreClient, _RelayAbsent()))


@pytest.mark.parametrize("task_class", TASK_CLASSES)
def test_local_disabled_targets_cloud_for_every_class(task_class: str) -> None:
    router = _build(_config_with_local_enabled(False))

    assert router.target_of(task_class) == "cloud"


def test_local_enabled_targets_first_chain_engine() -> None:
    router = _build(_config_with_local_enabled(True))

    assert router.target_of(EXPLAIN) == "local"
    assert router.target_of(TAG) == "local"


def test_old_targets_section_is_ignored_with_warning(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    path = tmp_path / "kata.toml"
    path.write_text(
        EXAMPLE_PATH.read_text(encoding="utf-8") + '\n[targets]\ntag = "local"\n',
        encoding="utf-8",
    )
    with caplog.at_level(logging.WARNING, logger=CONFIG_LOGGER):
        cfg = load_config(path, env={})
    router = _build(cfg)

    assert "targets" not in cfg.sections
    assert len([r for r in caplog.records if r.name == CONFIG_LOGGER]) == 1
    assert router.target_of(TAG) == "cloud"
