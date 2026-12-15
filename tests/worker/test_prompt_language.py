"""The tag, summary and scan_classify prompts ask for the page language; the scan_extract prompt does not."""

from __future__ import annotations

import pytest
from kata_worker.handlers import scan_classify, scan_extract, summary
from kata_worker.model import SYSTEM_PROMPT as TAG_SYSTEM_PROMPT

LANGUAGE_PHRASE = "language of the"


@pytest.mark.parametrize(
    "prompt",
    [
        pytest.param(TAG_SYSTEM_PROMPT, id="tag"),
        pytest.param(summary.SUMMARY_SYSTEM_PROMPT, id="summary"),
        pytest.param(scan_classify.SCAN_SYSTEM_PROMPT, id="scan_classify"),
        pytest.param(scan_classify.SCAN_CHUNKS_SYSTEM_PROMPT, id="scan_classify_chunks"),
    ],
)
def test_prompt_asks_for_the_page_language(prompt: str) -> None:
    assert LANGUAGE_PHRASE in prompt


def test_extract_prompt_is_not_changed_to_ask_for_the_page_language() -> None:
    assert LANGUAGE_PHRASE not in scan_extract.SCAN_SYSTEM_PROMPT
