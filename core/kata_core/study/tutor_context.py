"""Context of one free-text tutor turn: what the page holds and what the learner already knows.

`gather_tutor_context` reads for one user only: the concepts and points of the page the turn is on,
the known concepts near them, and the latest wrong answers on those concepts. Each list is capped;
the rest is only counted. `build_assistant_prompt` names what this returns.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Any

import psycopg

from kata_core.graph.reads import concept_detail, page_view
from kata_core.quiz.page_quiz import page_key_of
from kata_core.storage.lower_questions import concept_record
from kata_core.study.answers import WRONG_VERDICT
from kata_core.study.explain_back import anchor_names
from kata_core.study.known import KNOWN_STATE, known_for_user

PAGE_CONCEPT_LIMIT = 8
NEARBY_LIMIT = 8
MISTAKE_LIMIT = 5
POINT_LIMIT = 8
CHECK_CONCEPT_LIMIT = 8


@dataclass(frozen=True, slots=True)
class Mistake:
    """One wrong answer the learner gave on a concept: the question asked and the answer given."""

    concept: str
    asked: str
    answer: str


@dataclass(frozen=True, slots=True)
class TutorContext:
    """What a tutor turn may name. Lists hold at most their limit; `*_more` counts the rest.

    `page_concepts` are page concept names. `nearby` are known concept names near the page or the
    turn's concept. `mistakes` are newest first. `points` are (question, answer) of the page, core
    points first.
    """

    page_concepts: tuple[str, ...]
    page_concepts_more: int
    nearby: tuple[str, ...]
    mistakes: tuple[Mistake, ...]
    points: tuple[tuple[str, str], ...]
    points_more: int
    # (concept id, name) the tutor may pick a check question on: the turn's concept, then the page.
    check_concepts: tuple[tuple[int, str], ...] = ()


def gather_tutor_context(
    conn: psycopg.Connection[Any], user_id: int, page_url: str, concept_id: int | None
) -> TutorContext:
    """Return the tutor context of a turn on `page_url` about `concept_id` (None: no concept).

    The page is keyed by `page_key_of(page_url)`, the key the scan files it under: the URL without
    its fragment, trailing slash kept. A fragment never reaches the page lookup. A
    blank `page_url` has no page. Raises LookupError when `concept_id` is not visible to `user_id`.
    """
    detail: dict[str, Any] | None = None
    if concept_id is not None:
        detail = concept_detail(conn, user_id, concept_id)
        if detail is None:
            raise LookupError(f"concept {concept_id} is not visible to user {user_id}")
    page: dict[str, Any] = {"concepts": [], "points": []}
    if page_url.strip():
        page = page_view(conn, user_id, page_key_of(page_url))
    page_ids = [int(concept["id"]) for concept in page["concepts"]]
    known_ids = {k.concept_id for k in known_for_user(conn, user_id) if k.state == KNOWN_STATE}
    known_page_names = [
        str(concept["name"]) for concept in page["concepts"] if int(concept["id"]) in known_ids
    ]
    nearby = _nearby_names(conn, user_id, detail, known_page_names, page_ids)
    mistake_ids = page_ids if concept_id is None else [*page_ids, concept_id]
    mistakes = _recent_mistakes(conn, user_id, mistake_ids)
    points = [(str(point["question"]), str(point["answer"])) for point in page["points"]]
    names = [str(concept["name"]) for concept in page["concepts"]]
    return TutorContext(
        page_concepts=tuple(names[:PAGE_CONCEPT_LIMIT]),
        page_concepts_more=max(0, len(names) - PAGE_CONCEPT_LIMIT),
        nearby=tuple(nearby),
        mistakes=mistakes,
        points=tuple(points[:POINT_LIMIT]),
        points_more=max(0, len(points) - POINT_LIMIT),
        check_concepts=_check_concepts(detail, page["concepts"]),
    )


def _check_concepts(
    detail: dict[str, Any] | None, page_concepts: list[dict[str, Any]]
) -> tuple[tuple[int, str], ...]:
    """The turn's concept, then the page concepts, each id once, at most CHECK_CONCEPT_LIMIT."""
    pairs: dict[int, str] = {}
    if detail is not None:
        pairs[int(detail["id"])] = str(detail["name"])
    for concept in page_concepts:
        pairs.setdefault(int(concept["id"]), str(concept["name"]))
    return tuple(list(pairs.items())[:CHECK_CONCEPT_LIMIT])


def _nearby_names(
    conn: psycopg.Connection[Any],
    user_id: int,
    detail: dict[str, Any] | None,
    known_page_names: list[str],
    page_ids: list[int],
) -> list[str]:
    """Known concept names near the turn's concept and the page, each once, at most NEARBY_LIMIT."""
    names: list[str] = []
    if detail is not None:
        names.extend(anchor_names(conn, user_id, detail))
    names.extend(known_page_names)
    for page_concept_id in page_ids:
        page_detail = concept_detail(conn, user_id, page_concept_id)
        if page_detail is not None:
            names.extend(anchor_names(conn, user_id, page_detail))
    return list(dict.fromkeys(names))[:NEARBY_LIMIT]


def _recent_mistakes(
    conn: psycopg.Connection[Any], user_id: int, concept_ids: list[int]
) -> tuple[Mistake, ...]:
    """The newest wrong answers with a question on `concept_ids`, at most MISTAKE_LIMIT.

    A merged concept shares its canonical record, so an evidence row seen once is counted once.
    """
    found: list[tuple[datetime, int, Mistake]] = []
    seen: set[int] = set()
    for concept_id in dict.fromkeys(concept_ids):
        record = concept_record(conn, user_id, concept_id)
        for row in record.evidence:
            if row.id in seen or row.outcome != WRONG_VERDICT or not row.asked.strip():
                continue
            seen.add(row.id)
            found.append((row.time, row.id, Mistake(record.label, row.asked, row.answer)))
    found.sort(key=lambda item: (item[0], item[1]), reverse=True)
    return tuple(item[2] for item in found[:MISTAKE_LIMIT])
