"""The [relay] keys in the example config and the host config."""

from __future__ import annotations

from pathlib import Path

from kata_core.config import EXAMPLE_PATH, load_config

HOST_PATH = Path(__file__).resolve().parents[2] / "deploy" / "kata.host.toml"

NEW_KEYS = {
    "relay": {"timeout_seconds", "presence_window_seconds"},
}


def test_host_config_matches_example_for_new_keys() -> None:
    example = load_config(EXAMPLE_PATH, env={})
    host = load_config(HOST_PATH, env={})
    for section, keys in NEW_KEYS.items():
        for key in keys:
            assert host.get(section, key) == example.get(section, key), f"{section}.{key}"


def test_example_and_host_declare_new_keys() -> None:
    for path in (EXAMPLE_PATH, HOST_PATH):
        cfg = load_config(path, env={})
        for section, keys in NEW_KEYS.items():
            for key in keys:
                assert cfg.get(section, key) is not None, f"{path.name} {section}.{key}"
