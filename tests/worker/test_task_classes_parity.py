"""Parity: the core test copy of TASK_CLASSES mirrors the worker's canonical TASK_CLASSES."""

from __future__ import annotations

from pathlib import Path

import pytest
from kata_core.config import EXAMPLE_PATH, ConfigError, load_config
from kata_worker.providers.base import TASK_CLASSES as WORKER_TASK_CLASSES
from support.job_task_classes import TASK_CLASSES as CORE_TASK_CLASSES

RETENTION_LINE = "target_retention = 0.80"


def test_core_task_classes_equal_worker_task_classes() -> None:
    assert set(CORE_TASK_CLASSES) == set(WORKER_TASK_CLASSES)


def test_study_config_reads_target_retention_from_example() -> None:
    config = load_config(EXAMPLE_PATH, env={})
    assert config.get("study", "target_retention") == 0.80


def test_study_config_rejects_target_retention_above_range(tmp_path: Path) -> None:
    host = tmp_path / "kata.toml"
    host.write_text(
        EXAMPLE_PATH.read_text(encoding="utf-8").replace(RETENTION_LINE, "target_retention = 0.90"),
        encoding="utf-8",
    )
    with pytest.raises(ConfigError, match="0.9"):
        load_config(host, env={})


def test_study_config_rejects_target_retention_below_range(tmp_path: Path) -> None:
    host = tmp_path / "kata.toml"
    host.write_text(
        EXAMPLE_PATH.read_text(encoding="utf-8").replace(RETENTION_LINE, "target_retention = 0.60"),
        encoding="utf-8",
    )
    with pytest.raises(ConfigError, match="0.6"):
        load_config(host, env={})


@pytest.mark.parametrize("bad", ["0", "-3", "2.5", '"7"', "true"])
def test_study_config_rejects_a_bad_misconception_retest_days(tmp_path: Path, bad: str) -> None:
    host = tmp_path / "kata.toml"
    host.write_text(
        EXAMPLE_PATH.read_text(encoding="utf-8").replace(
            "misconception_retest_days = 7", f"misconception_retest_days = {bad}"
        ),
        encoding="utf-8",
    )
    with pytest.raises(ConfigError, match="misconception_retest_days"):
        load_config(host, env={})
