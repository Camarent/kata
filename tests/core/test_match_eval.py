"""Match judge and embedder scoring: fixture coverage and validity, and the scores on a tiny set."""

from __future__ import annotations

from collections import Counter
from pathlib import Path

import pytest
from kata_core.graph.match_eval import (
    ANSWER_KINDS,
    UNRELATED,
    LabelledPair,
    Score,
    Side,
    embedder_candidates,
    embedder_recall_at_k,
    load_pairs,
    score_judge,
)
from kata_core.retrieval.embedder import FakeEmbedder

FIXTURE = Path(__file__).resolve().parents[2] / "tests" / "fixtures" / "match_pairs.jsonl"


def _side(name: str, description: str = "") -> Side:
    return Side(name=name, description=description, quote="")


class FakeJudge:
    """Canned predicted label per first-side name (None for a reply with no answer line).
    An unknown name fails the test loudly."""

    def __init__(self, labels: dict[str, str | None]) -> None:
        self._labels = labels

    def __call__(self, first: Side, second: Side) -> str | None:
        return self._labels[first.name]


def test_fixture_has_at_least_eight_pairs_per_answer_kind() -> None:
    counts = Counter(pair.label for pair in load_pairs(FIXTURE))

    for label in ANSWER_KINDS:
        assert counts[label] >= 8, label


def test_fixture_has_docker_as_example_of_container_virtualization() -> None:
    pairs = load_pairs(FIXTURE)

    docker = [
        pair
        for pair in pairs
        if pair.first.name == "Docker" and pair.second.name == "Container virtualization"
    ]
    assert [(pair.label, pair.direction) for pair in docker] == [("example_of", "a_to_b")]


def test_fixture_pairs_all_have_a_valid_answer_kind() -> None:
    pairs = load_pairs(FIXTURE)

    assert {pair.label for pair in pairs} == set(ANSWER_KINDS)


def test_load_rejects_an_unknown_answer_kind(tmp_path: Path) -> None:
    fixture = tmp_path / "pairs.jsonl"
    fixture.write_text(
        '{"first": {"name": "a", "description": "", "quote": ""}, '
        '"second": {"name": "b", "description": "", "quote": ""}, '
        '"label": "unrelated", "direction": null}\n',
        encoding="utf-8",
    )

    with pytest.raises(ValueError, match="label 'unrelated' is not one of"):
        load_pairs(fixture)


def test_load_rejects_a_directed_label_without_direction(tmp_path: Path) -> None:
    fixture = tmp_path / "pairs.jsonl"
    fixture.write_text(
        '{"first": {"name": "a", "description": "", "quote": ""}, '
        '"second": {"name": "b", "description": "", "quote": ""}, '
        '"label": "part_of", "direction": null}\n',
        encoding="utf-8",
    )

    with pytest.raises(ValueError, match="part_of needs a direction"):
        load_pairs(fixture)


def test_score_judge_gives_precision_and_recall_per_label() -> None:
    pairs = [
        LabelledPair(_side("s1"), _side("t1"), "same", None),
        LabelledPair(_side("s2"), _side("t2"), "same", None),
        LabelledPair(_side("r1"), _side("u1"), "related", None),
        LabelledPair(_side("n1"), _side("v1"), UNRELATED, None),
        LabelledPair(_side("e1"), _side("w1"), "example_of", "a_to_b"),
    ]
    judge = FakeJudge({"s1": "same", "s2": "related", "r1": "related", "n1": "new", "e1": None})

    report = score_judge(pairs, judge)

    assert report.per_label["same"] == Score(precision=1.0, recall=0.5)
    assert report.per_label["related"] == Score(precision=0.5, recall=1.0)
    assert report.per_label[UNRELATED] == Score(precision=1.0, recall=1.0)
    assert report.per_label["example_of"] == Score(precision=0.0, recall=0.0)
    assert report.bad_replies == 1


def test_recall_at_k_is_one_when_each_related_pair_has_identical_sides() -> None:
    pairs = [
        LabelledPair(_side("alpha"), _side("alpha"), "same", None),
        LabelledPair(_side("beta"), _side("beta"), "related", None),
        LabelledPair(_side("delta"), _side("delta"), UNRELATED, None),
    ]

    assert embedder_recall_at_k(pairs, FakeEmbedder(dimensions=64), k=1) == 1.0


def test_recall_at_k_counts_a_partner_inside_a_wide_k() -> None:
    pairs = [
        LabelledPair(_side("alpha"), _side("alpha"), "same", None),
        LabelledPair(_side("beta"), _side("gamma"), "related", None),
        LabelledPair(_side("delta"), _side("epsilon"), "example_of", "a_to_b"),
    ]

    assert embedder_recall_at_k(pairs, FakeEmbedder(dimensions=64), k=len(pairs)) == 1.0


def test_candidates_list_each_related_pair_with_its_own_partner_nearest_first() -> None:
    pairs = [
        LabelledPair(_side("alpha"), _side("alpha"), "same", None),
        LabelledPair(_side("beta"), _side("beta"), "related", None),
        LabelledPair(_side("delta"), _side("delta"), UNRELATED, None),
    ]

    candidates = embedder_candidates(pairs, FakeEmbedder(dimensions=64), k=2)

    assert [entry.pair_index for entry in candidates] == [0, 1]
    assert [entry.ranked[0] for entry in candidates] == [0, 1]
    assert all(len(entry.ranked) == 2 for entry in candidates)


def test_recall_at_k_rejects_k_below_one() -> None:
    with pytest.raises(ValueError, match="k must be at least 1"):
        embedder_recall_at_k([], FakeEmbedder(dimensions=8), k=0)
