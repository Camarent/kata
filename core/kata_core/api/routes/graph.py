"""Graph routes: the topic tree, one concept and one page of the knowledge graph. Read only.

The user id always comes from `current_user`; no request field names a user. A concept with no
visible points is still a concept, but an unknown concept id is a 404.
"""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel

from kata_core.api.deps import Conn, current_user
from kata_core.auth.service import UserContext
from kata_core.graph.reads import concept_detail, page_view, topic_tree

router = APIRouter(prefix="/v1/graph")

Caller = Annotated[UserContext, Depends(current_user)]


class GraphConceptRefOut(BaseModel):
    """A concept as a topic or page lists it: id, name and trust."""

    id: int
    name: str
    trust: str


class GraphTopicOut(BaseModel):
    """A topic with the concepts it lists for the caller and its child topics."""

    id: int
    name: str
    concepts: list[GraphConceptRefOut]
    children: list[GraphTopicOut]


class GraphPointOut(BaseModel):
    """A point the caller may see; `claim_source` is set for a claim point."""

    id: int
    question: str
    answer: str
    quote: str
    priority: str
    qtype: str
    claim_source: str | None
    trust: str
    private: bool


class GraphContextOut(BaseModel):
    """A context passage of a concept."""

    id: int
    text: str


class GraphEdgeOut(BaseModel):
    """An edge from or to a concept: direction is `out` or `in`, name is the other concept's name."""

    direction: str
    kind: str
    concept_id: int
    name: str


class GraphConceptOut(BaseModel):
    """One canonical concept with the caller's visible points, contexts and edges."""

    id: int
    name: str
    trust: str
    points: list[GraphPointOut]
    contexts: list[GraphContextOut]
    edges: list[GraphEdgeOut]


class GraphPageContextOut(BaseModel):
    """A context of a page, with the concept and topic it resolved to when known."""

    id: int
    text: str
    concept_id: int | None
    topic_id: int | None


class GraphMentionOut(BaseModel):
    """A mention the caller's own scan made on the page; `concept_id` is null when unresolved."""

    id: int
    name: str
    concept_id: int | None


class GraphPageOut(BaseModel):
    """What one page holds for the caller: concepts, points, contexts and mentions."""

    page_key: str
    concepts: list[GraphConceptRefOut]
    points: list[GraphPointOut]
    contexts: list[GraphPageContextOut]
    mentions: list[GraphMentionOut]


GraphTopicOut.model_rebuild()


@router.get("/topics", response_model=list[GraphTopicOut])
def get_graph_topics(ctx: Caller, conn: Conn) -> list[dict[str, Any]]:
    """The topic tree with the concepts each topic lists for the caller."""
    return topic_tree(conn, ctx.user_id)


@router.get(
    "/concepts/{concept_id}",
    response_model=GraphConceptOut,
    responses={404: {"description": "concept not found"}},
)
def get_graph_concept(concept_id: int, ctx: Caller, conn: Conn) -> dict[str, Any]:
    """One concept with the caller's visible points, contexts and edges. 404 when no concept has the id."""
    detail = concept_detail(conn, ctx.user_id, concept_id)
    if detail is None:
        raise HTTPException(status_code=404, detail="concept not found")
    return detail


@router.get("/pages", response_model=GraphPageOut)
def get_graph_page(ctx: Caller, conn: Conn, page_key: Annotated[str, Query()]) -> dict[str, Any]:
    """What one page holds for the caller. `page_key` is required; a missing one is a 422."""
    return page_view(conn, ctx.user_id, page_key)
