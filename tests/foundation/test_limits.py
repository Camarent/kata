"""check_limits refuses a config whose size and time limits contradict each other."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from kata_core.config import EXAMPLE_PATH, Config, ConfigError, load_config
from kata_core.limits import REQUEST_OVERHEAD_BYTES, check_limits

REPO_ROOT = Path(__file__).resolve().parents[2]
HOST_FILE = REPO_ROOT / "deploy" / "kata.host.toml"
OLD_HOST_FILE = REPO_ROOT / "tests" / "foundation" / "fixtures" / "old_host.toml"

# Values that pass the check: each relay size fits one request with its overhead.
VALID: dict[str, dict[str, Any]] = {
    "relay": {
        "max_request_bytes": 8192,
        "max_chunk_bytes": 6144,
        "lease_seconds": 240,
        "timeout_seconds": 210,
    },
    "reader": {"enabled": False, "max_image_bytes": 2097152},
    "exam_mode": {"max_question_chars": 4000},
    "study": {"transcript_max_chars": 6000, "selection_max_chars": 2000},
}


def _cfg(changes: dict[tuple[str, str], Any] | None = None) -> Config:
    sections = {section: dict(values) for section, values in VALID.items()}
    for (section, key), value in (changes or {}).items():
        sections[section][key] = value
    return Config(sections=sections)


def test_accepts_valid_limits() -> None:
    assert check_limits(_cfg()) is None


def test_rejects_chunk_plus_overhead_over_request() -> None:
    cfg = _cfg({("relay", "max_chunk_bytes"): 6145})

    with pytest.raises(ConfigError, match="relay.max_chunk_bytes"):
        check_limits(cfg)


def test_accepts_chunk_plus_overhead_equal_to_request() -> None:
    cfg = _cfg({("relay", "max_chunk_bytes"): 8192 - REQUEST_OVERHEAD_BYTES})

    assert check_limits(cfg) is None


@pytest.mark.parametrize(
    ("section", "key"),
    [
        pytest.param("exam_mode", "max_question_chars", id="exam-question"),
        pytest.param("study", "transcript_max_chars", id="study-transcript"),
        pytest.param("study", "selection_max_chars", id="study-selection"),
    ],
)
def test_rejects_text_limit_plus_overhead_over_request(section: str, key: str) -> None:
    cfg = _cfg({(section, key): 8192 - REQUEST_OVERHEAD_BYTES + 1})

    with pytest.raises(ConfigError, match=f"{section}.{key}"):
        check_limits(cfg)


@pytest.mark.parametrize(
    ("section", "key"),
    [
        pytest.param("exam_mode", "max_question_chars", id="exam-question"),
        pytest.param("study", "transcript_max_chars", id="study-transcript"),
        pytest.param("study", "selection_max_chars", id="study-selection"),
    ],
)
def test_accepts_text_limit_plus_overhead_equal_to_request(section: str, key: str) -> None:
    cfg = _cfg({(section, key): 8192 - REQUEST_OVERHEAD_BYTES})

    assert check_limits(cfg) is None


def test_rejects_enabled_reader_image_over_request_in_base64() -> None:
    # 6145 bytes is 8196 base64 characters, one group over the 8192-byte request.
    cfg = _cfg(
        {("reader", "enabled"): True, ("reader", "max_image_bytes"): 6145}
    )

    with pytest.raises(ConfigError, match="reader.max_image_bytes"):
        check_limits(cfg)


def test_accepts_enabled_reader_image_whose_base64_fits_request() -> None:
    # 6144 bytes is exactly 8192 base64 characters.
    cfg = _cfg({("reader", "enabled"): True, ("reader", "max_image_bytes"): 6144})

    assert check_limits(cfg) is None


def test_accepts_disabled_reader_with_same_image_size() -> None:
    cfg = _cfg({("reader", "enabled"): False, ("reader", "max_image_bytes"): 6145})

    assert check_limits(cfg) is None


def test_rejects_relay_timeout_equal_to_lease() -> None:
    cfg = _cfg({("relay", "timeout_seconds"): 240})

    with pytest.raises(ConfigError, match="relay.timeout_seconds"):
        check_limits(cfg)


def test_accepts_relay_timeout_just_below_lease() -> None:
    cfg = _cfg({("relay", "timeout_seconds"): 239})

    assert check_limits(cfg) is None


def test_reports_every_contradiction_not_only_the_first() -> None:
    cfg = _cfg(
        {
            ("relay", "max_chunk_bytes"): 7000,
            ("exam_mode", "max_question_chars"): 7000,
            ("relay", "timeout_seconds"): 300,
        }
    )

    with pytest.raises(ConfigError) as excinfo:
        check_limits(cfg)

    message = str(excinfo.value)
    assert "relay.max_chunk_bytes (7000)" in message
    assert "exam_mode.max_question_chars (7000)" in message
    assert "relay.max_request_bytes (8192)" in message
    assert "relay.timeout_seconds (300)" in message
    assert "relay.lease_seconds (240)" in message


@pytest.mark.parametrize(
    "path",
    [
        pytest.param(EXAMPLE_PATH, id="example"),
        pytest.param(HOST_FILE, id="deploy-host"),
        pytest.param(OLD_HOST_FILE, id="old-host"),
    ],
)
def test_shipped_config_file_passes_limit_check(path: Path) -> None:
    cfg = load_config(path, env={})

    assert check_limits(cfg) is None
