"""Scan routes: the caller's cached page classification and remembered Which-one choices.

The user id always comes from `current_user`, never from the body or the query.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Annotated, Any

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field

from kata_core.api.deps import Conn, current_user
from kata_core.auth.service import UserContext
from kata_core.scan.classify import match_candidates
from kata_core.scan.extract import remembered_concepts_by_block
from kata_core.storage.concepts import concept_topic_id, concept_visible
from kata_core.storage.page_scan import get_classification, remember_choice
from kata_core.storage.taxonomy import list_visible_topics, topic_area_id, topic_visible

router = APIRouter(prefix="/scan")

Caller = Annotated[UserContext, Depends(current_user)]


class CandidateOut(BaseModel):
    topic_id: int
    area: str
    topic: str


class ClassificationOut(BaseModel):
    area_id: int
    topic_id: int
    area: str
    topic: str
    candidates: list[CandidateOut]


class ChoiceIn(BaseModel):
    topic_id: int
    word: str = Field(min_length=1, max_length=200)
    concept_id: int


class PageAlsoKnownAsOut(BaseModel):
    merge_id: int
    label: str


class PageConceptOut(BaseModel):
    concept_id: int
    word: str
    label: str
    definition: str
    state: str
    also_known_as: list[PageAlsoKnownAsOut]


class PageBlockOut(BaseModel):
    block_hash: str
    concepts: list[PageConceptOut]


class PageMarksOut(BaseModel):
    area_id: int
    topic_id: int
    area: str
    topic: str
    blocks: list[PageBlockOut]


@dataclass(frozen=True, slots=True)
class _PageTopic:
    """The cached topic of a page, with the caller's visible topics and the cached candidate labels."""

    topic_id: int
    area_id: int
    area: str
    label: str
    visible: list[tuple[int, str, str, bool]]
    raw_candidates: list[dict[str, str]]


def _page_topic_or_404(conn: psycopg.Connection[Any], user_id: int, page_key: str) -> _PageTopic:
    """Return the page's cached topic. 404 when the caller has no classification for the page, or the
    cached topic is not visible to the caller."""
    cached = get_classification(conn, user_id, page_key)
    if cached is None:
        raise HTTPException(status_code=404, detail="classification not found")
    topic_id, raw_candidates = cached
    visible = list_visible_topics(conn, user_id)
    by_id = {vid: (area, label) for vid, area, label, _ in visible}
    area_id = topic_area_id(conn, topic_id)
    if topic_id not in by_id or area_id is None:
        raise HTTPException(status_code=404, detail="classification not found")
    area, label = by_id[topic_id]
    return _PageTopic(topic_id, area_id, area, label, visible, raw_candidates)


@router.get(
    "/classification",
    response_model=ClassificationOut,
    responses={
        404: {"description": "no cached classification for the page, or its topic not visible"}
    },
)
def get_page_classification(page_key: str, ctx: Caller, conn: Conn) -> ClassificationOut:
    """The caller's cached classification of a page. 404 when the caller has none for it.

    Cached candidates are matched against the caller's visible topics; a candidate with no visible topic is dropped.
    """
    page = _page_topic_or_404(conn, ctx.user_id, page_key)
    candidates = [
        CandidateOut(topic_id=match_id, area=match_area, topic=match_topic)
        for match_id, match_area, match_topic in match_candidates(page.visible, page.raw_candidates)
    ]
    return ClassificationOut(
        area_id=page.area_id,
        topic_id=page.topic_id,
        area=page.area,
        topic=page.label,
        candidates=candidates,
    )


@router.get(
    "/marks",
    response_model=PageMarksOut,
    responses={
        404: {"description": "no cached classification for the page, or its topic not visible"}
    },
)
def get_page_marks(page_key: str, ctx: Caller, conn: Conn) -> PageMarksOut:
    """The caller's stored marks of a page: each remembered block with its remembered concepts,
    built as a rescan builds them. Ignored concepts are left out. Writes nothing and queues no job.

    404 when the caller has no classification for the page, or its topic is not visible.
    """
    page = _page_topic_or_404(conn, ctx.user_id, page_key)
    by_block = remembered_concepts_by_block(conn, ctx.user_id, page_key)
    blocks = [
        PageBlockOut(
            block_hash=block_hash,
            concepts=[_page_concept(entry) for entry in entries],
        )
        for block_hash, entries in by_block.items()
    ]
    return PageMarksOut(
        area_id=page.area_id,
        topic_id=page.topic_id,
        area=page.area,
        topic=page.label,
        blocks=blocks,
    )


def _page_concept(entry: dict[str, Any]) -> PageConceptOut:
    """Map one rescan output concept to its marks shape."""
    return PageConceptOut(
        concept_id=entry["conceptId"],
        word=entry["word"],
        label=entry["label"],
        definition=entry["definition"],
        state=entry["state"],
        also_known_as=[
            PageAlsoKnownAsOut(merge_id=merge["mergeId"], label=merge["label"])
            for merge in entry["alsoKnownAs"]
        ],
    )


@router.post(
    "/choice",
    status_code=204,
    responses={
        404: {"description": "topic or concept not visible to the caller"},
        422: {"description": "concept belongs to another topic"},
    },
)
def post_choice(body: ChoiceIn, ctx: Caller, conn: Conn) -> Response:
    """Remember the concept the caller picked for a word in a visible topic.

    404 when the topic or concept is not visible to the caller; 422 when the concept belongs to another topic.
    """
    if not topic_visible(conn, ctx.user_id, body.topic_id):
        raise HTTPException(status_code=404, detail="topic not found")
    if not concept_visible(conn, ctx.user_id, body.concept_id):
        raise HTTPException(status_code=404, detail="concept not found")
    if concept_topic_id(conn, body.concept_id) != body.topic_id:
        raise HTTPException(status_code=422, detail="concept is not in this topic")
    remember_choice(conn, ctx.user_id, body.topic_id, body.word, body.concept_id)
    return Response(status_code=204)
