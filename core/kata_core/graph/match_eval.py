"""Score a match judge and an embedder on a labelled set of concept pairs.

Pure apart from reading the fixture in load_pairs. The judge and the embedder are passed in: a test
runs them with fakes, scripts/match_eval.py runs them with the real ones. A judge is a callable that
takes the two sides of a pair and returns the predicted answer label, or None when the reply has no
usable answer line (the script parses the reply with the worker's reply parser, so core does not
import kata_worker). The label names are the ones the worker's reply parser accepts.
"""

from __future__ import annotations

import json
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from kata_core.retrieval.embedder import Embedder, cosine

ANSWER_KINDS: tuple[str, ...] = ("same", "example_of", "part_of", "requires", "related", "new")
DIRECTED: tuple[str, ...] = ("example_of", "part_of", "requires")
DIRECTIONS: tuple[str, ...] = ("a_to_b", "b_to_a")
# The label of an unrelated pair: the reply parser's name for it.
UNRELATED = "new"


@dataclass(frozen=True, slots=True)
class Side:
    """One concept as the judge sees it: its name, its description and the source quote."""

    name: str
    description: str
    quote: str


@dataclass(frozen=True, slots=True)
class LabelledPair:
    """A pair with its expected answer: the label, and the direction when the label is directed."""

    first: Side
    second: Side
    label: str
    direction: str | None


@dataclass(frozen=True, slots=True)
class Score:
    """Precision: share of the judge's answers of this label that are right. Recall: share of the
    pairs with this label that the judge got right. A ratio with no denominator is 0.0."""

    precision: float
    recall: float


@dataclass(frozen=True, slots=True)
class JudgeReport:
    """Score per label, and the count of pairs whose reply had no usable answer line."""

    per_label: Mapping[str, Score]
    bad_replies: int


JudgeFn = Callable[[Side, Side], str | None]


def _side(obj: Mapping[str, Any], where: str) -> Side:
    try:
        return Side(name=obj["name"], description=obj["description"], quote=obj["quote"])
    except (KeyError, TypeError) as err:
        raise ValueError(f"{where}: a side needs name, description and quote") from err


def _pair(obj: Mapping[str, Any], where: str) -> LabelledPair:
    label = obj.get("label")
    if not isinstance(label, str) or label not in ANSWER_KINDS:
        raise ValueError(f"{where}: label {label!r} is not one of {', '.join(ANSWER_KINDS)}")
    direction = obj.get("direction")
    if label in DIRECTED:
        if direction not in DIRECTIONS:
            raise ValueError(f"{where}: {label} needs a direction, one of {', '.join(DIRECTIONS)}")
    elif direction is not None:
        raise ValueError(f"{where}: {label} takes no direction, got {direction!r}")
    return LabelledPair(
        first=_side(obj["first"], where),
        second=_side(obj["second"], where),
        label=label,
        direction=direction,
    )


def load_pairs(path: Path) -> list[LabelledPair]:
    """Read the fixture: one JSON object per non-blank line. Raises ValueError naming the line
    when a pair has an unknown label or a direction that does not fit its label."""
    pairs: list[LabelledPair] = []
    for number, raw in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
        if not raw.strip():
            continue
        where = f"{path}:{number}"
        try:
            obj = json.loads(raw)
        except json.JSONDecodeError as err:
            raise ValueError(f"{where}: not JSON ({err.msg})") from err
        pairs.append(_pair(obj, where))
    return pairs


def _ratio(part: int, whole: int) -> float:
    return part / whole if whole else 0.0


def score_judge(pairs: Sequence[LabelledPair], judge: JudgeFn) -> JudgeReport:
    """Ask the judge about every pair and score each label by precision and recall."""
    predicted_count = dict.fromkeys(ANSWER_KINDS, 0)
    actual_count = dict.fromkeys(ANSWER_KINDS, 0)
    correct = dict.fromkeys(ANSWER_KINDS, 0)
    bad_replies = 0
    for pair in pairs:
        actual_count[pair.label] += 1
        predicted = judge(pair.first, pair.second)
        if predicted is None:
            bad_replies += 1
            continue
        predicted_count[predicted] += 1
        if predicted == pair.label:
            correct[pair.label] += 1
    per_label = {
        label: Score(
            precision=_ratio(correct[label], predicted_count[label]),
            recall=_ratio(correct[label], actual_count[label]),
        )
        for label in ANSWER_KINDS
    }
    return JudgeReport(per_label=per_label, bad_replies=bad_replies)


def _text(side: Side) -> str:
    return f"{side.name}. {side.description}"


@dataclass(frozen=True, slots=True)
class Candidates:
    """The embedder's candidate list for one related pair: the index of the pair and the indices
    of the k nearest second sides to its first side, nearest first. Indices refer to the pairs."""

    pair_index: int
    ranked: tuple[int, ...]


def embedder_candidates(
    pairs: Sequence[LabelledPair], embedder: Embedder, k: int
) -> list[Candidates]:
    """Candidate list per related pair (every label but UNRELATED). The candidates are the second
    sides of all pairs, so a pair can find its own partner among them."""
    if k < 1:
        raise ValueError(f"k must be at least 1, got {k}")
    related = [(index, pair) for index, pair in enumerate(pairs) if pair.label != UNRELATED]
    if not related:
        return []
    candidates = embedder.embed([_text(pair.second) for pair in pairs])
    queries = embedder.embed([_text(pair.first) for _, pair in related])
    lists: list[Candidates] = []
    for (index, _), query in zip(related, queries, strict=True):
        ranked = sorted(
            range(len(candidates)),
            key=lambda j: cosine(query, candidates[j]),
            reverse=True,
        )
        lists.append(Candidates(pair_index=index, ranked=tuple(ranked[:k])))
    return lists


def embedder_recall_at_k(pairs: Sequence[LabelledPair], embedder: Embedder, k: int) -> float:
    """Share of related pairs (every label but UNRELATED) whose second side is among the k nearest
    second sides to the first side, per embedder_candidates."""
    lists = embedder_candidates(pairs, embedder, k)
    if not lists:
        return 0.0
    hits = sum(1 for entry in lists if entry.pair_index in entry.ranked)
    return hits / len(lists)
