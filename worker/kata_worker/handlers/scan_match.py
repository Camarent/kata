"""Job kind `scan.match`: match one scanned concept against its nearest vector candidates.

The payload carries `{"concept_id": n}`. The handler refreshes the concept's vector, skips the
model when the name table already resolves the name to another concept, else judges each of the
k nearest candidates with one routed call of task class `scan_match` and applies the answer.
Pairs already decided or queued are skipped, so a rescan changes nothing; a model failure leaves
the pair undecided, not merged. The database steps run on the worker's own connection from the
shared config (`[database]`), the same one the core uses.
"""

from __future__ import annotations

import json
import logging
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Protocol

import psycopg
from kata_core.graph.concept_vectors import nearest, refresh_vector
from kata_core.graph.match_apply import apply_answer, lookup_name
from kata_core.graph.merges import canonical_of
from kata_core.graph.normalise import norm
from kata_core.retrieval.embedder import Embedder, load_embedder
from kata_core.storage.provision import connect

from kata_worker.config import worker_config
from kata_worker.core_client import CoreError
from kata_worker.match_lines import parse_match
from kata_worker.match_prompt import (
    MATCH_SYSTEM_PROMPT,
    PROMPT_VERSION,
    MatchSide,
    build_match_prompt,
)
from kata_worker.providers.base import failure_detail, reason_code

if TYPE_CHECKING:
    from kata_worker.core_client import CoreClient, Job
    from kata_worker.providers.router import Router

KIND = "scan.match"
MATCH_CLASS = "scan_match"
# The judge's confidence words as the numeric confidence apply_answer takes:
# high applies now, low queues.
CONFIDENCES = {"high": 1.0, "low": 0.0}
NEW = "new"

log = logging.getLogger(__name__)


@dataclass(frozen=True, slots=True)
class Judged:
    """One judge reply and the engine that answered it."""

    reply: str
    engine: str


class Judge(Protocol):
    """One judge call per pair: both sides in, the reply text and engine out."""

    def __call__(self, first: MatchSide, second: MatchSide) -> Judged: ...


@dataclass(frozen=True, slots=True)
class MatchRun:
    """What one `run_match` call did: the nearest candidate ids it judged, in rank order, and counts."""

    candidates: tuple[int, ...]
    counts: dict[str, Any]


def run_match(
    conn: psycopg.Connection[Any],
    embedder: Embedder,
    judge: Judge,
    concept_id: int,
    k: int,
    prompt_version: str,
) -> MatchRun:
    """Match `concept_id` against its k nearest candidates; return the candidate ids and the counts.

    A name-table hit (the concept's name now resolves to a concept other than `concept_id`, as after
    a merge) skips the model and returns no candidates. A pair with an existing match question or the
    same canonical concept is skipped. A judge failure or a reply with no answer line leaves the pair
    undecided.
    """
    with conn.transaction():
        refresh_vector(conn, embedder, concept_id)
        canonical = canonical_of(conn, "concept", concept_id)
        hit = lookup_name(conn, norm(_name(conn, concept_id)))
        name_hit = hit is not None and hit != concept_id
        first = None if name_hit else _side(conn, concept_id)
        candidate_ids = () if name_hit else tuple(nearest(conn, embedder, concept_id, k))
    counts: dict[str, Any] = {
        "name_hit": name_hit,
        "candidates": 0,
        "judged": 0,
        "applied": 0,
        "skipped": 0,
        "undecided": 0,
    }
    if first is None:
        return MatchRun(candidates=(), counts=counts)
    for candidate_id in candidate_ids:
        counts["candidates"] += 1
        with conn.transaction():
            decided = _already_decided(conn, canonical, candidate_id)
            second = None if decided else _side(conn, candidate_id)
        if second is None:
            counts["skipped"] += 1
            continue
        # The judge runs with no transaction open: a slow model call holds no row lock.
        try:
            judged = judge(first, second)
        except CoreError:
            raise
        except Exception as exc:  # noqa: BLE001 - a model failure leaves the pair undecided, not merged
            log.warning("judge call for concept %s failed: %s", concept_id, exc)
            counts["undecided"] += 1
            continue
        answers = parse_match(judged.reply)["answers"]
        if not answers:
            counts["undecided"] += 1
            continue
        answer = answers[0]
        counts["judged"] += 1
        if answer.label == NEW:
            continue
        # The judge saw concept_id's side, so the answer applies to concept_id, not its canonical.
        a_id, b_id = _pair(concept_id, candidate_id, answer.direction)
        with conn.transaction():
            # Recheck: another job may have decided the pair while the judge ran.
            if _already_decided(conn, canonical, candidate_id):
                counts["skipped"] += 1
                continue
            apply_answer(
                conn,
                a_id,
                b_id,
                answer.label,
                CONFIDENCES[answer.confidence],
                answer.reason,
                judged.engine,
                prompt_version,
            )
        counts["applied"] += 1
    return MatchRun(candidates=candidate_ids, counts=counts)


def handle(job: Job, router: Router, client: CoreClient) -> None:
    """Match one scanned concept of a leased job and post the counts as its output, or fail the job."""
    try:
        concept_id = _concept_id(job)
    except Exception as exc:  # noqa: BLE001 - a bad payload fails this job, not the worker
        log.warning("job %s failed while reading its payload: %s", job.id, exc)
        client.fail(job.id, reason_code(exc), failure_detail(exc))
        return
    cfg = worker_config()
    k = int(cfg.get("scan", "match_candidates"))

    def judge(first: MatchSide, second: MatchSide) -> Judged:
        routed = router.route(MATCH_CLASS, MATCH_SYSTEM_PROMPT, build_match_prompt(first, second))
        return Judged(routed.reply, routed.engine)

    try:
        with connect(cfg, autocommit=True) as conn:
            run = run_match(conn, load_embedder(cfg), judge, concept_id, k, PROMPT_VERSION)
    except Exception as exc:  # noqa: BLE001 - a database or embedder failure fails this job
        log.warning("job %s failed while matching concept %s: %s", job.id, concept_id, exc)
        client.fail(job.id, reason_code(exc), failure_detail(exc))
        return
    log.info("job %s matched concept %s: %s", job.id, concept_id, run.counts)
    client.output(
        job.id,
        {
            "concept_id": concept_id,
            "candidates": list(run.candidates),
            "counts": run.counts,
            "prompt_version": PROMPT_VERSION,
        },
    )


def _concept_id(job: Job) -> int:
    """Read the concept id from the job payload. Raise TypeError when the payload has none."""
    data = json.loads(job.payload)
    value = data.get("concept_id") if isinstance(data, dict) else None
    if isinstance(value, bool) or not isinstance(value, int) or value < 1:
        raise TypeError("scan.match payload needs a concept_id of at least 1")
    return value


def _name(conn: psycopg.Connection[Any], concept_id: int) -> str:
    row = conn.execute("SELECT name FROM kg_concepts WHERE id = %s", (concept_id,)).fetchone()
    if row is None:
        raise LookupError(f"no concept with id {concept_id}")
    return str(row[0])


def _side(conn: psycopg.Connection[Any], concept_id: int) -> MatchSide:
    """One concept as the judge sees it: its name, its first core point's answer and quote."""
    point = conn.execute(
        "SELECT answer, quote FROM kg_points "
        "WHERE concept_id = %s AND priority = 'core' AND merged_into IS NULL ORDER BY id LIMIT 1",
        (concept_id,),
    ).fetchone()
    name = _name(conn, concept_id)
    return MatchSide(
        name=name,
        description=str(point[0]) if point is not None else name,
        quote=str(point[1]) if point is not None else "",
    )


def _already_decided(conn: psycopg.Connection[Any], a_id: int, b_id: int) -> bool:
    """True when the pair is already merged or has a match question in either direction."""
    if canonical_of(conn, "concept", a_id) == canonical_of(conn, "concept", b_id):
        return True
    row = conn.execute(
        "SELECT 1 FROM kg_match_questions "
        "WHERE (from_concept_id = %s AND to_concept_id = %s) "
        "OR (from_concept_id = %s AND to_concept_id = %s) LIMIT 1",
        (a_id, b_id, b_id, a_id),
    ).fetchone()
    return row is not None


def _pair(a_id: int, b_id: int, direction: str | None) -> tuple[int, int]:
    """The ordered pair to apply: `b_to_a` flips a directed answer, everything else keeps A first."""
    if direction == "b_to_a":
        return b_id, a_id
    return a_id, b_id
