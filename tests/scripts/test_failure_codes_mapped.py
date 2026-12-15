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

from kata_core.jobs.failure import FailureCode, FailureOutcome

REPO_ROOT = Path(__file__).parents[2]
FAILURE_PY = REPO_ROOT / "core" / "kata_core" / "jobs" / "failure.py"
STRINGS = REPO_ROOT / "extension" / "src" / "ui" / "strings.ts"
FAILURE_MESSAGES = REPO_ROOT / "extension" / "src" / "ui" / "failureMessages.ts"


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


def test_every_failure_code_has_one_copy_entry_in_strings():
    strings_text = STRINGS.read_text()
    for code in get_args(FailureCode):
        assert _copy_key_count(strings_text, code) == 1, (
            f"failure code {code!r} needs exactly one key line in FAILURE_PENDING_COPY"
        )


def test_every_provider_outcome_is_quoted_in_failure_messages():
    messages_text = FAILURE_MESSAGES.read_text()
    for outcome in get_args(FailureOutcome):
        assert f'"{outcome}"' in messages_text, (
            f"provider outcome {outcome!r} is not in failureMessages.ts"
        )
