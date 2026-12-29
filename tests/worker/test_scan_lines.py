"""Scan row parsers (D10): POINT, CONTEXT, MENTIONED and EDGE bodies, bad bodies raise BadLine, no JSON in input."""

from __future__ import annotations

import ast
import inspect

import kata_worker.scan_lines as scan_lines
import pytest
from kata_worker.reply_lines import BadLine
from kata_worker.scan_lines import parse_context, parse_edge, parse_mentioned, parse_point


def test_point_with_all_trailing_fields() -> None:
    point = parse_point(
        "What moves? | Water | Water moves across a membrane | core"
        " | type: why | claim: Textbook | scope: public",
        "Osmosis",
    )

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
    point = parse_point("Q | A | quote | detail", "Osmosis")

    assert point["type"] == "recall"
    assert point["claim_source"] is None
    assert point["scope"] == "private"
    assert point["level"] == "detail"


def test_point_scope_default_is_private_not_public() -> None:
    point = parse_point("Q | A | quote | core", "Osmosis")

    assert point["scope"] == "private"


def test_point_unknown_scope_is_private() -> None:
    point = parse_point("Q | A | quote | core | scope: secret", "Osmosis")

    assert point["scope"] == "private"


@pytest.mark.parametrize(
    "body",
    [
        "Q | A | quote | core | type: guess",
        "Q | A | quote | maybe",
        "Q | A | quote",
        "Q | A | | core",
        "Q | A | quote | core | colour: red",
        "Q | A | quote | core | scope: public | scope: private",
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
def test_bad_point_raises_bad_line(body: str) -> None:
    with pytest.raises(BadLine):
        parse_point(body, "Osmosis")


def test_point_without_concept_raises_bad_line() -> None:
    with pytest.raises(BadLine):
        parse_point("Q | A | quote | core", None)


@pytest.mark.parametrize(
    "level",
    ["CORE", "Core", "DETAIL", "Detail"],
    ids=["upper-core", "title-core", "upper-detail", "title-detail"],
)
def test_level_word_is_accepted_in_any_case_and_stored_lower(level: str) -> None:
    point = parse_point(f"Q | A | quote | {level}", "Osmosis")

    assert point["level"] == level.lower()


@pytest.mark.parametrize("level", ["Kern", "noyau", "ядро"], ids=["german", "french", "russian"])
def test_non_english_level_word_raises_bad_line(level: str) -> None:
    with pytest.raises(BadLine):
        parse_point(f"Q | A | quote | {level}", "Osmosis")


def test_quote_with_leading_label_is_stripped() -> None:
    point = parse_point("Q | A | quote: Water moves across a membrane | core", "Osmosis")

    assert point["quote"] == "Water moves across a membrane"


def test_quote_label_alone_raises_bad_line() -> None:
    with pytest.raises(BadLine):
        parse_point("Q | A | quote: | core", "Osmosis")


def test_context_with_concept_keeps_concept_and_topic() -> None:
    context = parse_context("Plants rely on it", "Osmosis", ["Cells"])

    assert context == {
        "kind": "context",
        "text": "Plants rely on it",
        "concept": "Osmosis",
        "topic": ["Cells"],
        "scope": "private",
    }


def test_context_without_concept_has_no_concept() -> None:
    context = parse_context("Cells are the unit of life", None, ["Cells"])

    assert context["concept"] is None
    assert context["topic"] == ["Cells"]


def test_context_scope_public_is_kept() -> None:
    context = parse_context("Cells are the unit of life | scope: public", None, ["Cells"])

    assert context["scope"] == "public"


def test_context_scope_default_is_private() -> None:
    context = parse_context("Cells", None, ["Cells"])

    assert context["scope"] == "private"


def test_context_with_unknown_key_raises_bad_line() -> None:
    with pytest.raises(BadLine):
        parse_context("Cells | type: why", None, ["Cells"])


@pytest.mark.parametrize(
    "relation",
    ["part of", "requires", "example of", "related"],
    ids=["part-of", "requires", "example-of", "related"],
)
def test_edge_kinds_are_kept(relation: str) -> None:
    edge = parse_edge(f"Mitochondrion | {relation} | Cells")

    assert edge == {"kind": "edge", "from": "Mitochondrion", "relation": relation, "to": "Cells"}


def test_edge_with_unknown_relation_raises_bad_line() -> None:
    with pytest.raises(BadLine):
        parse_edge("Mitochondrion | sibling of | Cells")


def test_edge_with_empty_field_raises_bad_line() -> None:
    with pytest.raises(BadLine):
        parse_edge("a | requires |")


def test_edge_with_wrong_field_count_raises_bad_line() -> None:
    with pytest.raises(BadLine):
        parse_edge("a | b")


def test_edge_related_to_is_stored_as_related() -> None:
    edge = parse_edge("Mitochondrion | related to | Cells")

    assert edge["relation"] == "related"


def test_edge_other_relation_alias_raises_bad_line() -> None:
    with pytest.raises(BadLine):
        parse_edge("Mitochondrion | is part of | Cells")


def test_mentioned_body_yields_name() -> None:
    assert parse_mentioned("Lamarck") == {"kind": "mentioned", "name": "Lamarck"}


def test_mentioned_with_wrong_field_count_raises_bad_line() -> None:
    with pytest.raises(BadLine):
        parse_mentioned("a | b")


def test_module_imports_nothing_from_kata_core() -> None:
    source = inspect.getsource(scan_lines)
    imported: list[str] = []
    for node in ast.walk(ast.parse(source)):
        if isinstance(node, ast.Import):
            imported.extend(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom):
            imported.append(node.module or "")

    assert not [name for name in imported if name.startswith("kata_core")]
