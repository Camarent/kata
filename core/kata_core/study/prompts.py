"""Phase 1 study prompts and their reply line formats.

Each purpose has a prompt builder, a PROMPT_VERSION and a LINE_FIELDS entry: the kinds a reply line
may start with, and how many `|` fields each kind carries. Replies are lines, never JSON.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence

from kata_core.study.asks import ASSISTANT, EXPLAIN_BACK, GRADE, REWRITE, TRANSCRIPT

REWRITE_PROMPT_VERSION = "study.rewrite.v1"
GRADE_PROMPT_VERSION = "study.grade.v1"
EXPLAIN_BACK_PROMPT_VERSION = "study.explain_back.v3"
TRANSCRIPT_PROMPT_VERSION = "study.transcript.v1"
ASSISTANT_PROMPT_VERSION = "study.assistant.v1"

LINE_FORMAT = (
    "Reply with plain lines only. Each line starts with the kind word, then its fields, "
    "separated by the | character. Write no other text and no code fence."
)

# The assistant prompt quotes at most this many characters of the learner's selection.
SELECTION_CHAR_CAP = 2000

LINE_FIELDS: Mapping[str, Mapping[str, int]] = {
    REWRITE: {"QUESTION": 2},
    GRADE: {"GRADE": 2},
    EXPLAIN_BACK: {"COVERED": 1, "MISSED": 1, "WRONG": 2, "ASK": 2},
    TRANSCRIPT: {"OFFER": 2},
    ASSISTANT: {"REPLY": 1},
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


def build_explain_back_prompt(
    explanation: str,
    anchors: Sequence[str],
    points: Sequence[tuple[str, str]] = (),
) -> str:
    """Ask which numbered points the learner explanation covers, misses or gets wrong.

    `points` holds (label, text) pairs; the reply names each point by its label. `anchors` are
    related concept names the learner may lean on. Each MISSED point gets an ASK line.
    """
    concepts = "; ".join(anchors)
    point_lines = "".join(f"{label}: {text}\n" for label, text in points)
    return (
        "Compare the learner explanation with each numbered point below. Mark a point COVERED when "
        "the explanation states it, MISSED when it does not, WRONG when it states it incorrectly. "
        "For each MISSED point write one ASK line with a short question about that point. "
        "The number before the colon is the point label to write.\n"
        f"{LINE_FORMAT}\n"
        "Line formats: COVERED|<point label>; MISSED|<point label>; "
        "WRONG|<point label>|<what is wrong>; ASK|<point label>|<question>\n"
        f"Related concepts: {concepts}\n"
        f"{point_lines}"
        f"Learner explanation: {explanation}\n"
    )


def build_transcript_prompt(transcript: str) -> str:
    """Ask a tutor to offer the concepts in a transcript, one OFFER line each.

    Each OFFER line names the concept and says why it matters, in at most 300 characters.
    """
    return (
        "Read the transcript below as a tutor. Offer each concept the learner should study next. "
        "For each concept write one OFFER line with the concept name and a short reason why it "
        "matters, at most 300 characters.\n"
        f"{LINE_FORMAT}\n"
        "Line format: OFFER|<concept name>|<why, at most 300 characters>\n"
        f"Transcript: {transcript}\n"
    )


def build_assistant_prompt(page_title: str, selection: str, anchors: Sequence[str]) -> str:
    """Ask a tutor for one REPLY line about the selection, using the anchors the learner knows.

    `selection` is cut to SELECTION_CHAR_CAP characters. `anchors` are related concept names the
    learner already knows; the reply may build on them.
    """
    concepts = "; ".join(anchors)
    capped = selection[:SELECTION_CHAR_CAP]
    return (
        "You are the tutor for the page below. Answer about the selected text, building on the "
        "related concepts the learner already knows. Write one REPLY line with the answer.\n"
        f"{LINE_FORMAT}\n"
        "Line format: REPLY|<answer text>\n"
        f"Page title: {page_title}\n"
        f"Related concepts: {concepts}\n"
        f"Selected text: {capped}\n"
    )
