"""Host files may leave out a defaulted key; NO_DEFAULT_KEYS stay required."""

from __future__ import annotations

import logging
import re
import tomllib
from pathlib import Path

import pytest
from kata_core.config import EXAMPLE_PATH, NO_DEFAULT_KEYS, ConfigError, load_config

# Key names that must be given by the host file, or be listed in EXEMPT_KEYS with a reason.
NO_DEFAULT_NAME = re.compile(
    r"secret|password|host|url|endpoint|issuer|audience|origin|_(dir|path|file|env)$"
)

# Keys the rule matches that keep a safe example default, with the reason each one does.
EXEMPT_KEYS = {
    ("learn_api", "topic_stats_path"): "API route template, the same on every host",
    ("learn_api", "source_path"): "API route template, the same on every host",
    ("learn_api", "build_path"): "API route template, the same on every host",
    ("learn_api", "course_path"): "API route template, the same on every host",
    ("exam_mode", "rules_path"): "empty means no rules file, so a host file without it still loads",
}


def _host_without(tmp_path: Path, section: str, key: str) -> Path:
    """A copy of the example config with the line of `key` removed from [section]."""
    kept = []
    current = ""
    for line in EXAMPLE_PATH.read_text(encoding="utf-8").splitlines(keepends=True):
        if line.startswith("["):
            current = line.strip()[1:-1]
        if not (current == section and line.startswith(f"{key} =")):
            kept.append(line)
    path = tmp_path / "kata.toml"
    path.write_text("".join(kept), encoding="utf-8")
    return path


def _example_keys() -> list[tuple[str, str]]:
    data = tomllib.loads(EXAMPLE_PATH.read_text(encoding="utf-8"))
    return [(section, key) for section, table in data.items() for key in table]


def test_host_file_without_defaulted_key_takes_example_value(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    # Arrange: a host file that leaves out a key with a safe default.
    path = _host_without(tmp_path, "worker", "poll_interval_seconds")
    # Act
    with caplog.at_level(logging.WARNING, logger="kata_core.config"):
        cfg = load_config(path, env={})
    # Assert: the example value is used, and the warning names the key.
    assert cfg.get("worker", "poll_interval_seconds") == 5
    assert "worker.poll_interval_seconds" in caplog.text


@pytest.mark.parametrize(
    ("section", "key"),
    [
        pytest.param("database", "password_env", id="secret-env-name"),
        pytest.param("core", "host", id="host"),
        pytest.param("learn_api", "base_url", id="url"),
    ],
)
def test_host_file_without_no_default_key_raises_naming_key(
    tmp_path: Path, section: str, key: str
) -> None:
    path = _host_without(tmp_path, section, key)
    assert (section, key) in NO_DEFAULT_KEYS
    with pytest.raises(ConfigError, match=f"{section}.{key}"):
        load_config(path, env={})


def test_env_override_wins_over_defaulted_value(tmp_path: Path) -> None:
    path = _host_without(tmp_path, "worker", "poll_interval_seconds")
    cfg = load_config(path, env={"KATA_WORKER_POLL_INTERVAL_SECONDS": "9"})
    assert cfg.get("worker", "poll_interval_seconds") == 9


def test_host_file_with_vm_only_key_loads(tmp_path: Path) -> None:
    # A key the example does not define is not an error: the host file may carry its own.
    text = EXAMPLE_PATH.read_text(encoding="utf-8").replace(
        "[core]\n", '[core]\nvm_only_key = "x"\n', 1
    )
    path = tmp_path / "kata.toml"
    path.write_text(text, encoding="utf-8")
    cfg = load_config(path, env={})
    assert cfg.get("core", "host") == "127.0.0.1"


def test_every_no_default_name_is_listed_or_exempt() -> None:
    # Guard: a new secret, host, URL or path key in the example must be classed here.
    for section, key in _example_keys():
        if NO_DEFAULT_NAME.search(key):
            assert (section, key) in NO_DEFAULT_KEYS or (section, key) in EXEMPT_KEYS, (
                f"{section}.{key} matches the no-default rule: add it to NO_DEFAULT_KEYS "
                "or to EXEMPT_KEYS with a reason"
            )


def test_every_no_default_key_exists_in_example() -> None:
    example = set(_example_keys())
    assert NO_DEFAULT_KEYS <= example


def test_rule_flags_decoy_and_spares_extract_concurrency() -> None:
    # Decoy: an invented key with "url" in its name is judged by the same rule.
    assert NO_DEFAULT_NAME.search("urlish_limit")
    assert not NO_DEFAULT_NAME.search("extract_concurrency")


CHEAP_SCAN_DEFAULTS = {
    ("worker", "cloud_extract_concurrency"): 3,
    ("scan", "match_embedder"): "fake",
    ("scan", "match_embedder_model"): "intfloat/multilingual-e5-small",
    ("scan", "match_embedder_revision"): "614241f622f53c4eeff9890bdc4f31cfecc418b3",
    ("scan", "match_embedder_prefix"): "query: ",
    ("scan", "match_backfill_limit"): 32,
}
CONFIG_FILES = [
    EXAMPLE_PATH,
    EXAMPLE_PATH.parent / "kata.test.toml",
    EXAMPLE_PATH.parents[1] / "deploy" / "kata.host.toml",
]


@pytest.mark.parametrize("config_file", CONFIG_FILES, ids=lambda path: path.name)
def test_cheap_scan_keys_have_their_defaults(config_file: Path) -> None:
    # Arrange: the config file as text, parsed without env overrides.
    data = tomllib.loads(config_file.read_text(encoding="utf-8"))
    # Act and assert: every new key is present with its default value in each file.
    for (section, key), expected in CHEAP_SCAN_DEFAULTS.items():
        assert data[section][key] == expected, f"{config_file.name} [{section}] {key}"
