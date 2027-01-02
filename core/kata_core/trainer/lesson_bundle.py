"""Turn the checked lessons of a learning path into the files of a dojo course source.

Pure: no database, no network. The caller passes the lessons in outline order and keeps
the `course.json` id step (`publish._course_json`) for the publish run.
"""

from __future__ import annotations

import json
from collections.abc import Sequence
from typing import Any

UI_LANGUAGE = "en"
PASS_MARK = 0.7
COURSE_FILE = "course.json"
STIMULI_FILE = "stimuli.jsonl"
CONTENT_DIR = "content"
# The practice types that count in the exam, and for each type the dojo keys of its item, each with the
# key of the checked lesson content it comes from.
EXAM_TYPES = ("choice", "gap")
ANSWER_KEYS: dict[str, dict[str, str]] = {
    "choice": {"options": "choices", "answer": "answer_index"},
    "gap": {"answers": "answers"},
    "card": {"back": "back"},
}

# A lesson as (lesson id, title, checked content). The content holds explanation, quotes,
# example, practice and check; the check questions are not written to any file.
LessonInput = tuple[int, str, dict[str, Any]]


def lesson_files(title: str, lessons: Sequence[LessonInput]) -> dict[str, str]:
    """The files of the course source for `lessons` in outline order: path to text.

    `course.json` has no `id`; the publish step adds it. Unit and stimulus ids are `lesson<id>`.
    """
    units: list[dict[str, str]] = []
    stimuli: list[dict[str, str]] = []
    sections: list[dict[str, Any]] = []
    files: dict[str, str] = {}
    for number, (lesson_id, lesson_title, content) in enumerate(lessons, start=1):
        unit_id = f"lesson{lesson_id}"
        unit_title = f"{number}. {lesson_title}"
        units.append({"id": unit_id, "title": unit_title})
        stimuli.append({"id": unit_id, "title": lesson_title, "text": _stimulus_text(content)})
        items = [
            _practice_item(lesson_id, position, unit_id, raw)
            for position, raw in enumerate(content["practice"], start=1)
        ]
        files[f"{CONTENT_DIR}/{unit_id}.jsonl"] = _jsonl(items)
        graded = [item for item in items if item["type"] in EXAM_TYPES]
        if graded:
            sections.append(
                {
                    "title": unit_title,
                    "count": len(graded),
                    "units": [unit_id],
                    "types": list(EXAM_TYPES),
                }
            )
    course: dict[str, Any] = {"title": title, "uiLanguage": UI_LANGUAGE, "units": units}
    if sections:
        course["exam"] = {"passMark": PASS_MARK, "sections": sections}
    files[COURSE_FILE] = json.dumps(course, ensure_ascii=False, indent=2) + "\n"
    files[STIMULI_FILE] = _jsonl(stimuli)
    return files


def _stimulus_text(content: dict[str, Any]) -> str:
    """The explanation, each quote after `From the source <label>`, then `Example` and the example; blank lines between."""
    parts = [content["explanation"]]
    parts += [f'From the source {quote["label"]}: "{quote["text"]}"' for quote in content["quotes"]]
    parts += ["Example", content["example"]]
    return "\n\n".join(parts)


def _practice_item(
    lesson_id: int, position: int, unit_id: str, raw: dict[str, Any]
) -> dict[str, Any]:
    """One practice line: type, id `l<lesson id>-<position>`, unit, prompt, stimulus and the type's answer keys."""
    kind = raw["type"]
    if kind not in ANSWER_KEYS:
        raise ValueError(f"lesson {lesson_id}: practice type {kind!r} is not choice, gap or card")
    item: dict[str, Any] = {
        "type": kind,
        "id": f"l{lesson_id}-{position}",
        "unit": unit_id,
        "prompt": raw["prompt"],
        "stimulus": unit_id,
    }
    for key, source in ANSWER_KEYS[kind].items():
        item[key] = raw[source]
    return item


def _jsonl(rows: Sequence[dict[str, Any]]) -> str:
    """One JSON object per line, non-ASCII kept, each line ending with a newline."""
    return "".join(json.dumps(row, ensure_ascii=False) + "\n" for row in rows)
