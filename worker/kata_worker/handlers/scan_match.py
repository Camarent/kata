"""Job kind `scan.match`: match one scanned concept against its nearest vector candidates.

The payload carries `{"concept_id": n}`. The handler refreshes the canonical concept's vector, skips the
model when the concept is already merged away or its same-named topic concepts settle it, else judges the
k nearest candidates with one routed call of task class `scan_match`, then applies each answer.
Pairs already decided or queued are skipped, so a rescan changes nothing; a model failure leaves
the pair undecided, not merged. The database steps run on the worker's own connection from the
shared config (`[database]`), the same one the core uses.
"""

from __future__ import annotations

import json
import logging
import threading
from dataclasses import dataclass
from collections.abc import Sequence
from typing import TYPE_CHECKING, Any, Protocol

import psycopg
from kata_core.graph.concept_vectors import fill_missing_vectors, nearest, refresh_vector
from kata_core.graph.identity import canonical_id, concept_name, same_name_ids
from kata_core.graph.match_apply import HIGH_CONFIDENCE, apply_answer
from kata_core.retrieval.embedder import Embedder, load_match_embedder
from kata_core.storage.concept_merges import is_rejected
from kata_core.storage.provision import connect

from kata_worker.config import worker_config
from kata_worker.core_client import CoreError
from kata_worker.match_lines import parse_match
from kata_worker.match_prompt import (
    MATCH_SYSTEM_PROMPT,
    PROMPT_VERSION,
    MatchSide,
    build_candidates_prompt,
)
from kata_worker.providers.base import ProviderError, failure_detail, reason_code

if TYPE_CHECKING:
    from kata_core.config import Config

    from kata_worker.core_client import CoreClient, Job
    from kata_worker.providers.router import Router

KIND = "scan.match"
MATCH_CLASS = "scan_match"
# The judge's confidence words as the numeric confidence apply_answer takes:
# high applies now, low queues.
CONFIDENCES = {"high": HIGH_CONFIDENCE, "low": 0.0}
NEW = "new"
# The exact-name step's answer: a same-named pair is `same` at high confidence, with no model.
EXACT_ANSWER = "same"
EXACT_REASON = "same name"
EXACT_ENGINE = "exact-name"

log = logging.getLogger(__name__)

# Embedders this process built, keyed by the [scan] match_embedder settings and the width. Guarded by the lock.
_EMBEDDERS: dict[tuple[str, str, str, str, int], Embedder] = {}
_EMBEDDERS_LOCK = threading.Lock()


@dataclass(frozen=True, slots=True)
class Judged:
    """One judge reply and the engine that answered it."""

    reply: str
    engine: str


class Judge(Protocol):
    """One judge call per concept: the scanned side and its open candidates in, the reply text and engine out."""

    def __call__(self, first: MatchSide, candidates: Sequence[MatchSide]) -> Judged: ...


@dataclass(frozen=True, slots=True)
class MatchRun:
    """What one `run_match` call did: the nearest candidate ids it judged, in rank order, and counts."""

    candidates: tuple[int, ...]
    counts: dict[str, Any]


@dataclass(frozen=True, slots=True)
class MatchSettings:
    """The knobs of one match run: `k` nearest candidates to judge, `backfill_limit` older vectors to embed first."""

    k: int
    backfill_limit: int = 0


def run_match(
    conn: psycopg.Connection[Any],
    user_id: int,
    embedder: Embedder,
    judge: Judge,
    concept_id: int,
    settings: int | MatchSettings,
    prompt_version: str,
) -> MatchRun:
    """Match `concept_id` against its k nearest candidates; return the candidate ids and the counts.

    `settings` carries `k` and `backfill_limit` as one value; a bare int is `k` with no backfill.
    The canonical concept's vector is refreshed first, because `nearest` reads that stored vector: a
    merged `concept_id` would otherwise read a missing or stale vector of its canonical.
    A name hit (`concept_id` is already merged away) skips the model and returns no candidates. Then
    the exact-name step merges the same-named concepts of the topic without the model; when that
    merges `concept_id` away the job ends the same way. Otherwise `fill_missing_vectors` embeds up to
    `backfill_limit` older concepts that have no vector from this embedder, and `nearest` runs after
    that, so a concept just merged is no candidate. A pair with an existing match question or the
    same canonical concept is skipped. A judge failure or a reply with no answer line leaves the
    pair undecided.
    """
    if isinstance(settings, int):
        settings = MatchSettings(k=settings)
    with conn.transaction():
        canonical = canonical_id(conn, user_id, concept_id)
        # nearest reads the canonical concept's stored vector, so that is the one to refresh.
        refresh_vector(conn, user_id, embedder, canonical)
    counts: dict[str, Any] = {
        "name_hit": canonical != concept_id,
        "candidates": 0,
        "judged": 0,
        "applied": 0,
        "skipped": 0,
        "undecided": 0,
        "exact": 0,
    }
    if canonical != concept_id:
        return MatchRun(candidates=(), counts=counts)
    _settle_exact_names(conn, user_id, concept_id, prompt_version, counts)
    with conn.transaction():
        # An exact merge can have merged concept_id away: it then has no candidates and the job ends.
        if canonical_id(conn, user_id, concept_id) != concept_id:
            return MatchRun(candidates=(), counts=counts)
        first = _side(conn, user_id, concept_id)
        fill_missing_vectors(conn, user_id, embedder, settings.backfill_limit)
        candidate_ids = tuple(nearest(conn, user_id, embedder, concept_id, settings.k))
    open_pairs: list[tuple[int, MatchSide]] = []
    for candidate_id in candidate_ids:
        counts["candidates"] += 1
        with conn.transaction():
            decided = _already_decided(conn, user_id, canonical, candidate_id)
            second = None if decided else _side(conn, user_id, candidate_id)
        if second is None:
            counts["skipped"] += 1
            continue
        open_pairs.append((candidate_id, second))
    if not open_pairs:
        return MatchRun(candidates=candidate_ids, counts=counts)
    # The judge runs with no transaction open: a slow model call holds no row lock.
    try:
        judged = judge(first, [side for _, side in open_pairs])
    except CoreError:
        raise
    except Exception as exc:  # noqa: BLE001 - a model failure leaves every open pair undecided, not merged
        log.warning("judge call for concept %s failed: %s", concept_id, exc)
        counts["undecided"] += len(open_pairs)
        return MatchRun(candidates=candidate_ids, counts=counts)
    answers = parse_match(judged.reply, len(open_pairs))["answers"]
    for number, (candidate_id, _) in enumerate(open_pairs, start=1):
        answer = answers.get(number)
        if answer is None:
            counts["undecided"] += 1
            continue
        counts["judged"] += 1
        if answer.label == NEW:
            continue
        # The judge saw concept_id's side, so the answer applies to concept_id, not its canonical.
        a_id, b_id = _pair(concept_id, candidate_id, answer.direction)
        with conn.transaction():
            # Recheck: another job may have decided the pair while the judge ran.
            if _already_decided(conn, user_id, canonical, candidate_id):
                counts["skipped"] += 1
                continue
            apply_answer(
                conn,
                user_id,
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
    provider_errors: list[ProviderError] = []

    def judge(first: MatchSide, candidates: Sequence[MatchSide]) -> Judged:
        try:
            routed = router.route(
                MATCH_CLASS, MATCH_SYSTEM_PROMPT, build_candidates_prompt(first, candidates)
            )
        except ProviderError as exc:
            provider_errors.append(exc)
            raise
        return Judged(routed.reply, routed.engine)

    try:
        with connect(cfg, autocommit=True) as conn:
            user_id = _job_owner(conn, job.id)
            run = run_match(
                conn,
                user_id,
                _embedder_for(cfg),
                judge,
                concept_id,
                MatchSettings(k=k, backfill_limit=int(cfg.get("scan", "match_backfill_limit"))),
                PROMPT_VERSION,
            )
    except Exception as exc:  # noqa: BLE001 - a database or embedder failure, or a job with no owner row, fails this job
        log.warning("job %s failed while matching concept %s: %s", job.id, concept_id, exc)
        client.fail(job.id, reason_code(exc), failure_detail(exc))
        return
    if provider_errors and run.counts["judged"] == 0:
        # No judge call could run: fail with the provider's reason so a later scan queues the concept again.
        first_error = provider_errors[0]
        log.warning(
            "job %s failed: no judge call ran for concept %s: %s", job.id, concept_id, first_error
        )
        client.fail(job.id, reason_code(first_error), failure_detail(first_error))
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


def _job_owner(conn: psycopg.Connection[Any], job_id: int) -> int:
    """The owner of job `job_id`, read from jobs.user_id. Never taken from the payload.

    Raise LookupError when no job has that id or the job has no owner.
    """
    row = conn.execute("SELECT user_id FROM jobs WHERE id = %s", (job_id,)).fetchone()
    if row is None or row[0] is None:
        raise LookupError(f"job {job_id} has no owner row")
    return int(row[0])


def _embedder_for(cfg: Config) -> Embedder:
    """The scan.match embedder for `cfg`: built on first use, then reused while its settings match."""
    key = (
        str(cfg.get("scan", "match_embedder")),
        str(cfg.get("scan", "match_embedder_model")),
        str(cfg.get("scan", "match_embedder_revision")),
        str(cfg.get("scan", "match_embedder_prefix")),
        int(cfg.get("retrieval", "dimensions")),
    )
    with _EMBEDDERS_LOCK:
        embedder = _EMBEDDERS.get(key)
        if embedder is None:
            embedder = load_match_embedder(cfg)
            _EMBEDDERS[key] = embedder
        return embedder


def clear_embedder_cache() -> None:
    """Forget the embedders this process built, so the next `handle` builds them again. Tests use it."""
    with _EMBEDDERS_LOCK:
        _EMBEDDERS.clear()


def _settle_exact_names(
    conn: psycopg.Connection[Any],
    user_id: int,
    concept_id: int,
    prompt_version: str,
    counts: dict[str, Any],
) -> None:
    """Merge `concept_id` with each same-named concept of its topic, the lower id kept, no model call.

    Each pair is its own transaction. A pair already decided is skipped. The loop stops once
    `concept_id` is merged away. `counts["exact"]` counts the pairs this step merged.
    """
    for other_id in same_name_ids(conn, user_id, concept_id):
        with conn.transaction():
            if _already_decided(conn, user_id, concept_id, other_id):
                continue
            a_id, b_id = sorted((concept_id, other_id))
            apply_answer(
                conn,
                user_id,
                a_id,
                b_id,
                EXACT_ANSWER,
                HIGH_CONFIDENCE,
                EXACT_REASON,
                EXACT_ENGINE,
                prompt_version,
            )
            merged = canonical_id(conn, user_id, other_id) == canonical_id(
                conn, user_id, concept_id
            )
        if merged:
            counts["exact"] += 1
        if canonical_id(conn, user_id, concept_id) != concept_id:
            return


def _side(conn: psycopg.Connection[Any], user_id: int, concept_id: int) -> MatchSide:
    """One concept as the judge sees it: its name, its first core point's answer and quote.

    Only shared points are read, for the text and the quote alike: no private point of any user reaches the
    judge or is stored in a match question, which every user who sees both concepts can read.
    """
    point = conn.execute(
        "SELECT answer, quote FROM kg_points "
        "WHERE concept_id = %s AND priority = 'core' AND merged_into IS NULL "
        "AND owner_user_id IS NULL ORDER BY id LIMIT 1",
        (concept_id,),
    ).fetchone()
    name = concept_name(conn, user_id, concept_id)
    return MatchSide(
        name=name,
        description=str(point[0]) if point is not None else name,
        quote=str(point[1]) if point is not None else "",
    )


def _already_decided(conn: psycopg.Connection[Any], user_id: int, a_id: int, b_id: int) -> bool:
    """True when the pair is already merged, undone, or has a match question in either direction."""
    a_canonical = canonical_id(conn, user_id, a_id)
    b_canonical = canonical_id(conn, user_id, b_id)
    if a_canonical == b_canonical or is_rejected(conn, user_id, a_canonical, b_canonical):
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
