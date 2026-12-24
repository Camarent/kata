"""API scan routes: cached page classification and remembered Which-one choices, against a real migrated Postgres."""

from __future__ import annotations

import json
from datetime import UTC, datetime
from typing import Any

from fastapi.testclient import TestClient
from kata_core.config import Config
from kata_core.jobs.queue import claim_next, enqueue, get_job
from kata_core.jobs.runner import Registry, run_output_hook
from kata_core.scan.job_kinds import OUTPUT_HOOKS, SCAN_EXTRACT_KIND
from kata_core.storage.concepts import create_concept, ignore_concept, set_concept_mark
from kata_core.storage.page_scan import get_choice, put_classification
from kata_core.storage.scan_blocks import remember_block_concepts
from support.oidc import bearer_for
from support.scratch_db import ScratchDatabase

NOW = datetime.now(UTC)  # the API checks tokens against the real clock


def _token_for(client: TestClient, db: ScratchDatabase, cfg: Config, name: str) -> dict[str, str]:
    """Create user `name`, sign in the user, return the bearer header for it."""
    return bearer_for(db, name)


def _user_id(db: ScratchDatabase, name: str) -> int:
    with db.connect() as conn:
        row = conn.execute("SELECT id FROM users WHERE name = %s", (name,)).fetchone()
    assert row is not None
    return int(row[0])


def _shared_topic(client: TestClient, headers: dict[str, str], label: str) -> int:
    resp = client.post("/topics", json={"category": "lang", "label": label}, headers=headers)
    assert resp.status_code == 200
    topic_id: int = resp.json()["id"]
    return topic_id


def _concept(client: TestClient, headers: dict[str, str], topic_id: int, label: str) -> int:
    resp = client.post("/concepts", json={"topic_id": topic_id, "label": label}, headers=headers)
    assert resp.status_code == 200
    concept_id: int = resp.json()["id"]
    return concept_id


def _classify(
    db: ScratchDatabase, name: str, page_key: str, topic_id: int, candidates: list[dict[str, str]]
) -> None:
    """Store a classification for user `name` as the worker hook would."""
    with db.connect() as conn:
        put_classification(conn, _user_id(db, name), page_key, topic_id, candidates)


def test_classification_200_with_candidates(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    a = _token_for(client, db, cfg, "ana")
    python = _shared_topic(client, a, "python")
    rust = _shared_topic(client, a, "rust")
    _classify(
        db,
        "ana",
        "https://ex.test/p1",
        python,
        [
            {"area": "lang", "topic": "rust"},
            {"area": "lang", "topic": "gone"},
            {"area": "lang", "topic": "python"},
        ],
    )
    resp = client.get("/scan/classification", params={"page_key": "https://ex.test/p1"}, headers=a)
    assert resp.status_code == 200
    with db.connect() as conn:
        row = conn.execute("SELECT category_id FROM topics WHERE id = %s", (python,)).fetchone()
    assert row is not None
    assert resp.json() == {
        "area_id": int(row[0]),
        "topic_id": python,
        "area": "lang",
        "topic": "python",
        "candidates": [
            {"topic_id": rust, "area": "lang", "topic": "rust"},
            {"topic_id": python, "area": "lang", "topic": "python"},
        ],
    }


def test_classification_404_when_no_cache_row(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    a = _token_for(client, db, cfg, "ana")
    resp = client.get(
        "/scan/classification", params={"page_key": "https://ex.test/none"}, headers=a
    )
    assert resp.status_code == 404


def test_classification_is_never_another_users(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    a = _token_for(client, db, cfg, "ana")
    b = _token_for(client, db, cfg, "ben")
    topic_id = _shared_topic(client, a, "python")
    _classify(db, "ana", "https://ex.test/p2", topic_id, [])
    assert (
        client.get(
            "/scan/classification", params={"page_key": "https://ex.test/p2"}, headers=a
        ).status_code
        == 200
    )
    assert (
        client.get(
            "/scan/classification", params={"page_key": "https://ex.test/p2"}, headers=b
        ).status_code
        == 404
    )


def test_classification_401_without_token(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    resp = client.get("/scan/classification", params={"page_key": "https://ex.test/p3"})
    assert resp.status_code == 401


def test_choice_is_stored_and_used_by_get_choice(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    a = _token_for(client, db, cfg, "ana")
    topic_id = _shared_topic(client, a, "python")
    concept_id = _concept(client, a, topic_id, "list")
    resp = client.post(
        "/scan/choice",
        json={"topic_id": topic_id, "word": "Lists", "concept_id": concept_id},
        headers=a,
    )
    assert resp.status_code == 204
    with db.connect() as conn:
        assert get_choice(conn, _user_id(db, "ana"), topic_id, "lists") == concept_id


def test_choice_on_invisible_topic_is_404(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    a = _token_for(client, db, cfg, "ana")
    b = _token_for(client, db, cfg, "ben")
    private = client.post(
        "/topics", json={"category": "lang", "label": "secret", "private": True}, headers=a
    ).json()["id"]
    shared = _shared_topic(client, a, "python")
    with db.connect() as conn:
        shared_concept = create_concept(conn, shared, "list")  # owner None: visible to ben
    # the concept is visible to ben and sits in `shared`, not `private`: only the topic check can answer 404 (not 422)
    resp = client.post(
        "/scan/choice",
        json={"topic_id": private, "word": "x", "concept_id": shared_concept},
        headers=b,
    )
    assert resp.status_code == 404


def test_choice_on_invisible_concept_is_404(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    a = _token_for(client, db, cfg, "ana")
    _token_for(client, db, cfg, "ben")
    topic_id = _shared_topic(client, a, "python")
    with db.connect() as conn:
        private_concept = create_concept(
            conn, topic_id, "private", owner_user_id=_user_id(db, "ben")
        )
    resp = client.post(
        "/scan/choice",
        json={"topic_id": topic_id, "word": "p", "concept_id": private_concept},
        headers=a,
    )
    assert resp.status_code == 404


def test_concept_of_another_topic_is_422(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    a = _token_for(client, db, cfg, "ana")
    python = _shared_topic(client, a, "python")
    rust = _shared_topic(client, a, "rust")
    rust_concept = _concept(client, a, rust, "borrow")
    resp = client.post(
        "/scan/choice",
        json={"topic_id": python, "word": "borrow", "concept_id": rust_concept},
        headers=a,
    )
    assert resp.status_code == 422
    with db.connect() as conn:
        assert get_choice(conn, _user_id(db, "ana"), python, "borrow") is None


def test_choice_401_without_token(client: TestClient, db: ScratchDatabase, cfg: Config) -> None:
    resp = client.post("/scan/choice", json={"topic_id": 1, "word": "x", "concept_id": 1})
    assert resp.status_code == 401


MARKS_PAGE = "https://ex.test/marks"


def _remember(db: ScratchDatabase, name: str, block_hash: str, words: dict[int, str]) -> None:
    """Remember the concepts of one block on MARKS_PAGE for user `name`, as a scan job does."""
    with db.connect() as conn:
        remember_block_concepts(
            conn, _user_id(db, name), MARKS_PAGE, block_hash, words.keys(), words
        )


def _set_mark(db: ScratchDatabase, name: str, concept_id: int, state: str) -> None:
    with db.connect() as conn:
        set_concept_mark(conn, _user_id(db, name), concept_id, state)


def _ignore(db: ScratchDatabase, name: str, concept_id: int) -> None:
    with db.connect() as conn:
        ignore_concept(conn, _user_id(db, name), concept_id)


def _row_counts(db: ScratchDatabase) -> tuple[int, int]:
    """Rows in the block memory table and the jobs table, to check a read writes nothing."""
    with db.connect() as conn:
        memory = conn.execute("SELECT count(*) FROM scan_block_concepts").fetchone()
        jobs = conn.execute("SELECT count(*) FROM jobs").fetchone()
    assert memory is not None and jobs is not None
    return int(memory[0]), int(jobs[0])


def test_marks_200_with_blocks_and_remembered_concepts(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    a = _token_for(client, db, cfg, "ana")
    python = _shared_topic(client, a, "python")
    ownership = _concept(client, a, python, "ownership")
    _classify(db, "ana", MARKS_PAGE, python, [])
    _remember(db, "ana", "h1", {ownership: "owner"})
    resp = client.get("/scan/marks", params={"page_key": MARKS_PAGE}, headers=a)
    assert resp.status_code == 200
    body = resp.json()
    assert body["topic_id"] == python
    assert body["area"] == "lang"
    assert body["topic"] == "python"
    assert isinstance(body["area_id"], int)
    assert [block["block_hash"] for block in body["blocks"]] == ["h1"]
    concept = body["blocks"][0]["concepts"][0]
    assert concept["concept_id"] == ownership
    assert concept["word"] == "owner"
    assert concept["label"] == "ownership"
    assert concept["also_known_as"] == []
    assert set(concept) == {"concept_id", "word", "label", "definition", "state", "also_known_as"}


def _scan_marks_page(
    db: ScratchDatabase, name: str, topic_id: int, words: list[tuple[str, str]]
) -> list[dict[str, Any]]:
    """Run one `scan.extract` job over a one-block MARKS_PAGE, the worker naming each (word, concept
    name) of `words`; return the block's concepts from the job output."""
    worker = {
        "blocks": [
            {
                "id": 1,
                "concepts": [
                    {"word": word, "name": concept, "definition": "", "candidates": []}
                    for word, concept in words
                ],
            }
        ]
    }
    with db.connect() as conn:
        user_id = _user_id(db, name)
        row = conn.execute("SELECT category_id FROM topics WHERE id = %s", (topic_id,)).fetchone()
        assert row is not None
        block = {
            "id": 1,
            "text": "Ownership moves a value, while traits describe the behaviour types share.",
            "block_hash": "h1",
        }
        payload = {
            "area_id": int(row[0]),
            "topic_id": topic_id,
            "page_key": MARKS_PAGE,
            "blocks": [block],
        }
        job_id = enqueue(conn, user_id, json.dumps(payload), kind=SCAN_EXTRACT_KIND)
        job = claim_next(conn, user_id, NOW, 60, kinds=(SCAN_EXTRACT_KIND,))
        assert job is not None and job.id == job_id
        run_output_hook(conn, Registry(output_hooks=OUTPUT_HOOKS), job, worker)
        stored = get_job(conn, job_id, user_id)
    assert stored is not None and stored.output is not None
    concepts: list[dict[str, Any]] = stored.output["blocks"][0]["concepts"]
    return concepts


def test_marks_after_a_scan_match_the_job_output(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    a = _token_for(client, db, cfg, "ana")
    python = _shared_topic(client, a, "python")
    traits = _concept(client, a, python, "traits")
    _set_mark(db, "ana", traits, "known")
    _classify(db, "ana", MARKS_PAGE, python, [])
    scanned = _scan_marks_page(
        db, "ana", python, [("owner", "ownership"), ("trait objects", "traits")]
    )
    resp = client.get("/scan/marks", params={"page_key": MARKS_PAGE}, headers=a)
    assert resp.status_code == 200
    marks = resp.json()["blocks"][0]["concepts"]
    assert len(scanned) == 2
    # the memory lists concepts by id, the job output in the worker's order
    assert sorted((c["concept_id"], c["word"], c["state"]) for c in marks) == sorted(
        (c["conceptId"], c["word"], c["state"]) for c in scanned
    )


def test_marks_state_is_new_unmarked_and_real_when_marked(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    a = _token_for(client, db, cfg, "ana")
    python = _shared_topic(client, a, "python")
    unmarked = _concept(client, a, python, "lifetimes")
    marked = _concept(client, a, python, "traits")
    _classify(db, "ana", MARKS_PAGE, python, [])
    _remember(db, "ana", "h1", {unmarked: "lifetimes", marked: "traits"})
    _set_mark(db, "ana", marked, "learning")
    resp = client.get("/scan/marks", params={"page_key": MARKS_PAGE}, headers=a)
    states = {c["concept_id"]: c["state"] for c in resp.json()["blocks"][0]["concepts"]}
    assert states == {unmarked: "new", marked: "learning"}


def test_marks_leave_out_ignored_concepts(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    a = _token_for(client, db, cfg, "ana")
    python = _shared_topic(client, a, "python")
    kept = _concept(client, a, python, "closures")
    hidden = _concept(client, a, python, "macros")
    _classify(db, "ana", MARKS_PAGE, python, [])
    _remember(db, "ana", "h1", {kept: "closures", hidden: "macros"})
    _ignore(db, "ana", hidden)
    resp = client.get("/scan/marks", params={"page_key": MARKS_PAGE}, headers=a)
    ids = [c["concept_id"] for c in resp.json()["blocks"][0]["concepts"]]
    assert ids == [kept]


def test_marks_404_without_classification_and_never_another_users(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    a = _token_for(client, db, cfg, "ana")
    b = _token_for(client, db, cfg, "ben")
    python = _shared_topic(client, a, "python")
    concept = _concept(client, a, python, "generics")
    _classify(db, "ana", MARKS_PAGE, python, [])
    _classify(db, "ben", MARKS_PAGE, python, [])
    _remember(db, "ana", "h1", {concept: "generics"})
    missing = client.get("/scan/marks", params={"page_key": "https://ex.test/none"}, headers=a)
    assert missing.status_code == 404
    ben = client.get("/scan/marks", params={"page_key": MARKS_PAGE}, headers=b)
    assert ben.status_code == 200
    assert ben.json()["blocks"] == []
    assert concept not in {c["concept_id"] for blk in ben.json()["blocks"] for c in blk["concepts"]}


def test_marks_404_for_user_without_classification(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    a = _token_for(client, db, cfg, "ana")
    b = _token_for(client, db, cfg, "ben")
    python = _shared_topic(client, a, "python")
    _classify(db, "ana", MARKS_PAGE, python, [])
    assert client.get("/scan/marks", params={"page_key": MARKS_PAGE}, headers=b).status_code == 404


def test_marks_404_when_topic_not_visible(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    a = _token_for(client, db, cfg, "ana")
    b = _token_for(client, db, cfg, "ben")
    secret = client.post(
        "/topics", json={"category": "lang", "label": "secret", "private": True}, headers=b
    ).json()["id"]
    # ana's cached classification names ben's private topic: the page's topic is not visible to ana
    _classify(db, "ana", MARKS_PAGE, secret, [])
    resp = client.get("/scan/marks", params={"page_key": MARKS_PAGE}, headers=a)
    assert resp.status_code == 404


def test_marks_401_without_token(client: TestClient, db: ScratchDatabase, cfg: Config) -> None:
    resp = client.get("/scan/marks", params={"page_key": MARKS_PAGE})
    assert resp.status_code == 401


def test_marks_writes_no_row_and_queues_no_job(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    a = _token_for(client, db, cfg, "ana")
    python = _shared_topic(client, a, "python")
    concept = _concept(client, a, python, "iterators")
    _classify(db, "ana", MARKS_PAGE, python, [])
    _remember(db, "ana", "h1", {concept: "iterators"})
    before = _row_counts(db)
    resp = client.get("/scan/marks", params={"page_key": MARKS_PAGE}, headers=a)
    assert resp.status_code == 200
    assert _row_counts(db) == before
