"""Lesson outline from the concepts of a goal (F14): pure functions, no database, no clock, no model.

Known concepts are left out. Each concept comes after every outline concept it requires, directly or
through a chain of outline concepts; pairs that name a concept outside the outline are ignored. Among
the concepts free to come next, one of the topic of the last concept goes first, then the lower id.
A requires cycle ends: the concept with the fewest unplaced requirements goes next, then the lower id.
A lesson is a run of the outline with one topic and at most `LESSON_MAX_CONCEPTS` concepts.
"""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from dataclasses import dataclass

LESSON_MAX_CONCEPTS = 3
LESSON_TITLE_MAX_CHARS = 120


@dataclass(frozen=True, slots=True)
class OutlineConcept:
    id: str
    label: str
    topic_id: str
    state: str


@dataclass(frozen=True, slots=True)
class OutlineLesson:
    title: str
    concept_ids: tuple[str, ...]


def build_outline(
    concepts: Sequence[OutlineConcept], requires: Iterable[tuple[str, str]]
) -> list[OutlineLesson]:
    """Lessons for every concept not known, in outline order; `requires` holds (concept id, required id)."""
    open_concepts = {c.id: c for c in concepts if c.state != "known"}
    prereqs: dict[str, set[str]] = {cid: set() for cid in open_concepts}
    for cid, required in requires:
        if cid in open_concepts and required in open_concepts:
            prereqs[cid].add(required)
    order = _order(open_concepts, prereqs)
    return _lessons(order, open_concepts)


def _order(open_concepts: dict[str, OutlineConcept], prereqs: dict[str, set[str]]) -> list[str]:
    order: list[str] = []
    placed: set[str] = set()
    last_topic: str | None = None
    while len(placed) < len(open_concepts):
        remaining = [cid for cid in open_concepts if cid not in placed]
        ready = [cid for cid in remaining if prereqs[cid] <= placed]
        if not ready:
            fewest = min(len(prereqs[cid] - placed) for cid in remaining)
            ready = [cid for cid in remaining if len(prereqs[cid] - placed) == fewest]
        same_topic = [cid for cid in ready if open_concepts[cid].topic_id == last_topic]
        next_id = min(same_topic or ready)
        order.append(next_id)
        placed.add(next_id)
        last_topic = open_concepts[next_id].topic_id
    return order


def _lessons(order: list[str], open_concepts: dict[str, OutlineConcept]) -> list[OutlineLesson]:
    lessons: list[OutlineLesson] = []
    run: list[OutlineConcept] = []
    for cid in order:
        concept = open_concepts[cid]
        starts_new = (
            not run or run[0].topic_id != concept.topic_id or len(run) == LESSON_MAX_CONCEPTS
        )
        if starts_new and run:
            lessons.append(_lesson(run))
            run = []
        run.append(concept)
    if run:
        lessons.append(_lesson(run))
    return lessons


def _lesson(run: list[OutlineConcept]) -> OutlineLesson:
    title = ", ".join(c.label for c in run)[:LESSON_TITLE_MAX_CHARS]
    return OutlineLesson(title=title, concept_ids=tuple(c.id for c in run))
