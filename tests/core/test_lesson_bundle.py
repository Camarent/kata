"""The dojo course source that `lesson_files` builds from the checked lessons of a path."""

import json
from pathlib import Path
from typing import Any

import pytest

from kata_core.trainer.lesson_bundle import lesson_files
from kata_core.trainer.publish import _course_json

FIXTURE = Path(__file__).resolve().parents[1] / "fixtures" / "course_path_bundle"
CHECK_QUESTION = "Why does sorting matter?"


def _lesson_12() -> tuple[int, str, dict[str, Any]]:
    content: dict[str, Any] = {
        "explanation": "Sorting puts items in order.",
        "quotes": [{"source_id": "s1", "label": "Knuth", "text": "Sorting is a classic problem."}],
        "example": "sorted([3, 1, 2]) gives [1, 2, 3].",
        "practice": [
            {
                "type": "choice",
                "prompt": "Which call sorts a list?",
                "choices": ["sorted", "len"],
                "answer_index": 0,
            },
            {
                "type": "gap",
                "prompt": "Fill the gap: ___ sorts in place.",
                "answers": ["list.sort"],
            },
            {"type": "card", "prompt": "Stable?", "back": "Equal items keep their order."},
        ],
        "check": [{"question": CHECK_QUESTION, "answer": "Order helps search."}],
    }
    return 12, "Sorting lists", content


def _lesson_13() -> tuple[int, str, dict[str, Any]]:
    content: dict[str, Any] = {
        "explanation": "Search finds an item.",
        "quotes": [],
        "example": "index([4, 5], 5) gives 1.",
        "practice": [
            {
                "type": "gap",
                "prompt": "Search returns ___ of an item.",
                "answers": ["the index", "index"],
            },
        ],
        "check": [{"question": "Where is the item?", "answer": "At its index."}],
    }
    return 13, "Searching lists", content


def _lines(text: str) -> list[dict[str, Any]]:
    return [json.loads(line) for line in text.splitlines()]


def test_course_json_has_title_language_and_units_without_id() -> None:
    files = lesson_files("Python basics", [_lesson_12(), _lesson_13()])
    course = json.loads(files["course.json"])
    assert course["title"] == "Python basics"
    assert course["uiLanguage"] == "en"
    assert course["units"] == [
        {"id": "lesson12", "title": "1. Sorting lists"},
        {"id": "lesson13", "title": "2. Searching lists"},
    ]
    assert "id" not in course


def test_stimulus_text_joins_explanation_quotes_and_example_by_blank_lines() -> None:
    files = lesson_files("Python basics", [_lesson_12(), _lesson_13()])
    stimuli = _lines(files["stimuli.jsonl"])
    assert stimuli[0] == {
        "id": "lesson12",
        "title": "Sorting lists",
        "text": (
            "Sorting puts items in order.\n\n"
            'From the source Knuth: "Sorting is a classic problem."\n\n'
            "Example\n\n"
            "sorted([3, 1, 2]) gives [1, 2, 3]."
        ),
    }
    assert stimuli[1]["id"] == "lesson13"
    assert stimuli[1]["text"] == "Search finds an item.\n\nExample\n\nindex([4, 5], 5) gives 1."
    assert files["stimuli.jsonl"].endswith("\n")


def test_content_file_has_one_line_per_practice_item_with_only_its_keys() -> None:
    files = lesson_files("Python basics", [_lesson_12(), _lesson_13()])
    items = _lines(files["content/lesson12.jsonl"])
    assert items == [
        {
            "type": "choice",
            "id": "l12-1",
            "unit": "lesson12",
            "prompt": "Which call sorts a list?",
            "stimulus": "lesson12",
            "options": ["sorted", "len"],
            "answer": 0,
        },
        {
            "type": "gap",
            "id": "l12-2",
            "unit": "lesson12",
            "prompt": "Fill the gap: ___ sorts in place.",
            "stimulus": "lesson12",
            "answers": ["list.sort"],
        },
        {
            "type": "card",
            "id": "l12-3",
            "unit": "lesson12",
            "prompt": "Stable?",
            "stimulus": "lesson12",
            "back": "Equal items keep their order.",
        },
    ]
    assert len(files["content/lesson12.jsonl"].splitlines()) == 3


def test_unknown_practice_type_is_refused() -> None:
    lesson_id, title, content = _lesson_13()
    content["practice"] = [{"type": "essay", "prompt": "Write.", "answer": "x"}]
    with pytest.raises(ValueError, match="essay"):
        lesson_files("Python basics", [(lesson_id, title, content)])


def test_exam_has_one_section_per_lesson_with_choice_or_gap_items() -> None:
    files = lesson_files("Python basics", [_lesson_12(), _lesson_13()])
    course = json.loads(files["course.json"])
    assert course["exam"] == {
        "passMark": 0.7,
        "sections": [
            {
                "title": "1. Sorting lists",
                "count": 2,
                "units": ["lesson12"],
                "types": ["choice", "gap"],
            },
            {
                "title": "2. Searching lists",
                "count": 1,
                "units": ["lesson13"],
                "types": ["choice", "gap"],
            },
        ],
    }


def test_no_exam_key_when_no_lesson_has_choice_or_gap_items() -> None:
    lesson_id, title, content = _lesson_12()
    content["practice"] = [{"type": "card", "prompt": "Stable?", "back": "Yes."}]
    files = lesson_files("Python basics", [(lesson_id, title, content)])
    assert "exam" not in json.loads(files["course.json"])


def test_later_lesson_keeps_item_ids_of_earlier_lessons() -> None:
    alone = lesson_files("Python basics", [_lesson_12()])
    with_later = lesson_files("Python basics", [_lesson_12(), _lesson_13()])
    assert with_later["content/lesson12.jsonl"] == alone["content/lesson12.jsonl"]
    assert [item["id"] for item in _lines(with_later["content/lesson13.jsonl"])] == ["l13-1"]


def test_check_questions_appear_in_no_file() -> None:
    files = lesson_files("Python basics", [_lesson_12(), _lesson_13()])
    for path, text in files.items():
        assert CHECK_QUESTION not in text, path
        assert "Order helps search." not in text, path
        assert "At its index." not in text, path


def test_output_matches_fixture_after_course_json_gets_learn_id() -> None:
    files = lesson_files("Python basics", [_lesson_12(), _lesson_13()])
    files["course.json"] = _course_json(files["course.json"], "kata-7")
    fixture_paths = sorted(
        p.relative_to(FIXTURE).as_posix() for p in FIXTURE.rglob("*") if p.is_file()
    )
    assert sorted(files) == fixture_paths
    for path in fixture_paths:
        assert files[path].encode("utf-8") == (FIXTURE / path).read_bytes(), path
