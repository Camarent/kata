"""Phase 1 study prompts and their reply line formats.

Each purpose has a prompt builder, a PROMPT_VERSION and a LINE_FIELDS entry: the kinds a reply line
may start with, and how many `|` fields each kind carries. Replies are lines, never JSON.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence

from kata_core.study.asks import EXPLAIN_BACK, GRADE, REWRITE

REWRITE_PROMPT_VERSION = "study.rewrite.v1"
GRADE_PROMPT_VERSION = "study.grade.v1"
EXPLAIN_BACK_PROMPT_VERSION = "study.explain_back.v1"

LINE_FORMAT = (
    "Reply with plain lines only. Each line starts with the kind word, then its fields, "
    "separated by the | character. Write no other text and no code fence."
)

LINE_FIELDS: Mapping[str, Mapping[str, int]] = {
    REWRITE: {"QUESTION": 2},
    GRADE: {"GRADE": 2},
    EXPLAIN_BACK: {"ANCHOR": 2},
}


def build_rewrite_prompt(question: str) -> str:
    """Ask for one practice question with its short answer, as a QUESTION line."""
    return (
        "Rewrite the study question below as one clear practice question with a short answer.\n"
        f"{LINE_FORMAT}\n"
        "Line format: QUESTION|<question text>|<short answer>\n"
        f"Study question: {question}\n"
    )


def build_grade_prompt(question: str, reference_answer: str, learner_answer: str) -> str:
    """Ask for one verdict on the learner answer, as a GRADE line."""
    return (
        "Grade the learner answer against the reference answer.\n"
        f"{LINE_FORMAT}\n"
        "Line format: GRADE|<correct, partial or wrong>|<short reason>\n"
        f"Question: {question}\n"
        f"Reference answer: {reference_answer}\n"
        f"Learner answer: {learner_answer}\n"
    )


def build_explain_back_prompt(explanation: str, anchors: Sequence[str]) -> str:
    """Ask whether the learner explanation covers each anchor concept, one ANCHOR line per concept."""
    concepts = "; ".join(anchors)
    return (
        "Check whether the learner explanation covers each concept named below.\n"
        f"{LINE_FORMAT}\n"
        "Line format: ANCHOR|<concept name>|<covered or missing>\n"
        f"Concepts: {concepts}\n"
        f"Learner explanation: {explanation}\n"
    )
