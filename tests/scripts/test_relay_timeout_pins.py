"""The relay timeout order: add-on answer budget < relay timeout_seconds < relay lease_seconds.

The budget is read from the add-on source module that defines RELAY_ANSWER_BUDGET_MS, the two
timeouts from the [relay] section of config/kata.example.toml. The mutation test runs the same
check on a temp copy of the toml with timeout_seconds set to 90 and expects it to fail.
"""

from __future__ import annotations

import re
import tomllib
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).parents[2]
EXAMPLE_TOML = REPO_ROOT / "config" / "kata.example.toml"
BUDGET_SOURCE = REPO_ROOT / "extension" / "src" / "config.ts"
BUDGET_PATTERN = re.compile(r"^export const RELAY_ANSWER_BUDGET_MS = (\d+);", re.MULTILINE)


def _budget_ms(ts_text: str) -> int:
    """Return the one RELAY_ANSWER_BUDGET_MS value in the add-on source text."""
    matches = BUDGET_PATTERN.findall(ts_text)
    assert len(matches) == 1, f"expected one RELAY_ANSWER_BUDGET_MS definition, found {len(matches)}"
    return int(matches[0])


def _assert_order(toml_text: str, ts_text: str) -> None:
    relay = tomllib.loads(toml_text)["relay"]
    budget_seconds = _budget_ms(ts_text) / 1000
    timeout_seconds = relay["timeout_seconds"]
    lease_seconds = relay["lease_seconds"]
    assert budget_seconds < timeout_seconds, (
        f"add-on budget {budget_seconds}s must be below relay timeout_seconds {timeout_seconds}"
    )
    assert timeout_seconds < lease_seconds, (
        f"relay timeout_seconds {timeout_seconds} must be below lease_seconds {lease_seconds}"
    )


def test_relay_timeout_order_holds() -> None:
    _assert_order(
        EXAMPLE_TOML.read_text(encoding="utf-8"),
        BUDGET_SOURCE.read_text(encoding="utf-8"),
    )


def test_budget_reader_ignores_commented_decoy() -> None:
    ts_text = BUDGET_SOURCE.read_text(encoding="utf-8")
    decoy = "// export const RELAY_ANSWER_BUDGET_MS = 1;\n/* RELAY_ANSWER_BUDGET_MS = 2 */\n"
    assert _budget_ms(decoy + ts_text) == _budget_ms(ts_text)


def test_mutated_timeout_turns_order_check_red(tmp_path: Path) -> None:
    mutated = tmp_path / "kata.example.toml"
    text = EXAMPLE_TOML.read_text(encoding="utf-8")
    head, relay_section = text.split("\n[relay]\n", 1)
    mutated_section, count = re.subn(
        r"^timeout_seconds = \d+$", "timeout_seconds = 90", relay_section, count=1, flags=re.M
    )
    assert count == 1
    mutated_text = head + "\n[relay]\n" + mutated_section
    mutated.write_text(mutated_text, encoding="utf-8")
    with pytest.raises(AssertionError):
        _assert_order(mutated.read_text(encoding="utf-8"), BUDGET_SOURCE.read_text(encoding="utf-8"))
