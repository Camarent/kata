"""The scan.match handler: vector refresh, name-table skip, judge per candidate, apply, idempotence.

Runs against a real Postgres scratch database; every test gets its own migrated database. The judge
and the embedder are fakes with canned replies.
"""

from __future__ import annotations

import json
from collections.abc import Iterator, Sequence
from dataclasses import dataclass, field
from typing import Any

import psycopg
import pytest
from kata_core.config import Config, load_config
from kata_core.graph.concept_vectors import refresh_vector
from kata_core.graph.concepts import upsert_source
from kata_core.graph.identity import add_name, ensure_concept, ensure_topic_path
from kata_core.graph.match_apply import HIGH_CONFIDENCE, apply_answer
from kata_core.graph.identity import canonical_id
from kata_core.graph.merges import merge, undo_concept_merge
from kata_core.graph.points import upsert_point
from kata_core.jobs.queue import enqueue
from kata_core.retrieval.embedder import FakeEmbedder
from support.concepts import alias_norms
from support.scratch_db import ScratchDatabase, close_scratch_database, open_scratch_database

from kata_worker.core_client import CoreError, Job
from kata_worker.handlers import scan_match as scan_match_handler
from kata_worker.handlers.scan_match import Judged, MatchSettings, run_match
from kata_worker.match_prompt import PROMPT_VERSION, MatchSide
from kata_worker.providers.base import ProviderError, failure_detail
from kata_worker.providers.client import NO_CLOUD_KEY_CODE
from kata_worker.providers.router import Routed

DIMENSIONS = 384
MODEL = "match-model"
PROMPT = "match-prompt-v1"
SURE = 0.95


@pytest.fixture
def db() -> Iterator[ScratchDatabase]:
    """Create '<configured name>_t<uuid8>', migrate it, and drop it after the test."""
    database = open_scratch_database(load_config())
    yield database
    close_scratch_database(database)


@pytest.fixture(autouse=True)
def fresh_embedder_cache() -> Iterator[None]:
    """Each test starts with no cached embedder, so one test's embedder never serves another."""
    scan_match_handler.clear_embedder_cache()
    yield
    scan_match_handler.clear_embedder_cache()


class FakeJudge:
    """Answers every call with one canned reply and records each call's concept and candidate names."""

    def __init__(self, reply: str) -> None:
        self._reply = reply
        self.calls: list[tuple[str, tuple[str, ...]]] = []

    def __call__(self, first: Any, candidates: Any) -> Judged:
        self.calls.append((first.name, tuple(side.name for side in candidates)))
        return Judged(self._reply, "fake-engine")


@dataclass
class FakeClient:
    """Records the calls a handler makes on the core client."""

    outputs: list[tuple[int, dict[str, Any]]] = field(default_factory=list)
    failed: list[int] = field(default_factory=list)
    fail_codes: list[str | None] = field(default_factory=list)
    fail_details: list[list[dict[str, str]] | None] = field(default_factory=list)

    def output(self, job_id: int, obj: dict[str, Any]) -> None:
        self.outputs.append((job_id, obj))

    def fail(
        self, job_id: int, error: str | None = None, detail: list[dict[str, str]] | None = None
    ) -> None:
        self.failed.append(job_id)
        self.fail_codes.append(error)
        self.fail_details.append(detail)


class RecordingJudge:
    """Records each call's concept and candidates and answers new for each, so no answer is applied."""

    def __init__(self) -> None:
        self.calls: list[tuple[MatchSide, tuple[MatchSide, ...]]] = []

    def __call__(self, first: MatchSide, candidates: Sequence[MatchSide]) -> Judged:
        self.calls.append((first, tuple(candidates)))
        return Judged(
            "\n".join(
                f"ANSWER: {number} | new | confidence: low | reason: unrelated"
                for number in range(1, len(candidates) + 1)
            ),
            "fake-engine",
        )


class FakeRouter:
    """One canned reply per routed call, as the real router returns for the scan_match task class."""

    def __init__(self, reply: str) -> None:
        self._reply = reply
        self.calls: list[str] = []

    def route(self, task_class: str, system: str, user: str) -> Routed:
        self.calls.append(task_class)
        return Routed(self._reply, "local")


def _setup(conn: psycopg.Connection[Any]) -> tuple[int, int, int]:
    """Return (source id, topic id, user id) for the scratch database."""
    user = conn.execute("INSERT INTO users (name) VALUES ('match-user') RETURNING id").fetchone()
    assert user is not None
    user_id = int(user[0])
    source_id = upsert_source(conn, user_id, "page-1", "https://example.org/1", "One")
    topic_id = ensure_topic_path(conn, ["Biology"])
    return source_id, topic_id, user_id


def _concept(conn: psycopg.Connection[Any], name: str, topic_id: int) -> int:
    return ensure_concept(conn, name, topic_id, MODEL, PROMPT)


def _point(
    conn: psycopg.Connection[Any],
    user_id: int,
    concept_id: int,
    source_id: int,
    scope: str = "private",
) -> None:
    upsert_point(
        conn,
        user_id,
        concept_id,
        {
            "question": f"What is concept {concept_id}?",
            "answer": f"The answer about concept {concept_id}.",
            "quote": f"Quote about concept {concept_id}.",
            "level": "core",
            "type": "recall",
            "claim_source": None,
            "scope": scope,
        },
        source_id,
        MODEL,
        PROMPT,
    )


def _refresh_all(conn: psycopg.Connection[Any], user_id: int, *concept_ids: int) -> None:
    """Store a vector per concept, as earlier scans would have, so nearest finds them as candidates."""
    embedder = FakeEmbedder(DIMENSIONS)
    for concept_id in concept_ids:
        refresh_vector(conn, user_id, embedder, concept_id)


def _rows(
    conn: psycopg.Connection[Any], sql: str, params: tuple[Any, ...] = ()
) -> list[tuple[Any, ...]]:
    return [tuple(row) for row in conn.execute(sql, params).fetchall()]


def test_run_match_judges_the_nearest_candidate_and_applies_the_answer(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        source_id, topic_id, user_id = _setup(conn)
        mitosis = _concept(conn, "Mitosis", topic_id)
        division = _concept(conn, "Cell division", topic_id)
        _point(conn, user_id, mitosis, source_id)
        _point(conn, user_id, division, source_id)
        _refresh_all(conn, user_id, mitosis, division)
        judge = FakeJudge("ANSWER: same | confidence: high | reason: one concept")

        run = run_match(conn, user_id, FakeEmbedder(DIMENSIONS), judge, mitosis, 5, PROMPT_VERSION)

        assert run.candidates == (division,)
        assert run.counts == {
            "name_hit": False,
            "candidates": 1,
            "judged": 1,
            "applied": 1,
            "skipped": 0,
            "undecided": 0,
            "exact": 0,
        }
        assert judge.calls == [("Mitosis", ("Cell division",))]
        assert canonical_id(conn, user_id, division) == mitosis
        assert alias_norms(conn) == ["cell division"]


def test_name_table_hit_skips_the_model(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _, topic_id, user_id = _setup(conn)
        mitosis = _concept(conn, "Mitosis", topic_id)
        division = _concept(conn, "Cell division", topic_id)
        # a match merged Cell division into Mitosis, so the name now resolves to Mitosis
        apply_answer(conn, user_id, mitosis, division, "same", SURE, "q", MODEL, PROMPT)
        judge = FakeJudge("")

        run = run_match(conn, user_id, FakeEmbedder(DIMENSIONS), judge, division, 5, PROMPT_VERSION)

    assert run.candidates == ()
    assert run.counts["name_hit"] is True
    assert run.counts["judged"] == 0
    assert judge.calls == []


def _twin(
    conn: psycopg.Connection[Any], name: str, topic_id: int, owner_user_id: int | None
) -> int:
    """A second concept row with `name` under `topic_id`, private to `owner_user_id` when given.

    The label is unique per topic and owner, so a same-named twin needs its own owner; ensure_concept
    would return the existing row instead.
    """
    row = conn.execute(
        "INSERT INTO concepts (topic_id, label, owner_user_id) VALUES (%s, %s, %s) RETURNING id",
        (topic_id, name, owner_user_id),
    ).fetchone()
    assert row is not None
    return int(row[0])


def test_equal_label_merges_with_no_model_call(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _, topic_id, user_id = _setup(conn)
        older = _concept(conn, "Cell division", topic_id)
        scanned = _twin(conn, "Cell division", topic_id, user_id)
        judge = RecordingJudge()

        run = run_match(conn, user_id, FakeEmbedder(DIMENSIONS), judge, scanned, 5, PROMPT_VERSION)

        assert canonical_id(conn, user_id, scanned) == older
    assert run.candidates == ()
    assert run.counts["name_hit"] is False
    assert run.counts["exact"] == 1
    assert judge.calls == []


def test_equal_alias_merges_with_no_model_call(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _, topic_id, user_id = _setup(conn)
        older = _concept(conn, "Mitosis", topic_id)
        scanned = _concept(conn, "Cell division", topic_id)
        add_name(conn, older, "Cell division", None, "match")
        judge = RecordingJudge()

        run = run_match(conn, user_id, FakeEmbedder(DIMENSIONS), judge, scanned, 5, PROMPT_VERSION)

        assert canonical_id(conn, user_id, scanned) == older
    assert run.candidates == ()
    assert run.counts["exact"] == 1
    assert judge.calls == []


def test_undone_equal_name_pair_is_not_merged_again(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _, topic_id, user_id = _setup(conn)
        older = _concept(conn, "Cell division", topic_id)
        scanned = _twin(conn, "Cell division", topic_id, user_id)
        merge_id = merge(conn, "concept", older, scanned, user_id)
        undo_concept_merge(conn, user_id, merge_id)
        judge = RecordingJudge()

        run = run_match(conn, user_id, FakeEmbedder(DIMENSIONS), judge, scanned, 5, PROMPT_VERSION)

        assert canonical_id(conn, user_id, scanned) == scanned
    assert run.counts["exact"] == 0
    assert run.counts["name_hit"] is False


def test_other_candidates_are_judged_after_an_exact_merge(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        source_id, topic_id, user_id = _setup(conn)
        scanned = _concept(conn, "Cell division", topic_id)
        twin = _twin(conn, "Cell division", topic_id, user_id)
        cells = _concept(conn, "Cells", topic_id)
        _point(conn, user_id, scanned, source_id)
        _point(conn, user_id, cells, source_id)
        _refresh_all(conn, user_id, cells)
        judge = RecordingJudge()

        run = run_match(conn, user_id, FakeEmbedder(DIMENSIONS), judge, scanned, 5, PROMPT_VERSION)

        assert canonical_id(conn, user_id, twin) == scanned
    assert run.candidates == (cells,)
    assert run.counts["exact"] == 1
    assert run.counts["judged"] == 1
    assert [[side.name for side in names] for _, names in judge.calls] == [["Cells"]]


def test_same_name_in_another_topic_is_judged(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        source_id, topic_id, user_id = _setup(conn)
        other_topic = ensure_topic_path(conn, ["Biology", "Genes"])
        other = _twin(conn, "Cell division", other_topic, None)
        scanned = _twin(conn, "Cell division", topic_id, None)
        _point(conn, user_id, other, source_id)
        _refresh_all(conn, user_id, other)
        judge = RecordingJudge()

        run = run_match(conn, user_id, FakeEmbedder(DIMENSIONS), judge, scanned, 5, PROMPT_VERSION)

        assert canonical_id(conn, user_id, scanned) == scanned
    assert run.candidates == (other,)
    assert run.counts["exact"] == 0
    assert [[side.name for side in names] for _, names in judge.calls] == [["Cell division"]]


def test_counts_report_exact_names(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _, topic_id, user_id = _setup(conn)
        _concept(conn, "Cell division", topic_id)
        scanned = _twin(conn, "Cell division", topic_id, user_id)

        run = run_match(
            conn, user_id, FakeEmbedder(DIMENSIONS), RecordingJudge(), scanned, 5, PROMPT_VERSION
        )

    assert run.counts["exact"] == 1


def test_a_merged_concept_is_a_name_hit_and_refreshes_its_canonical_vector(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        source_id, topic_id, user_id = _setup(conn)
        merged = _concept(conn, "Mitosis", topic_id)
        canonical = _concept(conn, "Cell division", topic_id)
        other = _concept(conn, "Cells", topic_id)
        _point(conn, user_id, merged, source_id)
        _point(conn, user_id, canonical, source_id)
        _point(conn, user_id, other, source_id)
        # a bare merge writes no alias; lookup_name still resolves the name to the canonical
        merge(conn, "concept", canonical, merged, user_id)
        _refresh_all(conn, user_id, other)
        judge = RecordingJudge()

        run = run_match(conn, user_id, FakeEmbedder(DIMENSIONS), judge, merged, 5, PROMPT_VERSION)

        stored = _rows(conn, "SELECT concept_id FROM kg_concept_vectors ORDER BY concept_id")
    # the merged concept never reaches nearest: its name resolves to the canonical, a name hit
    assert run.candidates == ()
    assert run.counts["name_hit"] is True
    assert judge.calls == []
    # the canonical concept's vector is the one refreshed; the merged concept's is never read
    assert stored == [(canonical,), (other,)]


def test_pairs_already_queued_are_skipped_so_a_rescan_changes_nothing(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _, topic_id, user_id = _setup(conn)
        mitosis = _concept(conn, "Mitosis", topic_id)
        division = _concept(conn, "Cell division", topic_id)
        cells = _concept(conn, "Cells", topic_id)
        _refresh_all(conn, user_id, mitosis, division, cells)
        # one open question per pair: both pairs are already queued, so no model call
        apply_answer(conn, user_id, mitosis, division, "related", 0.3, "q", MODEL, PROMPT)
        apply_answer(conn, user_id, mitosis, cells, "part_of", 0.3, "q", MODEL, PROMPT)
        judge = FakeJudge("")

        first = run_match(
            conn, user_id, FakeEmbedder(DIMENSIONS), judge, mitosis, 5, PROMPT_VERSION
        )
        second = run_match(
            conn, user_id, FakeEmbedder(DIMENSIONS), judge, mitosis, 5, PROMPT_VERSION
        )
        states = _rows(conn, "SELECT state FROM kg_match_questions ORDER BY id")

    assert len(first.candidates) == 2
    assert first.counts["candidates"] == 2
    assert first.counts["skipped"] == 2
    assert first.counts["judged"] == 0
    assert second == first
    assert judge.calls == []
    assert states == [("open",), ("open",)]


def test_model_failure_leaves_the_pair_undecided_not_merged(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        source_id, topic_id, user_id = _setup(conn)
        mitosis = _concept(conn, "Mitosis", topic_id)
        division = _concept(conn, "Cell division", topic_id)
        _point(conn, user_id, mitosis, source_id)
        _point(conn, user_id, division, source_id)
        _refresh_all(conn, user_id, mitosis, division)

        def broken(first: Any, candidates: Any) -> Judged:
            raise RuntimeError("model down")

        run = run_match(conn, user_id, FakeEmbedder(DIMENSIONS), broken, mitosis, 5, PROMPT_VERSION)

        assert run.counts["undecided"] == 1
        assert run.counts["applied"] == 0
        assert canonical_id(conn, user_id, division) == division
        assert _rows(conn, "SELECT 1 FROM kg_match_questions") == []
        assert _rows(conn, "SELECT 1 FROM concept_merges") == []


def _concept_with_candidates(
    conn: psycopg.Connection[Any], user_id: int, topic_id: int, source_id: int, count: int
) -> int:
    """Store a scanned concept and `count` others, each with a point and a vector; return the scanned id."""
    concept_ids = [_concept(conn, f"Concept {number}", topic_id) for number in range(count + 1)]
    for concept_id in concept_ids:
        _point(conn, user_id, concept_id, source_id)
    _refresh_all(conn, user_id, *concept_ids)
    return concept_ids[0]


def test_five_candidates_cost_one_call(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        source_id, topic_id, user_id = _setup(conn)
        scanned = _concept_with_candidates(conn, user_id, topic_id, source_id, 5)
        judge = RecordingJudge()

        run = run_match(conn, user_id, FakeEmbedder(DIMENSIONS), judge, scanned, 5, PROMPT_VERSION)

    assert len(judge.calls) == 1
    assert len(judge.calls[0][1]) == 5
    assert run.counts["judged"] == 5
    assert run.counts["undecided"] == 0


def test_partial_reply_applies_the_answers_it_has(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        source_id, topic_id, user_id = _setup(conn)
        scanned = _concept_with_candidates(conn, user_id, topic_id, source_id, 2)
        judge = FakeJudge("ANSWER: 1 | related | confidence: high | reason: linked")

        run = run_match(conn, user_id, FakeEmbedder(DIMENSIONS), judge, scanned, 5, PROMPT_VERSION)

    assert len(judge.calls) == 1
    assert run.counts["judged"] == 1
    assert run.counts["applied"] == 1
    assert run.counts["undecided"] == 1


def test_no_open_pair_makes_no_call(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _, topic_id, user_id = _setup(conn)
        mitosis = _concept(conn, "Mitosis", topic_id)
        division = _concept(conn, "Cell division", topic_id)
        _refresh_all(conn, user_id, mitosis, division)
        apply_answer(conn, user_id, mitosis, division, "related", 0.3, "q", MODEL, PROMPT)
        judge = FakeJudge("")

        run = run_match(conn, user_id, FakeEmbedder(DIMENSIONS), judge, mitosis, 5, PROMPT_VERSION)

    assert run.counts["candidates"] == 1
    assert run.counts["skipped"] == 1
    assert judge.calls == []


def test_failed_call_leaves_every_pair_undecided(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        source_id, topic_id, user_id = _setup(conn)
        scanned = _concept_with_candidates(conn, user_id, topic_id, source_id, 3)

        def broken(first: Any, candidates: Any) -> Judged:
            raise RuntimeError("model down")

        run = run_match(conn, user_id, FakeEmbedder(DIMENSIONS), broken, scanned, 5, PROMPT_VERSION)

        questions = _rows(conn, "SELECT 1 FROM kg_match_questions")
    assert run.counts["undecided"] == 3
    assert run.counts["applied"] == 0
    assert questions == []


def test_judge_runs_with_no_transaction_open(db: ScratchDatabase) -> None:
    with db.connect(autocommit=True) as conn:
        source_id, topic_id, user_id = _setup(conn)
        mitosis = _concept(conn, "Mitosis", topic_id)
        division = _concept(conn, "Cell division", topic_id)
        _point(conn, user_id, mitosis, source_id)
        _point(conn, user_id, division, source_id)
        _refresh_all(conn, user_id, mitosis, division)
        states: list[Any] = []

        def judge(first: Any, candidates: Any) -> Judged:
            states.append(conn.info.transaction_status)
            return Judged("ANSWER: 1 | related | confidence: high | reason: linked", "fake-engine")

        run = run_match(conn, user_id, FakeEmbedder(DIMENSIONS), judge, mitosis, 5, PROMPT_VERSION)

        assert run.counts["applied"] == 1
        assert states == [psycopg.pq.TransactionStatus.IDLE]


def test_malformed_reply_leaves_the_pair_undecided(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        source_id, topic_id, user_id = _setup(conn)
        mitosis = _concept(conn, "Mitosis", topic_id)
        division = _concept(conn, "Cell division", topic_id)
        _point(conn, user_id, mitosis, source_id)
        _point(conn, user_id, division, source_id)
        _refresh_all(conn, user_id, mitosis, division)
        judge = FakeJudge("garbage")

        run = run_match(conn, user_id, FakeEmbedder(DIMENSIONS), judge, mitosis, 5, PROMPT_VERSION)

        assert run.counts["undecided"] == 1
        assert run.counts["applied"] == 0
        assert _rows(conn, "SELECT 1 FROM kg_match_questions") == []


def test_core_error_from_the_judge_is_not_swallowed(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        source_id, topic_id, user_id = _setup(conn)
        mitosis = _concept(conn, "Mitosis", topic_id)
        division = _concept(conn, "Cell division", topic_id)
        _point(conn, user_id, mitosis, source_id)
        _point(conn, user_id, division, source_id)
        _refresh_all(conn, user_id, mitosis, division)

        def core_down(first: Any, candidates: Any) -> Judged:
            raise CoreError("core down")

        with pytest.raises(CoreError, match="core down"):
            run_match(
                conn, user_id, FakeEmbedder(DIMENSIONS), core_down, mitosis, 5, PROMPT_VERSION
            )


def test_handle_posts_counts_as_output(
    db: ScratchDatabase, monkeypatch: pytest.MonkeyPatch
) -> None:
    with db.connect() as conn:
        source_id, topic_id, user_id = _setup(conn)
        mitosis = _concept(conn, "Mitosis", topic_id)
        division = _concept(conn, "Cell division", topic_id)
        _point(conn, user_id, mitosis, source_id)
        _point(conn, user_id, division, source_id)
        _refresh_all(conn, user_id, mitosis, division)
        job_id = enqueue(
            conn, user_id, json.dumps({"concept_id": mitosis}), scan_match_handler.KIND
        )
        conn.commit()
    monkeypatch.setattr(scan_match_handler, "connect", lambda cfg, **kw: db.connect(**kw))
    monkeypatch.setattr(
        scan_match_handler, "load_match_embedder", lambda cfg: FakeEmbedder(DIMENSIONS)
    )
    router = FakeRouter("ANSWER: related | confidence: high | reason: linked")
    client = FakeClient()
    job = Job(
        id=job_id,
        payload=json.dumps({"concept_id": mitosis}),
        kind=scan_match_handler.KIND,
        user_id=user_id,
    )

    scan_match_handler.handle(job, router, client)  # type: ignore[arg-type]  # FakeClient stands in for CoreClient

    assert client.failed == []
    assert len(client.outputs) == 1
    output_job_id, output = client.outputs[0]
    assert output_job_id == job_id
    assert output["concept_id"] == mitosis
    assert output["candidates"] == [division]
    assert output["prompt_version"] == PROMPT_VERSION
    assert output["counts"]["judged"] == 1
    assert output["counts"]["applied"] == 1
    assert router.calls == [scan_match_handler.MATCH_CLASS]
    with db.connect() as conn:
        edges = _rows(conn, "SELECT from_concept_id, to_concept_id, kind FROM kg_edges")
    assert edges == [(mitosis, division, "related")]


class ProviderDownRouter:
    """Raises the provider error a router raises when no judge call can run."""

    def __init__(self, error: ProviderError) -> None:
        self._error = error

    def route(self, task_class: str, system: str, user: str) -> Routed:
        raise self._error


def test_handle_fails_with_the_provider_reason_when_no_judge_call_ran(
    db: ScratchDatabase, monkeypatch: pytest.MonkeyPatch
) -> None:
    with db.connect() as conn:
        source_id, topic_id, user_id = _setup(conn)
        mitosis = _concept(conn, "Mitosis", topic_id)
        division = _concept(conn, "Cell division", topic_id)
        _point(conn, user_id, mitosis, source_id)
        _point(conn, user_id, division, source_id)
        _refresh_all(conn, user_id, mitosis, division)
        job_id = enqueue(
            conn, user_id, json.dumps({"concept_id": mitosis}), scan_match_handler.KIND
        )
        conn.commit()
    monkeypatch.setattr(scan_match_handler, "connect", lambda cfg, **kw: db.connect(**kw))
    monkeypatch.setattr(
        scan_match_handler, "load_match_embedder", lambda cfg: FakeEmbedder(DIMENSIONS)
    )
    error = ProviderError("no cloud key", code=NO_CLOUD_KEY_CODE)
    router = ProviderDownRouter(error)
    client = FakeClient()
    job = Job(
        id=job_id,
        payload=json.dumps({"concept_id": mitosis}),
        kind=scan_match_handler.KIND,
        user_id=user_id,
    )

    scan_match_handler.handle(job, router, client)  # type: ignore[arg-type]  # FakeClient stands in for CoreClient

    assert client.outputs == []
    assert client.failed == [job_id]
    assert client.fail_codes == [NO_CLOUD_KEY_CODE]
    assert client.fail_details == [failure_detail(error)]


def test_handle_fails_permanently_when_the_job_id_has_no_row(
    db: ScratchDatabase, monkeypatch: pytest.MonkeyPatch
) -> None:
    with db.connect() as conn:
        source_id, topic_id, user_id = _setup(conn)
        mitosis = _concept(conn, "Mitosis", topic_id)
        _point(conn, user_id, mitosis, source_id)
        _refresh_all(conn, user_id, mitosis)
        conn.commit()
    monkeypatch.setattr(scan_match_handler, "connect", lambda cfg, **kw: db.connect(**kw))
    monkeypatch.setattr(
        scan_match_handler, "load_match_embedder", lambda cfg: FakeEmbedder(DIMENSIONS)
    )
    client = FakeClient()
    # No jobs row has this id, so the owner cannot be read: the job fails with no retry code.
    job = Job(
        id=987654,
        payload=json.dumps({"concept_id": mitosis}),
        kind=scan_match_handler.KIND,
        user_id=None,
    )

    scan_match_handler.handle(job, FakeRouter(""), client)  # type: ignore[arg-type]  # FakeClient stands in for CoreClient

    assert client.outputs == []
    assert client.failed == [987654]
    assert client.fail_codes == [None]
    assert client.fail_details == [[]]


def test_handle_fails_the_job_on_a_bad_payload() -> None:
    client = FakeClient()
    job = Job(id=10, payload="{}", kind=scan_match_handler.KIND)

    scan_match_handler.handle(job, FakeRouter(""), client)  # type: ignore[arg-type]  # FakeClient stands in for CoreClient

    assert client.outputs == []
    assert client.failed == [10]


def test_handle_builds_the_embedder_once_for_two_runs(
    db: ScratchDatabase, monkeypatch: pytest.MonkeyPatch
) -> None:
    with db.connect() as conn:
        source_id, topic_id, user_id = _setup(conn)
        mitosis = _concept(conn, "Mitosis", topic_id)
        _point(conn, user_id, mitosis, source_id)
        _refresh_all(conn, user_id, mitosis)
        job_id = enqueue(
            conn, user_id, json.dumps({"concept_id": mitosis}), scan_match_handler.KIND
        )
        conn.commit()
    loads: list[Any] = []

    def counting_load(cfg: Any) -> FakeEmbedder:
        loads.append(cfg)
        return FakeEmbedder(DIMENSIONS)

    monkeypatch.setattr(scan_match_handler, "connect", lambda cfg, **kw: db.connect(**kw))
    monkeypatch.setattr(scan_match_handler, "load_match_embedder", counting_load)
    client = FakeClient()
    job = Job(
        id=job_id,
        payload=json.dumps({"concept_id": mitosis}),
        kind=scan_match_handler.KIND,
        user_id=user_id,
    )

    scan_match_handler.handle(job, FakeRouter(""), client)  # type: ignore[arg-type]  # FakeClient stands in for CoreClient
    scan_match_handler.handle(job, FakeRouter(""), client)  # type: ignore[arg-type]  # FakeClient stands in for CoreClient

    assert client.failed == []
    assert len(client.outputs) == 2
    assert len(loads) == 1


def test_handler_uses_the_match_embedder(
    db: ScratchDatabase, monkeypatch: pytest.MonkeyPatch
) -> None:
    with db.connect() as conn:
        source_id, topic_id, user_id = _setup(conn)
        mitosis = _concept(conn, "Mitosis", topic_id)
        _point(conn, user_id, mitosis, source_id)
        _refresh_all(conn, user_id, mitosis)
        job_id = enqueue(
            conn, user_id, json.dumps({"concept_id": mitosis}), scan_match_handler.KIND
        )
        conn.commit()

    stub = FakeEmbedder(DIMENSIONS)
    stub.name = (
        "match-stub:384"  # the stored vector's embedder name shows the handler used this one
    )
    monkeypatch.setattr(scan_match_handler, "connect", lambda cfg, **kw: db.connect(**kw))
    monkeypatch.setattr(scan_match_handler, "load_match_embedder", lambda cfg: stub)
    client = FakeClient()
    job = Job(
        id=job_id,
        payload=json.dumps({"concept_id": mitosis}),
        kind=scan_match_handler.KIND,
        user_id=user_id,
    )

    scan_match_handler.handle(job, FakeRouter(""), client)  # type: ignore[arg-type]  # FakeClient stands in for CoreClient

    assert client.failed == []
    with db.connect() as conn:
        names = _rows(
            conn, "SELECT embedder FROM kg_concept_vectors WHERE concept_id = %s", (mitosis,)
        )
    assert ("match-stub:384",) in names


def test_older_concept_becomes_a_candidate(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        source_id, topic_id, user_id = _setup(conn)
        mitosis = _concept(conn, "Mitosis", topic_id)
        division = _concept(conn, "Cell division", topic_id)
        _point(conn, user_id, mitosis, source_id)
        _point(conn, user_id, division, source_id)
        refresh_vector(conn, user_id, FakeEmbedder(DIMENSIONS), mitosis)
        judge = FakeJudge("ANSWER: new | confidence: high | reason: different concepts")

        run = run_match(
            conn,
            user_id,
            FakeEmbedder(DIMENSIONS),
            judge,
            mitosis,
            MatchSettings(k=5, backfill_limit=32),
            PROMPT_VERSION,
        )

        assert run.candidates == (division,)
        assert judge.calls == [("Mitosis", ("Cell division",))]


def test_a_changed_match_revision_builds_a_new_embedder(monkeypatch: pytest.MonkeyPatch) -> None:
    base = load_config()
    scan = {**base.sections["scan"], "match_embedder_revision": "abc123"}
    pinned = Config(sections={**base.sections, "scan": scan})
    loads: list[str] = []

    def counting_load(cfg: Any) -> FakeEmbedder:
        loads.append(str(cfg.get("scan", "match_embedder_revision")))
        return FakeEmbedder(DIMENSIONS)

    monkeypatch.setattr(scan_match_handler, "load_match_embedder", counting_load)

    first = scan_match_handler._embedder_for(base)
    assert scan_match_handler._embedder_for(pinned) is not first
    assert scan_match_handler._embedder_for(pinned) is scan_match_handler._embedder_for(pinned)
    assert len(loads) == 2
    assert loads[1] == "abc123"


def test_judge_never_sees_another_users_private_point(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        source_id, topic_id, user_id = _setup(conn)
        mitosis = _concept(conn, "Mitosis", topic_id)
        division = _concept(conn, "Cell division", topic_id)
        other = conn.execute(
            "INSERT INTO users (name) VALUES ('other-match-user') RETURNING id"
        ).fetchone()
        assert other is not None
        other_id = int(other[0])
        other_source = upsert_source(
            conn, other_id, "page-other", "https://example.org/other", "Other"
        )
        _point(conn, other_id, mitosis, other_source)
        _point(conn, user_id, division, source_id, scope="public")
        _refresh_all(conn, user_id, mitosis, division)
        judge = RecordingJudge()

        run_match(conn, user_id, FakeEmbedder(DIMENSIONS), judge, mitosis, 5, PROMPT_VERSION)

        assert len(judge.calls) == 1
        first, candidates = judge.calls[0]
        texts = [
            text
            for side in (first, *candidates)
            for text in (side.name, side.description, side.quote)
        ]
        assert f"The answer about concept {mitosis}." not in texts
        assert f"Quote about concept {mitosis}." not in texts
        assert f"The answer about concept {division}." in texts


def test_judge_never_sees_the_owners_own_private_point(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        source_id, topic_id, user_id = _setup(conn)
        mitosis = _concept(conn, "Mitosis", topic_id)
        division = _concept(conn, "Cell division", topic_id)
        _point(conn, user_id, mitosis, source_id)
        _point(conn, user_id, division, source_id, scope="public")
        _refresh_all(conn, user_id, mitosis, division)
        judge = RecordingJudge()

        run_match(conn, user_id, FakeEmbedder(DIMENSIONS), judge, mitosis, 5, PROMPT_VERSION)

        assert len(judge.calls) == 1
        first, candidates = judge.calls[0]
        texts = [
            text
            for side in (first, *candidates)
            for text in (side.name, side.description, side.quote)
        ]
        assert f"The answer about concept {mitosis}." not in texts
        assert f"Quote about concept {mitosis}." not in texts
        assert f"The answer about concept {division}." in texts


def test_high_confidence_is_the_threshold_apply_answer_uses() -> None:
    assert scan_match_handler.CONFIDENCES["high"] >= HIGH_CONFIDENCE
    assert scan_match_handler.CONFIDENCES["low"] == 0.0
