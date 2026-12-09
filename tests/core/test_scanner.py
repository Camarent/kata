"""Secret scanner: one table row per rule, clean-text rows, and the no-text-in-finding rule.

Sample secrets are built from string parts at run time, so this file holds no literal secret.
"""

from __future__ import annotations

import dataclasses
import json
from pathlib import Path
from typing import Any

import pytest
from kata_core.egress.scanner import RULES, Finding, scan

CASE_FILE_RELATIVE = Path("extension/tests/fixtures/secret-scan-cases.json")


def _shared_case_file() -> Path:
    """Walk up from this file to the repo root that holds the shared case file."""
    here = Path(__file__).resolve()
    for folder in here.parents:
        candidate = folder / CASE_FILE_RELATIVE
        if candidate.is_file():
            return candidate
    raise FileNotFoundError(f"{CASE_FILE_RELATIVE} not found above {here}")


AWS_KEY = "AKIA" + "ABCDEFGH" + "IJKLMNOP"
GITHUB_TOKEN = "gh" + "p_" + "a1B2c3D4e5" + "F6g7H8i9J0" + "k1L2m3N4o5" + "P6q7R8"
PRIVATE_KEY_HEADER = "-----BEGIN " + "OPENSSH PRIVATE KEY-----"
PASSWORD_LINE = "password" + ": hunter2"
HIGH_ENTROPY = "q8Zr1Lx0Pk7Vn3Bm9Wc2Ty6Hd4Js5Ga"
URL_TOKEN = "Qx7mP2vL9" + "rT4wB8nZ3kD5sF1"

# The shared case file holds placeholders instead of key literals; each one expands here.
SHARED_FILLERS = {
    "{AWS_KEY}": AWS_KEY,
    "{GITHUB_TOKEN}": GITHUB_TOKEN,
    "{PRIVATE_KEY_HEADER}": PRIVATE_KEY_HEADER,
    "{PASSWORD_LINE}": PASSWORD_LINE,
    "{HIGH_ENTROPY}": HIGH_ENTROPY,
}


def _load_shared_cases() -> list[dict[str, Any]]:
    cases: list[dict[str, Any]] = json.loads(_shared_case_file().read_text(encoding="utf-8"))
    for case in cases:
        for placeholder, value in SHARED_FILLERS.items():
            case["text"] = case["text"].replace(placeholder, value)
    return cases


SHARED_CASES: list[dict[str, Any]] = _load_shared_cases()

# (text, expected finding kinds in order). One row per rule, then clean-text rows.
TABLE = [
    (f"key {AWS_KEY} end", ["aws_access_key"]),
    (f"token={GITHUB_TOKEN}", ["github_token"]),
    (f"{PRIVATE_KEY_HEADER}\nbody", ["private_key"]),
    (PASSWORD_LINE, ["password_assignment"]),
    (f"value {HIGH_ENTROPY} end", ["high_entropy"]),
    ("the quick brown fox jumps over the lazy dog", []),
    ("", []),
    ("reset your password later", []),
]


@pytest.mark.parametrize(("text", "kinds"), TABLE)
def test_scan_finds_expected_kinds(text: str, kinds: list[str]) -> None:
    assert [f.kind for f in scan(text)] == kinds


def test_table_covers_every_rule() -> None:
    covered = {kind for _, kinds in TABLE for kind in kinds}
    assert covered == {rule.kind for rule in RULES}


def test_offset_points_at_the_secret() -> None:
    prefix = "config dump: "
    findings = scan(prefix + AWS_KEY)
    assert findings == [Finding(kind="aws_access_key", offset=len(prefix))]


def test_finding_holds_no_text() -> None:
    assert [f.name for f in dataclasses.fields(Finding)] == ["kind", "offset"]
    finding = scan(f"x {AWS_KEY}")[0]
    assert not any(AWS_KEY in str(value) for value in dataclasses.astuple(finding))


def test_findings_are_frozen() -> None:
    finding = scan(PASSWORD_LINE)[0]
    with pytest.raises(dataclasses.FrozenInstanceError):
        finding.offset = 5  # type: ignore[misc]  # reason: test asserts the write fails at run time


def test_low_entropy_long_token_is_not_flagged() -> None:
    assert scan("a" * 40) == []


@pytest.mark.parametrize("case", SHARED_CASES, ids=[case["name"] for case in SHARED_CASES])
def test_shared_case(case: dict[str, Any]) -> None:
    findings = scan(case["text"])
    if case["expect"] == "clean":
        assert findings == []
    else:
        assert [f.kind for f in findings] == [case["kind"]]


def test_high_entropy_token_in_url_query_is_still_found() -> None:
    findings = scan(f"https://course.test/lesson?key={URL_TOKEN}")
    assert [f.kind for f in findings] == ["high_entropy"]
