"""The [exam_mode] values in the example config and the host config."""

from __future__ import annotations

import tomllib
from pathlib import Path

import pytest
from kata_core.config import EXAMPLE_PATH, ConfigError, load_config

HOST_PATH = EXAMPLE_PATH.parent.parent / "deploy" / "kata.host.toml"


def _host_without(tmp_path: Path, keys: tuple[str, ...]) -> Path:
    """A copy of the example config with the [exam_mode] lines for `keys` removed."""
    lines = EXAMPLE_PATH.read_text(encoding="utf-8").splitlines(keepends=True)
    kept = [line for line in lines if not any(line.startswith(f"{key} =") for key in keys)]
    path = tmp_path / "kata.toml"
    path.write_text("".join(kept), encoding="utf-8")
    return path


def test_example_config_parses_exam_mode_section() -> None:
    cfg = load_config(EXAMPLE_PATH, env={})
    assert cfg.get("exam_mode", "idle_timeout_seconds") == 10800
    assert cfg.get("exam_mode", "analysis_lease_seconds") == 900
    assert cfg.get("exam_mode", "lane_max_items") == 200
    assert cfg.get("exam_mode", "max_question_chars") == 4000
    assert cfg.get("exam_mode", "max_name_chars") == 80


def test_host_config_carries_exam_mode_section() -> None:
    data = tomllib.loads(HOST_PATH.read_text(encoding="utf-8"))
    exam_mode = data["exam_mode"]
    assert exam_mode["idle_timeout_seconds"] == 10800
    assert exam_mode["analysis_lease_seconds"] == 900
    assert exam_mode["lane_max_items"] == 200
    assert exam_mode["max_question_chars"] == 4000
    assert exam_mode["max_name_chars"] == 80


def test_host_file_without_rules_keys_takes_example_values(tmp_path: Path) -> None:
    # A host file written before the rules keys existed still loads; the example values fill in.
    path = _host_without(tmp_path, ("rules_path", "max_rules", "max_selector_chars"))
    cfg = load_config(path, env={})
    assert cfg.get("exam_mode", "rules_path") == ""
    assert cfg.get("exam_mode", "max_rules") == 50
    assert cfg.get("exam_mode", "max_selector_chars") == 300


def test_host_file_missing_no_default_key_still_raises(tmp_path: Path) -> None:
    # exam_mode has no NO_DEFAULT key, so the required key checked here is oidc.issuer.
    path = _host_without(tmp_path, ("issuer",))
    with pytest.raises(ConfigError, match="oidc.issuer"):
        load_config(path, env={})
