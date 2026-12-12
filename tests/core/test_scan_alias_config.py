"""[scan] alias_merge_threshold: the example default, the env override and the float type."""

from __future__ import annotations

from kata_core.config import EXAMPLE_PATH, load_config

ENV_NAME = "KATA_SCAN_ALIAS_MERGE_THRESHOLD"


def test_example_threshold_loads_as_float_default() -> None:
    cfg = load_config(EXAMPLE_PATH, env={})
    value = cfg.get("scan", "alias_merge_threshold")
    assert value == 0.95
    assert isinstance(value, float)


def test_env_override_replaces_threshold() -> None:
    cfg = load_config(EXAMPLE_PATH, env={ENV_NAME: "0.5"})
    value = cfg.get("scan", "alias_merge_threshold")
    assert value == 0.5
    assert isinstance(value, float)
