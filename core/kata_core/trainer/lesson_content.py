"""Check a generated lesson against its sources and the dojo item rules (courses-path task-5).

`check_lesson` is pure: no database, no clock, no model. It takes the worker's parsed reply and
returns the lesson kept for the learner, or raises `LessonError` when the explanation or example is
unusable, no quote proves against its sources, or no practice item or check question is left.

The item rules are dojo-kit's validate codes for the lesson item shapes (choice, gap, card), listed
under "Not covered" in docs/research/course-path-dojo-rules.md. Codes about ids, units, stimuli,
audio and exams have no field in the lesson shape, so they cannot fire here.
"""

from __future__ import annotations

import hashlib
import unicodedata
from collections.abc import Callable, Collection, Mapping
from typing import Any

from kata_core.graph.scan_rows import quote_on_text

EXPLANATION_MAX_CHARS = 4000
TEXT_MAX_CHARS = 2000
QUOTE_MIN_CHARS = 12
PRACTICE_MAX = 10
CHECK_MAX = 5

CHOICE = "choice"
GAP = "gap"
CARD = "card"
_LINE_CONTROLS = frozenset("\n\t")


class LessonError(ValueError):
    """The lesson reply cannot be used. The message names the field and never holds reply text."""


def check_lesson(
    output: object,
    concept_ids: Collection[str],
    sources: Mapping[str, tuple[str, str]],
) -> dict[str, Any]:
    """Return the kept lesson: explanation, quotes, example, practice and check.

    `sources` maps a source id to (label, body). Raises LessonError when a required field is
    missing or unusable, or when no quote, practice item or check question is left.
    """
    if not isinstance(output, Mapping):
        raise LessonError("lesson output must be an object")
    explanation = _prose(output, "explanation", EXPLANATION_MAX_CHARS)
    example = _prose(output, "example", EXPLANATION_MAX_CHARS)
    quotes = _quotes(_list(output, "quotes"), sources)
    if not quotes:
        raise LessonError("lesson has no quote that proves against its sources")
    used: set[str] = set()
    practice = _keep(_list(output, "practice"), _practice_item, PRACTICE_MAX, used)
    if not practice:
        raise LessonError("lesson has no practice item left after the checks")
    check = _keep(
        _list(output, "check"),
        lambda raw: _check_item(raw, concept_ids),
        CHECK_MAX,
        used,
    )
    if not check:
        raise LessonError("lesson has no check question left after the checks")
    return {
        "explanation": explanation,
        "quotes": quotes,
        "example": example,
        "practice": [_practice_out(item) for item in practice],
        "check": [_check_out(item) for item in check],
    }


def _prose(output: Mapping[str, Any], field: str, limit: int) -> str:
    value = output.get(field)
    if not isinstance(value, str) or len(value) > limit or _has_control(value) or not value.strip():
        raise LessonError(
            f"lesson field {field!r} must be non-empty text of at most {limit} characters "
            "with no control characters"
        )
    return value.strip()


def _list(output: Mapping[str, Any], field: str) -> list[Any]:
    value = output.get(field)
    if not isinstance(value, list):
        raise LessonError(f"lesson field {field!r} must be a list")
    return value


def _quotes(raws: list[Any], sources: Mapping[str, tuple[str, str]]) -> list[dict[str, str]]:
    kept: list[dict[str, str]] = []
    for raw in raws:
        if not isinstance(raw, dict):
            continue
        source_id = raw.get("source_id")
        if not isinstance(source_id, str) or source_id not in sources:
            continue
        text = _text(raw.get("text"))
        if text is None or len(text) < QUOTE_MIN_CHARS:
            continue
        label, body = sources[source_id]
        if not quote_on_text(text, body):
            continue
        kept.append({"source_id": source_id, "label": label, "text": text})
    return kept


def _keep(
    raws: list[Any],
    build: Callable[[Any], dict[str, Any] | None],
    limit: int,
    used: set[str],
) -> list[dict[str, Any]]:
    """Build each raw item, drop the ones a rule rejects, keep the first `limit` and note their prompts."""
    kept: list[dict[str, Any]] = []
    for raw in raws:
        if len(kept) == limit:
            break
        item = build(raw)
        if item is None or _item_problem(item, used) is not None:
            continue
        used.add(_key(item["prompt"]))
        kept.append(item)
    return kept


def _practice_item(raw: Any) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    prompt = _text(raw.get("prompt"))
    if prompt is None:
        return None
    kind = raw.get("type")
    if kind == CHOICE:
        choices = _texts(raw.get("choices"))
        if choices is None:
            return None
        return {
            "type": CHOICE,
            "prompt": prompt,
            "choices": choices,
            "answer_index": raw.get("answer_index"),
        }
    if kind == GAP:
        answers = _texts(raw.get("answers"))
        if answers is None:
            return None
        return {"type": GAP, "prompt": prompt, "answers": answers}
    if kind == CARD:
        back = _text(raw.get("back"))
        if back is None:
            return None
        return {"type": CARD, "prompt": prompt, "back": back}
    return None


def _check_item(raw: Any, concept_ids: Collection[str]) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    concept_id = raw.get("concept_id")
    if not isinstance(concept_id, str) or concept_id not in concept_ids:
        return None
    question = _text(raw.get("question"))
    choices = _texts(raw.get("choices"))
    if question is None or choices is None:
        return None
    return {
        "type": CHOICE,
        "concept_id": concept_id,
        "prompt": question,
        "choices": choices,
        "answer_index": raw.get("answer_index"),
    }


def _item_problem(item: dict[str, Any], used: set[str]) -> str | None:
    """Return the name of the rule the item breaks, or None when the item is kept."""
    prompt = item["prompt"]
    if not prompt:
        return "empty_prompt"
    if _key(prompt) in used:
        return "prompt_used"
    if item["type"] == CARD:
        return None if item["back"] else "card_empty_back"
    if item["type"] == GAP:
        return _gap_problem(prompt, item["answers"])
    return _choice_problem(item["choices"], item["answer_index"])


def _choice_problem(choices: list[str], answer_index: Any) -> str | None:
    if not all(choices):
        return "empty_choice"
    if len(choices) < 2:
        return "choice_few_options"
    if not _is_index(answer_index, len(choices)):
        return "choice_answer_out_of_range"
    if len({_key(choice) for choice in choices}) < len(choices):
        return "choice_duplicate_options"
    return None


def _gap_problem(prompt: str, answers: list[str]) -> str | None:
    if not answers:
        return "gap_no_answers"
    if not all(answers):
        return "gap_empty_answer"
    prompt_key = _key(prompt)
    # Plain substring: it also covers dojo's hint_contains_answer for a hint written in the prompt.
    if any(_key(answer) in prompt_key for answer in answers):
        return "gap_answer_in_prompt"
    return None


def _practice_out(item: dict[str, Any]) -> dict[str, Any]:
    if item["type"] == CHOICE:
        choices, answer_index = _ordered(item["prompt"], item["choices"], item["answer_index"])
        return {
            "type": CHOICE,
            "prompt": item["prompt"],
            "choices": choices,
            "answer_index": answer_index,
        }
    if item["type"] == GAP:
        return {"type": GAP, "prompt": item["prompt"], "answers": item["answers"]}
    return {"type": CARD, "prompt": item["prompt"], "back": item["back"]}


def _check_out(item: dict[str, Any]) -> dict[str, Any]:
    choices, answer_index = _ordered(item["prompt"], item["choices"], item["answer_index"])
    return {
        "concept_id": item["concept_id"],
        "question": item["prompt"],
        "choices": choices,
        "answer_index": answer_index,
    }


def _ordered(question: str, choices: list[str], answer_index: int) -> tuple[list[str], int]:
    """Order the choices by the sha256 of question and choice, so the order depends on the text only."""
    order = sorted(range(len(choices)), key=lambda i: _digest(question, choices[i]))
    return [choices[i] for i in order], order.index(answer_index)


def _digest(question: str, choice: str) -> str:
    return hashlib.sha256(f"{question}\n{choice}".encode()).hexdigest()


def _text(value: Any) -> str | None:
    """Stripped text; None when not a string, over TEXT_MAX_CHARS, or holding a control character."""
    if not isinstance(value, str) or len(value) > TEXT_MAX_CHARS or _has_control(value):
        return None
    return value.strip()


def _texts(value: Any) -> list[str] | None:
    if not isinstance(value, list):
        return None
    texts = [_text(item) for item in value]
    if any(text is None for text in texts):
        return None
    return [text for text in texts if text is not None]


def _has_control(value: str) -> bool:
    return any(unicodedata.category(ch) == "Cc" and ch not in _LINE_CONTROLS for ch in value)


def _is_index(value: Any, size: int) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and 0 <= value < size


def _key(text: str) -> str:
    """Comparison form for duplicates: spaces collapsed, lower case."""
    return " ".join(text.split()).casefold()
