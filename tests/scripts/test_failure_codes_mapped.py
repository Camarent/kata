"""Every failure code and provider outcome the core can send has copy in the extension UI.

The core's failure.py defines FailureCode (job failure codes) and FailureOutcome (per-provider
outcomes). strings.ts FAILURE_PENDING_COPY must hold one entry per code, as a key line at the
start of a line (2-space indent, key, colon). failureMessages.ts must quote every outcome.
A key that only appears inside a comment does not count.
"""

from __future__ import annotations

import ast
import re
from pathlib import Path
from typing import get_args

from kata_core.jobs.failure import FailureCode, FailureOutcome, ProviderReason

REPO_ROOT = Path(__file__).parents[2]
FAILURE_PY = REPO_ROOT / "core" / "kata_core" / "jobs" / "failure.py"
STRINGS = REPO_ROOT / "extension" / "src" / "ui" / "strings.ts"
FAILURE_MESSAGES = REPO_ROOT / "extension" / "src" / "ui" / "failureMessages.ts"
PROVIDER_REASONS_TS = REPO_ROOT / "extension" / "src" / "providerReasons.ts"


def _copy_key_count(strings_text: str, code: str) -> int:
    return len(re.findall(rf"^  {re.escape(code)}:", strings_text, flags=re.MULTILINE))


def _literal_source_values(source: str, name: str) -> list[str]:
    # typing dedupes Literal args at runtime, so the repeats are read from the source text.
    for node in ast.walk(ast.parse(source)):
        if (
            isinstance(node, ast.Assign)
            and any(isinstance(target, ast.Name) and target.id == name for target in node.targets)
            and isinstance(node.value, ast.Subscript)
            and isinstance(node.value.slice, ast.Tuple)
        ):
            elts = node.value.slice.elts
            return [
                elt.value
                for elt in elts
                if isinstance(elt, ast.Constant) and isinstance(elt.value, str)
            ]
    raise LookupError(f"no Literal assignment named {name!r} in failure.py")


def test_failure_literals_list_each_value_once():
    source = FAILURE_PY.read_text()
    for name in ("FailureCode", "FailureOutcome"):
        values = _literal_source_values(source, name)
        repeats = sorted({value for value in values if values.count(value) > 1})
        assert not repeats, f"{name} repeats {repeats} in failure.py"


def _provider_reasons_ts(source: str) -> set[str]:
    match = re.search(r"PROVIDER_REASONS\s*=\s*\[(.*?)\]\s*as const", source, flags=re.DOTALL)
    assert match is not None, "no PROVIDER_REASONS array in providerReasons.ts"
    return set(re.findall(r'"([a-z_]+)"', match.group(1)))


def test_provider_reasons_ts_and_core_provider_reason_match_both_ways():
    ts_reasons = _provider_reasons_ts(PROVIDER_REASONS_TS.read_text())
    core_reasons = set(get_args(ProviderReason))
    assert ts_reasons - core_reasons == set(), "in providerReasons.ts, missing from ProviderReason"
    assert core_reasons - ts_reasons == set(), "in ProviderReason, missing from providerReasons.ts"


def _copy_object_text(strings_text: str, name: str) -> str:
    # the body of one top-level `export const NAME = {` object, up to its closing line at column 0
    match = re.search(
        rf"^export const {re.escape(name)} = \{{.*?^\}}",
        strings_text,
        flags=re.MULTILINE | re.DOTALL,
    )
    assert match is not None, f"no {name} object in strings.ts"
    return match.group(0)


def test_every_failure_code_has_one_copy_entry_in_strings():
    # the copy objects only: other strings.ts objects reuse short keys such as `offline` for other things
    strings_text = STRINGS.read_text()
    copy_text = "".join(
        _copy_object_text(strings_text, name)
        for name in ("PROVIDER_REASON_COPY", "FAILURE_PENDING_COPY")
    )
    for code in get_args(FailureCode):
        assert _copy_key_count(copy_text, code) == 1, (
            f"failure code {code!r} needs exactly one key line in FAILURE_PENDING_COPY or PROVIDER_REASON_COPY"
        )


def test_every_provider_outcome_is_quoted_in_failure_messages():
    messages_text = FAILURE_MESSAGES.read_text()
    for outcome in get_args(FailureOutcome):
        assert f'"{outcome}"' in messages_text, (
            f"provider outcome {outcome!r} is not in failureMessages.ts"
        )
