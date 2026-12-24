"""Scan line parser (D10): every line type, bad lines counted, prose and fences skipped, no JSON in input."""

from __future__ import annotations

import ast
import inspect

import kata_worker.scan_lines as scan_lines
import pytest
from kata_worker.scan_lines import parse_scan


def rows_of(text: str) -> list[dict[str, object]]:
    return parse_scan(text)["rows"]


def test_topic_line_yields_topic_path() -> None:
    assert rows_of("TOPIC: Cells") == [{"kind": "topic", "path": ["Cells"]}]


def test_topic_nesting_keeps_parent_chain() -> None:
    assert rows_of("TOPIC: Biology > Cells > Membranes") == [
        {"kind": "topic", "path": ["Biology", "Cells", "Membranes"]}
    ]


def test_concept_carries_current_topic() -> None:
    text = "TOPIC: Cells\nCONCEPT: Mitochondrion"

    concept = rows_of(text)[1]

    assert concept == {"kind": "concept", "name": "Mitochondrion", "topic": ["Cells"]}


def test_concept_row_has_no_aliases_key() -> None:
    assert "aliases" not in rows_of("CONCEPT: Osmosis")[0]


def test_point_with_all_trailing_fields() -> None:
    text = (
        "CONCEPT: Osmosis\n"
        "POINT: What moves? | Water | Water moves across a membrane | core"
        " | type: why | claim: Textbook | scope: public"
    )

    point = rows_of(text)[1]

    assert point == {
        "kind": "point",
        "concept": "Osmosis",
        "question": "What moves?",
        "answer": "Water",
        "quote": "Water moves across a membrane",
        "level": "core",
        "type": "why",
        "claim_source": "Textbook",
        "scope": "public",
    }


def test_point_without_trailing_fields_defaults_to_recall_and_private() -> None:
    text = "CONCEPT: Osmosis\nPOINT: Q | A | quote | detail"

    point = rows_of(text)[1]

    assert point["type"] == "recall"
    assert point["claim_source"] is None
    assert point["scope"] == "private"
    assert point["level"] == "detail"


def test_point_scope_default_is_private_not_public() -> None:
    point = rows_of("CONCEPT: Osmosis\nPOINT: Q | A | quote | core")[1]

    assert point["scope"] == "private"


def test_point_unknown_scope_is_private() -> None:
    point = rows_of("CONCEPT: Osmosis\nPOINT: Q | A | quote | core | scope: secret")[1]

    assert point["scope"] == "private"


@pytest.mark.parametrize(
    "line",
    [
        "POINT: Q | A | quote | core | type: guess",
        "POINT: Q | A | quote | maybe",
        "POINT: Q | A | quote",
        "POINT: Q | A | | core",
        "POINT: Q | A | quote | core | colour: red",
        "POINT: Q | A | quote | core | scope: public | scope: private",
    ],
    ids=[
        "unknown-type",
        "unknown-level",
        "too-few-fields",
        "empty-field",
        "unknown-key",
        "duplicate-key",
    ],
)
def test_bad_point_is_dropped_and_counted(line: str) -> None:
    parsed = parse_scan("CONCEPT: Osmosis\n" + line)

    assert parsed["rows"] == [{"kind": "concept", "name": "Osmosis", "topic": None}]
    assert parsed["bad_lines"] == 1


def test_point_before_any_concept_is_dropped_and_counted() -> None:
    parsed = parse_scan("POINT: Q | A | quote | core")

    assert parsed == {"rows": [], "bad_lines": 1}


def test_point_after_new_topic_without_concept_is_dropped() -> None:
    parsed = parse_scan("TOPIC: A\nCONCEPT: X\nTOPIC: B\nPOINT: Q | A | quote | core")

    assert [row["kind"] for row in parsed["rows"]] == ["topic", "concept", "topic"]
    assert parsed["bad_lines"] == 1


def test_context_with_concept_goes_to_latest_concept() -> None:
    text = "TOPIC: Cells\nCONCEPT: Osmosis\nCONTEXT: Plants rely on it"

    context = rows_of(text)[2]

    assert context == {
        "kind": "context",
        "text": "Plants rely on it",
        "concept": "Osmosis",
        "topic": ["Cells"],
        "scope": "private",
    }


def test_context_without_concept_goes_to_topic() -> None:
    text = "TOPIC: Cells\nCONTEXT: Cells are the unit of life"

    context = rows_of(text)[1]

    assert context["concept"] is None
    assert context["topic"] == ["Cells"]


def test_context_scope_public_is_kept() -> None:
    text = "TOPIC: Cells\nCONTEXT: Cells are the unit of life | scope: public"

    assert rows_of(text)[1]["scope"] == "public"


def test_context_scope_default_is_private() -> None:
    assert rows_of("TOPIC: Cells\nCONTEXT: Cells")[1]["scope"] == "private"


def test_context_with_unknown_key_is_bad() -> None:
    parsed = parse_scan("TOPIC: Cells\nCONTEXT: Cells | type: why")

    assert parsed == {"rows": [{"kind": "topic", "path": ["Cells"]}], "bad_lines": 1}


@pytest.mark.parametrize(
    "relation",
    ["part of", "requires", "example of", "related"],
    ids=["part-of", "requires", "example-of", "related"],
)
def test_edge_kinds_are_kept(relation: str) -> None:
    edge = rows_of(f"EDGE: Mitochondrion | {relation} | Cells")[0]

    assert edge == {"kind": "edge", "from": "Mitochondrion", "relation": relation, "to": "Cells"}


def test_edge_with_unknown_relation_is_bad() -> None:
    parsed = parse_scan("EDGE: Mitochondrion | sibling of | Cells")

    assert parsed == {"rows": [], "bad_lines": 1}


def test_mentioned_line_yields_name() -> None:
    assert rows_of("MENTIONED: Lamarck") == [{"kind": "mentioned", "name": "Lamarck"}]


def test_bad_lines_are_dropped_and_counted() -> None:
    text = "\n".join(
        [
            "TOPIC: Cells",  # good
            "CONCEPT: Osmosis | aliases: x",  # bad: label is not alias
            "CONCEPT: | alias: x",  # bad: empty name
            "TOPIC:  > Child",  # bad: empty topic segment
            "MENTIONED: a | b",  # bad: wrong field count
            "EDGE: a | requires |",  # bad: empty field
        ]
    )

    parsed = parse_scan(text)

    assert parsed["rows"] == [{"kind": "topic", "path": ["Cells"]}]
    assert parsed["bad_lines"] == 5


def test_concept_with_alias_field_is_bad() -> None:
    parsed = parse_scan("CONCEPT: Osmosis | alias: a, b")

    assert parsed == {"rows": [], "bad_lines": 1}


def test_blank_lines_and_prose_are_skipped_not_counted() -> None:
    text = "\n\n  \nHere are the items you asked for:\nTOPIC: Cells\n\n"

    assert parse_scan(text) == {"rows": [{"kind": "topic", "path": ["Cells"]}], "bad_lines": 0}


def test_fenced_output_is_parsed_inside_fences() -> None:
    text = "```\nTOPIC: Cells\nCONCEPT: Osmosis\nPOINT: Q | A | quote | core\n```"

    parsed = parse_scan(text)

    assert [row["kind"] for row in parsed["rows"]] == ["topic", "concept", "point"]
    assert parsed["bad_lines"] == 0


def test_lowercase_tag_is_prose_not_a_bad_line() -> None:
    assert parse_scan("topic: Cells") == {"rows": [], "bad_lines": 0}


def test_page_of_2000_lines_parses_every_line() -> None:
    lines = ["TOPIC: Cells", "CONCEPT: Osmosis"]
    for index in range(1998):
        lines.append(f"POINT: Q{index} | A | quote {index} | core")

    parsed = parse_scan("\n".join(lines))

    assert len(parsed["rows"]) == 2000
    assert parsed["bad_lines"] == 0


@pytest.mark.parametrize(
    "level",
    ["CORE", "Core", "DETAIL", "Detail"],
    ids=["upper-core", "title-core", "upper-detail", "title-detail"],
)
def test_level_word_is_accepted_in_any_case_and_stored_lower(level: str) -> None:
    point = rows_of(f"CONCEPT: Osmosis\nPOINT: Q | A | quote | {level}")[1]

    assert point["level"] == level.lower()


@pytest.mark.parametrize("level", ["Kern", "noyau", "ядро"], ids=["german", "french", "russian"])
def test_non_english_level_word_is_bad_line(level: str) -> None:
    parsed = parse_scan(f"CONCEPT: Osmosis\nPOINT: Q | A | quote | {level}")

    assert parsed["rows"] == [{"kind": "concept", "name": "Osmosis", "topic": None}]
    assert parsed["bad_lines"] == 1


def test_quote_with_leading_label_is_stripped() -> None:
    point = rows_of("CONCEPT: Osmosis\nPOINT: Q | A | quote: Water moves across a membrane | core")[
        1
    ]

    assert point["quote"] == "Water moves across a membrane"


def test_quote_label_alone_is_bad_line() -> None:
    parsed = parse_scan("CONCEPT: Osmosis\nPOINT: Q | A | quote: | core")

    assert parsed == {
        "rows": [{"kind": "concept", "name": "Osmosis", "topic": None}],
        "bad_lines": 1,
    }


def test_edge_related_to_is_stored_as_related() -> None:
    edge = rows_of("EDGE: Mitochondrion | related to | Cells")[0]

    assert edge["relation"] == "related"


def test_edge_other_relation_alias_is_bad_line() -> None:
    parsed = parse_scan("EDGE: Mitochondrion | is part of | Cells")

    assert parsed == {"rows": [], "bad_lines": 1}


def test_module_imports_nothing_from_kata_core() -> None:
    source = inspect.getsource(scan_lines)
    imported: list[str] = []
    for node in ast.walk(ast.parse(source)):
        if isinstance(node, ast.Import):
            imported.extend(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom):
            imported.append(node.module or "")

    assert not [name for name in imported if name.startswith("kata_core")]
