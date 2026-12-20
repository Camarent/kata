"""Study transcript routes: paste a transcript, read its offers, accept or dismiss an offer.

The user is the token's user; no route takes a user id.
"""

from __future__ import annotations

from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from kata_core.api.deps import Conn, current_user
from kata_core.auth.service import UserContext
from kata_core.config import ConfigError
from kata_core.study.transcripts import (
    Offer,
    TRANSCRIPT_STATUS_PENDING,
    TranscriptTooLong,
    accept_offer,
    dismiss_offer,
    queue_transcript,
    read_offers,
)

router = APIRouter(prefix="/v1/study/transcripts")

Caller = Annotated[UserContext, Depends(current_user)]


class TranscriptIn(BaseModel):
    text: str = Field(min_length=1)


class TranscriptQueuedOut(BaseModel):
    job_id: int
    status: Literal["pending"]


class OfferOut(BaseModel):
    offer_id: int
    transcript_id: int
    concept_id: int | None
    concept_name: str
    why: str
    status: str


class OffersOut(BaseModel):
    job_id: int
    status: str
    offers: list[OfferOut]


def _offer_out(offer: Offer) -> OfferOut:
    return OfferOut(
        offer_id=offer.offer_id,
        transcript_id=offer.transcript_id,
        concept_id=offer.concept_id,
        concept_name=offer.concept_name,
        why=offer.why,
        status=offer.status,
    )


@router.post(
    "",
    status_code=202,
    responses={
        413: {"description": "transcript is longer than [study].transcript_max_chars"},
    },
)
def post_transcript(body: TranscriptIn, ctx: Caller, conn: Conn) -> TranscriptQueuedOut:
    """Store the pasted transcript and queue the tutor ask that offers its concepts."""
    try:
        job_id = queue_transcript(conn, ctx.user_id, body.text)
    except TranscriptTooLong as err:
        raise HTTPException(status_code=413, detail=str(err)) from err
    except (ValueError, ConfigError) as err:
        raise HTTPException(status_code=422, detail=str(err)) from err
    return TranscriptQueuedOut(job_id=job_id, status=TRANSCRIPT_STATUS_PENDING)


@router.get(
    "/{job_id}",
    responses={404: {"description": "no transcript ask with this id for the caller"}},
)
def get_offers(job_id: int, ctx: Caller, conn: Conn) -> OffersOut:
    """Return the ask status and, once answered, the offers of its transcript."""
    found = read_offers(conn, job_id, ctx.user_id)
    if found is None:
        raise HTTPException(status_code=404, detail=f"no transcript ask {job_id}")
    status, offers = found
    return OffersOut(
        job_id=job_id,
        status=status,
        offers=[_offer_out(offer) for offer in offers],
    )


@router.post(
    "/offers/{offer_id}/accept",
    responses={404: {"description": "no open offer with this id for the caller"}},
)
def accept(offer_id: int, ctx: Caller, conn: Conn) -> OfferOut:
    """Accept an open offer. A matched concept moves to learning, never lower."""
    offer = accept_offer(conn, ctx.user_id, offer_id)
    if offer is None:
        raise HTTPException(status_code=404, detail=f"no open offer {offer_id}")
    return _offer_out(offer)


@router.post(
    "/offers/{offer_id}/dismiss",
    responses={404: {"description": "no open offer with this id for the caller"}},
)
def dismiss(offer_id: int, ctx: Caller, conn: Conn) -> OfferOut:
    """Dismiss an open offer."""
    offer = dismiss_offer(conn, ctx.user_id, offer_id)
    if offer is None:
        raise HTTPException(status_code=404, detail=f"no open offer {offer_id}")
    return _offer_out(offer)
