"""Connection anchors: ranking, hop limit, and known-state filtering (pure, no store)."""

from __future__ import annotations

import pytest

from kata_core.study.connections import Edge, KnownState, anchors


def _known(concept: str, state: str = "built", confidence: float = 0.9) -> KnownState:
    return KnownState(concept=concept, state=state, confidence=confidence)


def test_rank_by_kind_puts_requires_before_related() -> None:
    edges = [
        Edge(source="target", target="related_one", kind="related"),
        Edge(source="target", target="required_one", kind="requires"),
    ]
    known = [_known("related_one"), _known("required_one")]

    assert anchors("target", edges, known) == ["required_one", "related_one"]


def test_rank_by_kind_order_is_requires_part_of_example_of_related() -> None:
    kinds = ["related", "example_of", "part_of", "requires"]
    edges = [Edge(source="target", target=f"c_{kind}", kind=kind) for kind in kinds]
    known = [_known(f"c_{kind}") for kind in kinds]

    assert anchors("target", edges, known) == ["c_requires", "c_part_of"]


def test_rank_by_confidence_within_same_kind() -> None:
    edges = [
        Edge(source="target", target="low", kind="part_of"),
        Edge(source="target", target="high", kind="part_of"),
    ]
    known = [_known("low", confidence=0.4), _known("high", confidence=0.95)]

    assert anchors("target", edges, known) == ["high", "low"]


def test_hop_limit_drops_concepts_three_edges_away() -> None:
    edges = [
        Edge(source="target", target="one", kind="requires"),
        Edge(source="one", target="two", kind="requires"),
        Edge(source="two", target="three", kind="requires"),
    ]
    known = [_known("one"), _known("two"), _known("three")]

    assert anchors("target", edges, known) == ["one", "two"]


def test_two_edge_neighbour_is_reachable_and_limit_is_two() -> None:
    edges = [
        Edge(source="a", target="target", kind="requires"),
        Edge(source="b", target="a", kind="requires"),
        Edge(source="c", target="target", kind="related"),
    ]
    known = [_known("a"), _known("b"), _known("c")]

    result = anchors("target", edges, known)

    assert len(result) == 2
    assert result == ["a", "b"]


def test_learning_concepts_are_excluded() -> None:
    edges = [
        Edge(source="target", target="learning_one", kind="requires"),
        Edge(source="target", target="built_one", kind="related"),
    ]
    known = [_known("learning_one", state="learning"), _known("built_one")]

    assert anchors("target", edges, known) == ["built_one"]


def test_empty_result_when_no_known_neighbour() -> None:
    edges = [Edge(source="target", target="stranger", kind="requires")]
    known = [_known("unrelated")]

    assert anchors("target", edges, known) == []


def test_unknown_edge_kind_raises() -> None:
    edges = [Edge(source="target", target="x", kind="mystery")]

    with pytest.raises(ValueError, match="unknown edge kind"):
        anchors("target", edges, [_known("x")])
