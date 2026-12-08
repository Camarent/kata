"""Every failure code and provider outcome the core can send has copy in the extension UI.

The core's failure.py defines FailureCode (job failure codes) and FailureOutcome (per-provider
outcomes). strings.ts FAILURE_PENDING_COPY must hold one entry per code, as a key line at the
start of a line (2-space indent, key, colon). failureMessages.ts must quote every outcome.
A key that only appears inside a comment does not count.
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import get_args

from kata_core.jobs.failure import FailureCode, FailureOutcome

REPO_ROOT = Path(__file__).parents[2]
STRINGS = REPO_ROOT / "extension" / "src" / "ui" / "strings.ts"
FAILURE_MESSAGES = REPO_ROOT / "extension" / "src" / "ui" / "failureMessages.ts"


def _copy_key_count(strings_text: str, code: str) -> int:
    return len(re.findall(rf"^  {re.escape(code)}:", strings_text, flags=re.MULTILINE))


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
