"""Scan extraction output hook: teachable filter, concept resolve, ignored concepts, output rewrite (M20)."""

from __future__ import annotations

import json
from collections.abc import Iterator
from datetime import UTC, datetime
from typing import Any

import psycopg
import pytest
from kata_core.config import Config
from kata_core.jobs.queue import Job, claim_next, enqueue, get_job
from kata_core.jobs.runner import Registry, run_output_hook
from kata_core.scan import extract
from kata_core.scan.auto_merge import maybe_merge
from kata_core.scan.extract import extract_output_hook
from kata_core.scan.job_kinds import OUTPUT_HOOKS, SCAN_EXTRACT_KIND
from kata_core.storage.concept_merges import effective_state, undo_merge
from kata_core.storage.concepts import create_concept, ignore_concept, set_concept_mark
from kata_core.storage.page_scan import remember_choice
from kata_core.storage.scan_blocks import block_concepts, page_block_words, remember_block_concepts
from kata_core.storage.taxonomy import ensure_category, ensure_topic
from support.scratch_db import ScratchDatabase

T0 = datetime(2026, 1, 1, 12, 0, 0, tzinfo=UTC)
TEACHABLE = "Mitosis divides one cell into two identical daughter cells during growth."
PHONE = "Call us on +44 20 7946 0958 for enrolment questions this week."


@pytest.fixture
def conn(db: ScratchDatabase) -> Iterator[psycopg.Connection[Any]]:
    with db.connect() as connection:
        yield connection


@pytest.fixture(autouse=True)
def _scan_config(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        extract,
        "load_config",
        lambda: Config(
            {
                "scan": {
                    "min_block_chars": 40,
                    "max_blocks_per_job": 3,
                    "alias_merge_threshold": 0.95,
                }
            }
        ),
    )


def _user(conn: psycopg.Connection[Any], name: str) -> int:
    row = conn.execute("INSERT INTO users (name) VALUES (%s) RETURNING id", (name,)).fetchone()
    assert row is not None
    return int(row[0])


def _shared_topic(conn: psycopg.Connection[Any]) -> tuple[int, int]:
    """Return (area_id, topic_id) of a shared topic in a shared area."""
    category = ensure_category(conn, "Biology")
    return category, ensure_topic(conn, category, "Cells", owner_user_id=None)


def _shared_concept(conn: psycopg.Connection[Any], topic_id: int, label: str) -> int:
    row = conn.execute(
        "INSERT INTO concepts (topic_id, label) VALUES (%s, %s) RETURNING id",
        (topic_id, label),
    ).fetchone()
    assert row is not None
    return int(row[0])


def _leased_job(
    conn: psycopg.Connection[Any],
    user_id: int,
    area_id: int,
    topic_id: int,
    blocks: list[tuple[int, str]],
) -> Job:
    payload = {
        "area_id": area_id,
        "topic_id": topic_id,
        "blocks": [{"id": block_id, "text": text} for block_id, text in blocks],
    }
    return _job_with_payload(conn, user_id, payload)


def _job_with_payload(conn: psycopg.Connection[Any], user_id: int, payload: dict[str, Any]) -> Job:
    job_id = enqueue(conn, user_id, json.dumps(payload), kind=SCAN_EXTRACT_KIND)
    job = claim_next(conn, user_id, T0, 60, kinds=(SCAN_EXTRACT_KIND,))
    assert job is not None and job.id == job_id
    return job


def _run(
    conn: psycopg.Connection[Any],
    user_id: int,
    area_id: int,
    topic_id: int,
    blocks: list[tuple[int, str]],
    worker_output: dict[str, Any],
) -> dict[str, Any]:
    job = _leased_job(conn, user_id, area_id, topic_id, blocks)
    run_output_hook(conn, Registry(output_hooks=OUTPUT_HOOKS), job, worker_output)
    stored = get_job(conn, job.id, user_id)
    assert stored is not None and stored.output is not None
    return stored.output


def _concept(word: str, name: str, candidates: list[str] | None = None) -> dict[str, Any]:
    return {
        "word": word,
        "name": name,
        "definition": "",
        "candidates": candidates or [],
    }


def test_registry_maps_scan_extract_to_hook() -> None:
    assert OUTPUT_HOOKS[SCAN_EXTRACT_KIND] is extract_output_hook


def test_non_teachable_block_is_skipped_with_reason(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "extract-skip")
    area, topic = _shared_topic(conn)
    worker = {
        "blocks": [
            {"id": 1, "concepts": [_concept("Mitosis", "Mitosis")]},
            {"id": 2, "concepts": [_concept("Call", "Call")]},
        ]
    }
    output = _run(conn, alice, area, topic, [(1, TEACHABLE), (2, PHONE)], worker)
    assert output["blocks"][1] == {"blockId": 2, "skipped": "phone number", "concepts": []}
    assert output["blocks"][0]["blockId"] == 1
    assert "skipped" not in output["blocks"][0]


def test_alias_merges_into_existing_concept_in_output(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "extract-alias")
    area, topic = _shared_topic(conn)
    handshake = _shared_concept(conn, topic, "Three-way handshake")
    worker = {"blocks": [{"id": 1, "concepts": [_concept("Handshake", "Three-way handshake")]}]}
    output = _run(conn, alice, area, topic, [(1, TEACHABLE)], worker)
    concepts = output["blocks"][0]["concepts"]
    assert len(concepts) == 1
    assert concepts[0]["word"] == "Handshake"
    assert concepts[0]["conceptId"] == handshake
    assert concepts[0]["label"] == "Three-way handshake"


def test_which_one_item_lists_candidates_without_concept_id(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "extract-which")
    area, topic = _shared_topic(conn)
    worker = {
        "blocks": [
            {
                "id": 1,
                "concepts": [
                    _concept("Cell", "Cell", ["Cell (biology)", "Cell (battery)"]),
                ],
            }
        ]
    }
    output = _run(conn, alice, area, topic, [(1, TEACHABLE)], worker)
    item = output["blocks"][0]["concepts"][0]
    assert item["word"] == "Cell"
    assert item["conceptId"] is None
    assert [c["label"] for c in item["candidates"]] == ["Cell (biology)", "Cell (battery)"]
    assert all(isinstance(c["conceptId"], int) for c in item["candidates"])


def test_ignored_concept_is_absent_from_output(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "extract-ignore")
    area, topic = _shared_topic(conn)
    mitosis = _shared_concept(conn, topic, "Mitosis")
    ignore_concept(conn, alice, mitosis)
    worker = {
        "blocks": [
            {
                "id": 1,
                "concepts": [_concept("Mitosis", "Mitosis"), _concept("Growth", "Growth")],
            }
        ]
    }
    output = _run(conn, alice, area, topic, [(1, TEACHABLE)], worker)
    labels = [c["label"] for c in output["blocks"][0]["concepts"]]
    assert labels == ["Growth"]


def test_unknown_topic_raises_lookup_error(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "extract-topic")
    area, _ = _shared_topic(conn)
    job = _leased_job(conn, alice, area, 999_999, [(1, TEACHABLE)])
    with pytest.raises(LookupError):
        run_output_hook(conn, Registry(output_hooks=OUTPUT_HOOKS), job, {"blocks": []})


def test_too_many_blocks_raises_value_error(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "extract-many")
    area, topic = _shared_topic(conn)
    blocks = [(i, TEACHABLE) for i in range(1, 5)]
    job = _leased_job(conn, alice, area, topic, blocks)
    with pytest.raises(ValueError):
        run_output_hook(conn, Registry(output_hooks=OUTPUT_HOOKS), job, {"blocks": []})
    stored = get_job(conn, job.id, alice)
    assert stored is not None and stored.output is None


def test_stored_output_is_the_rewritten_result(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "extract-rewrite")
    area, topic = _shared_topic(conn)
    worker = {"blocks": [{"id": 1, "concepts": [_concept("Mitosis", "Mitosis")]}]}
    output = _run(conn, alice, area, topic, [(1, TEACHABLE)], worker)
    assert set(output) == {"areaId", "topicId", "blocks", "bad_lines"}
    assert output["areaId"] == area
    assert output["topicId"] == topic
    assert set(output["blocks"][0]["concepts"][0]) == {
        "word",
        "conceptId",
        "label",
        "definition",
        "state",
        "candidates",
        "alsoKnownAs",
    }


def test_same_as_merges_concept_and_output_names_the_canonical_one(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "extract-merge")
    area, topic = _shared_topic(conn)
    target = _shared_concept(conn, topic, "Mitosis")
    create_concept(conn, topic, "Cell division", owner_user_id=alice)
    concept = _concept("Cell division", "Cell division")
    concept["same_as"] = {"name": "Mitosis", "confidence": 0.99}
    worker = {"blocks": [{"id": 1, "concepts": [concept]}]}
    output = _run(conn, alice, area, topic, [(1, TEACHABLE)], worker)
    item = output["blocks"][0]["concepts"][0]
    assert item["conceptId"] == target
    assert item["label"] == "Mitosis"
    assert [known["label"] for known in item["alsoKnownAs"]] == ["Cell division"]


def test_merged_item_takes_the_canonical_definition(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "extract-merge-definition")
    area, topic = _shared_topic(conn)
    target = _shared_concept(conn, topic, "Mitosis")
    conn.execute(
        "UPDATE concepts SET definition = %s WHERE id = %s",
        ("Cell division into two daughter cells.", target),
    )
    create_concept(conn, topic, "Cell division", owner_user_id=alice)
    concept = _concept("Cell division", "Cell division")
    concept["same_as"] = {"name": "Mitosis", "confidence": 0.99}
    worker = {"blocks": [{"id": 1, "concepts": [concept]}]}
    output = _run(conn, alice, area, topic, [(1, TEACHABLE)], worker)
    item = output["blocks"][0]["concepts"][0]
    assert item["conceptId"] == target
    assert item["definition"] == "Cell division into two daughter cells."


def _run_payload(
    conn: psycopg.Connection[Any],
    user_id: int,
    payload: dict[str, Any],
    worker_output: dict[str, Any],
) -> dict[str, Any]:
    job = _job_with_payload(conn, user_id, payload)
    run_output_hook(conn, Registry(output_hooks=OUTPUT_HOOKS), job, worker_output)
    stored = get_job(conn, job.id, user_id)
    assert stored is not None and stored.output is not None
    return stored.output


def _hashed_payload(area_id: int, topic_id: int, block_hash: str) -> dict[str, Any]:
    return {
        "area_id": area_id,
        "topic_id": topic_id,
        "page_key": "https://example.test/cells",
        "blocks": [{"id": 1, "text": TEACHABLE, "block_hash": block_hash}],
    }


def test_remembered_concepts_reused_when_worker_returns_none(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "extract-memory")
    area, topic = _shared_topic(conn)
    mitosis = _shared_concept(conn, topic, "Mitosis")
    payload = _hashed_payload(area, topic, "hash-a")
    first = _run_payload(
        conn, alice, payload, {"blocks": [{"id": 1, "concepts": [_concept("Mitosis", "Mitosis")]}]}
    )
    assert first["blocks"][0]["concepts"][0]["conceptId"] == mitosis

    second = _run_payload(conn, alice, payload, {"blocks": [{"id": 1, "concepts": []}]})
    concepts = second["blocks"][0]["concepts"]
    assert [item["conceptId"] for item in concepts] == [mitosis]
    assert concepts[0]["label"] == "Mitosis"


def test_remembered_concept_merged_later_comes_back_canonical(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "extract-remember-merge")
    area, topic = _shared_topic(conn)
    mitosis = _shared_concept(conn, topic, "Mitosis")
    cell = create_concept(conn, topic, "Cell division", owner_user_id=alice)
    payload = _hashed_payload(area, topic, "hash-remember-merge")
    _run_payload(
        conn,
        alice,
        payload,
        {"blocks": [{"id": 1, "concepts": [_concept("Cell division", "Cell division")]}]},
    )
    assert maybe_merge(conn, alice, topic, cell, {"name": "Mitosis", "confidence": 0.99}, 0.95)

    second = _run_payload(conn, alice, payload, {"blocks": [{"id": 1, "concepts": []}]})
    concepts = second["blocks"][0]["concepts"]
    assert [item["conceptId"] for item in concepts] == [mitosis]
    assert [known["label"] for known in concepts[0]["alsoKnownAs"]] == ["Cell division"]


def test_rescan_after_a_merge_keeps_the_stored_id_so_undo_returns_it(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "extract-remember-undo")
    area, topic = _shared_topic(conn)
    _shared_concept(conn, topic, "Mitosis")
    cell = create_concept(conn, topic, "Cell division", owner_user_id=alice)
    payload = _hashed_payload(area, topic, "hash-remember-undo")
    empty = {"blocks": [{"id": 1, "concepts": []}]}
    _run_payload(
        conn,
        alice,
        payload,
        {"blocks": [{"id": 1, "concepts": [_concept("Cell division", "Cell division")]}]},
    )
    assert maybe_merge(conn, alice, topic, cell, {"name": "Mitosis", "confidence": 0.99}, 0.95)
    _run_payload(conn, alice, payload, empty)
    row = conn.execute(
        "SELECT id FROM concept_merges WHERE user_id = %s AND merged_id = %s", (alice, cell)
    ).fetchone()
    assert row is not None
    undo_merge(conn, alice, int(row[0]))

    third = _run_payload(conn, alice, payload, empty)
    assert [item["conceptId"] for item in third["blocks"][0]["concepts"]] == [cell]


def test_block_without_hash_reuses_nothing(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "extract-nohash")
    area, topic = _shared_topic(conn)
    _shared_concept(conn, topic, "Mitosis")
    payload = {"area_id": area, "topic_id": topic, "blocks": [{"id": 1, "text": TEACHABLE}]}
    worker = {"blocks": [{"id": 1, "concepts": [_concept("Mitosis", "Mitosis")]}]}
    _run_payload(conn, alice, payload, worker)

    second = _run_payload(conn, alice, payload, {"blocks": [{"id": 1, "concepts": []}]})
    assert second["blocks"][0]["concepts"] == []


def test_remembered_concepts_are_per_user(conn: psycopg.Connection[Any]) -> None:
    alice, bob = _user(conn, "extract-mem-a"), _user(conn, "extract-mem-b")
    area, topic = _shared_topic(conn)
    _shared_concept(conn, topic, "Mitosis")
    payload = _hashed_payload(area, topic, "hash-shared")
    worker = {"blocks": [{"id": 1, "concepts": [_concept("Mitosis", "Mitosis")]}]}
    _run_payload(conn, alice, payload, worker)

    other = _run_payload(conn, bob, payload, {"blocks": [{"id": 1, "concepts": []}]})
    assert other["blocks"][0]["concepts"] == []


def test_remembered_concepts_returned_under_another_topic(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "extract-moved")
    area, topic = _shared_topic(conn)
    mitosis = _shared_concept(conn, topic, "Mitosis")
    other_topic = ensure_topic(conn, area, "Genetics", owner_user_id=None)
    worker = {"blocks": [{"id": 1, "concepts": [_concept("Mitosis", "Mitosis")]}]}
    _run_payload(conn, alice, _hashed_payload(area, topic, "hash-moved"), worker)

    moved = _run_payload(
        conn,
        alice,
        _hashed_payload(area, other_topic, "hash-moved"),
        {"blocks": [{"id": 1, "concepts": []}]},
    )
    assert [item["conceptId"] for item in moved["blocks"][0]["concepts"]] == [mitosis]


def test_memory_survives_a_move_away_and_back(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "extract-move-back")
    area, topic = _shared_topic(conn)
    mitosis = _shared_concept(conn, topic, "Mitosis")
    other_topic = ensure_topic(conn, area, "Genetics", owner_user_id=None)
    worker = {"blocks": [{"id": 1, "concepts": [_concept("Mitosis", "Mitosis")]}]}
    _run_payload(conn, alice, _hashed_payload(area, topic, "hash-back"), worker)

    # Page moved: the empty answer under the other topic must not wipe the memory.
    _run_payload(
        conn,
        alice,
        _hashed_payload(area, other_topic, "hash-back"),
        {"blocks": [{"id": 1, "concepts": []}]},
    )

    back = _run_payload(
        conn,
        alice,
        _hashed_payload(area, topic, "hash-back"),
        {"blocks": [{"id": 1, "concepts": []}]},
    )
    assert [item["conceptId"] for item in back["blocks"][0]["concepts"]] == [mitosis]


def test_which_one_answer_keeps_the_remembered_concept(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "extract-which-memory")
    area, topic = _shared_topic(conn)
    mitosis = _shared_concept(conn, topic, "Mitosis")
    payload = _hashed_payload(area, topic, "hash-which")
    _run_payload(
        conn, alice, payload, {"blocks": [{"id": 1, "concepts": [_concept("Mitosis", "Mitosis")]}]}
    )

    # A which-one answer has no concept id, so it must not clear the memory.
    ambiguous = _run_payload(
        conn,
        alice,
        payload,
        {
            "blocks": [
                {
                    "id": 1,
                    "concepts": [_concept("Cell", "Cell", ["Cell (biology)", "Cell (battery)"])],
                }
            ]
        },
    )
    assert [item["conceptId"] for item in ambiguous["blocks"][0]["concepts"]] == [mitosis, None]

    back = _run_payload(conn, alice, payload, {"blocks": [{"id": 1, "concepts": []}]})
    assert [item["conceptId"] for item in back["blocks"][0]["concepts"]] == [mitosis]


def test_rescan_with_other_topic_and_wording_keeps_concept_and_mark(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "extract-identity")
    area, topic = _shared_topic(conn)
    mitosis = _shared_concept(conn, topic, "Mitosis")
    other_topic = ensure_topic(conn, area, "Genetics", owner_user_id=None)
    set_concept_mark(conn, alice, mitosis, "known")
    first = _hashed_payload(area, topic, "hash-identity")
    _run_payload(
        conn, alice, first, {"blocks": [{"id": 1, "concepts": [_concept("Mitosis", "Mitosis")]}]}
    )

    rescan = _run_payload(
        conn,
        alice,
        _hashed_payload(area, other_topic, "hash-identity"),
        {"blocks": [{"id": 1, "concepts": [_concept("Mitosis", "Mitotic division")]}]},
    )
    assert [item["conceptId"] for item in rescan["blocks"][0]["concepts"]] == [mitosis]
    assert effective_state(conn, alice, mitosis) == "known"


def test_rescan_returns_remembered_concepts_not_the_worker_names(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "extract-name-match")
    area, topic = _shared_topic(conn)
    mitosis = _shared_concept(conn, topic, "Mitosis")
    cytokinesis = _shared_concept(conn, topic, "Cytokinesis")
    payload = _hashed_payload(area, topic, "hash-name-match")
    two = {
        "blocks": [
            {
                "id": 1,
                "concepts": [
                    _concept("Mitosis", "Mitosis"),
                    _concept("Cytokinesis", "Cytokinesis"),
                ],
            }
        ]
    }
    _run_payload(conn, alice, payload, two)

    rescan = _run_payload(
        conn,
        alice,
        payload,
        {
            "blocks": [
                {
                    "id": 1,
                    "concepts": [
                        _concept("Mitosis", "mitosis!"),
                        _concept("Spindle", "Spindle"),
                    ],
                }
            ]
        },
    )
    assert [item["conceptId"] for item in rescan["blocks"][0]["concepts"]] == [mitosis, cytokinesis]


def test_rescan_with_other_block_hash_does_not_reuse(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "extract-other-hash")
    area, topic = _shared_topic(conn)
    mitosis = _shared_concept(conn, topic, "Mitosis")
    _run_payload(
        conn,
        alice,
        _hashed_payload(area, topic, "hash-old"),
        {"blocks": [{"id": 1, "concepts": [_concept("Mitosis", "Mitosis")]}]},
    )

    rescan = _run_payload(
        conn,
        alice,
        _hashed_payload(area, topic, "hash-new"),
        {"blocks": [{"id": 1, "concepts": [_concept("Mitotic division", "Mitotic division")]}]},
    )
    assert rescan["blocks"][0]["concepts"][0]["conceptId"] != mitosis


def test_another_users_block_never_matches(conn: psycopg.Connection[Any]) -> None:
    alice, bob = _user(conn, "extract-block-a"), _user(conn, "extract-block-b")
    area, topic = _shared_topic(conn)
    payload = _hashed_payload(area, topic, "hash-private")
    alice_first = _run_payload(
        conn,
        alice,
        payload,
        {"blocks": [{"id": 1, "concepts": [_concept("Cell division", "Cell division")]}]},
    )
    alice_concept = alice_first["blocks"][0]["concepts"][0]["conceptId"]

    bob_rescan = _run_payload(
        conn,
        bob,
        payload,
        {"blocks": [{"id": 1, "concepts": [_concept("Cell split", "Cell split")]}]},
    )
    assert bob_rescan["blocks"][0]["concepts"][0]["conceptId"] != alice_concept


def test_engine_is_copied_through_and_provider_model_are_absent(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "extract-engine")
    area, topic = _shared_topic(conn)
    worker = {
        "engine": "cloud",
        "blocks": [{"id": 1, "concepts": [_concept("Mitosis", "Mitosis")]}],
    }
    output = _run(conn, alice, area, topic, [(1, TEACHABLE)], worker)
    assert output["engine"] == "cloud"
    assert "provider" not in output
    assert "model" not in output


def test_old_output_with_provider_and_model_drops_them_and_no_vendor_name(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "extract-old-output")
    area, topic = _shared_topic(conn)
    worker = {
        "provider": "anthropic",
        "model": "claude-old-model",
        "blocks": [{"id": 1, "concepts": []}],
    }
    output = _run(conn, alice, area, topic, [(1, TEACHABLE)], worker)
    assert "provider" not in output
    assert "model" not in output
    assert "anthropic" not in json.dumps(output)
    assert "claude-old-model" not in json.dumps(output)


def test_unmarked_concept_state_is_new_never_null(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "extract-state-new")
    area, topic = _shared_topic(conn)
    _shared_concept(conn, topic, "Mitosis")
    worker = {
        "blocks": [
            {
                "id": 1,
                "concepts": [
                    _concept("Mitosis", "Mitosis"),
                    _concept("Cell", "Cell", ["Cell (biology)", "Cell (battery)"]),
                ],
            }
        ]
    }
    output = _run_payload(conn, alice, _hashed_payload(area, topic, "hash-state-new"), worker)
    assert [item["state"] for item in output["blocks"][0]["concepts"]] == ["new", "new"]


def test_remembered_known_concept_comes_back_known_with_stored_word_and_definition(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "extract-known-memory")
    area, topic = _shared_topic(conn)
    mitosis = create_concept(conn, topic, "Mitosis", owner_user_id=alice)
    payload = _hashed_payload(area, topic, "hash-known")
    worker = {
        "blocks": [
            {
                "id": 1,
                "concepts": [
                    {
                        "word": "Splitting",
                        "name": "Mitosis",
                        "definition": "Cell division into two daughter cells.",
                        "candidates": [],
                    }
                ],
            }
        ]
    }
    _run_payload(conn, alice, payload, worker)
    set_concept_mark(conn, alice, mitosis, "known")

    rescan = _run_payload(conn, alice, payload, {"blocks": [{"id": 1, "concepts": []}]})
    item = rescan["blocks"][0]["concepts"][0]
    assert (item["conceptId"], item["state"], item["word"], item["label"]) == (
        mitosis,
        "known",
        "Splitting",
        "Mitosis",
    )
    assert item["definition"] == "Cell division into two daughter cells."


def test_worker_word_is_stored_and_returned_on_rescan(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "extract-word-store")
    area, topic = _shared_topic(conn)
    mitosis = _shared_concept(conn, topic, "Mitosis")
    payload = _hashed_payload(area, topic, "hash-word")
    _run_payload(
        conn,
        alice,
        payload,
        {"blocks": [{"id": 1, "concepts": [_concept("Splitting", "Mitosis")]}]},
    )
    assert page_block_words(conn, alice, payload["page_key"]) == {
        "hash-word": {mitosis: "Splitting"}
    }

    rescan = _run_payload(conn, alice, payload, {"blocks": [{"id": 1, "concepts": []}]})
    assert rescan["blocks"][0]["concepts"][0]["word"] == "Splitting"


def test_first_word_is_kept_when_block_names_one_concept_twice(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "extract-first-word")
    area, topic = _shared_topic(conn)
    mitosis = _shared_concept(conn, topic, "Mitosis")
    payload = _hashed_payload(area, topic, "hash-first-word")
    worker = {
        "blocks": [
            {
                "id": 1,
                "concepts": [_concept("Splitting", "Mitosis"), _concept("Division", "Mitosis")],
            }
        ]
    }
    _run_payload(conn, alice, payload, worker)
    assert page_block_words(conn, alice, payload["page_key"]) == {
        "hash-first-word": {mitosis: "Splitting"}
    }


def test_remembered_block_ignores_other_worker_concepts(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "extract-two-replies")
    area, topic = _shared_topic(conn)
    mitosis = _shared_concept(conn, topic, "Mitosis")
    payload = _hashed_payload(area, topic, "hash-two-replies")
    first = _run_payload(
        conn, alice, payload, {"blocks": [{"id": 1, "concepts": [_concept("Mitosis", "Mitosis")]}]}
    )
    second = _run_payload(
        conn, alice, payload, {"blocks": [{"id": 1, "concepts": [_concept("Meiosis", "Meiosis")]}]}
    )
    summary = [(item["conceptId"], item["state"]) for item in first["blocks"][0]["concepts"]]
    assert summary == [(mitosis, "new")]
    assert [
        (item["conceptId"], item["state"]) for item in second["blocks"][0]["concepts"]
    ] == summary


def test_remembered_concept_without_stored_word_returns_its_label(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "extract-label-fallback")
    area, topic = _shared_topic(conn)
    mitosis = _shared_concept(conn, topic, "Mitosis")
    payload = _hashed_payload(area, topic, "hash-label-fallback")
    remember_block_concepts(conn, alice, payload["page_key"], "hash-label-fallback", [mitosis])
    rescan = _run_payload(conn, alice, payload, {"blocks": [{"id": 1, "concepts": []}]})
    item = rescan["blocks"][0]["concepts"][0]
    assert item["conceptId"] == mitosis
    assert item["word"] == "Mitosis"


def test_ignored_remembered_concept_is_left_out_on_rescan(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "extract-ignore-after")
    area, topic = _shared_topic(conn)
    mitosis = _shared_concept(conn, topic, "Mitosis")
    meiosis = _shared_concept(conn, topic, "Meiosis")
    payload = _hashed_payload(area, topic, "hash-ignore-after")
    _run_payload(
        conn,
        alice,
        payload,
        {
            "blocks": [
                {
                    "id": 1,
                    "concepts": [_concept("Mitosis", "Mitosis"), _concept("Meiosis", "Meiosis")],
                }
            ]
        },
    )
    ignore_concept(conn, alice, mitosis)
    rescan = _run_payload(conn, alice, payload, {"blocks": [{"id": 1, "concepts": []}]})
    assert [item["conceptId"] for item in rescan["blocks"][0]["concepts"]] == [meiosis]


def test_pending_which_one_item_is_added_to_remembered_block(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "extract-pending-join")
    area, topic = _shared_topic(conn)
    mitosis = _shared_concept(conn, topic, "Mitosis")
    payload = _hashed_payload(area, topic, "hash-pending-join")
    _run_payload(
        conn, alice, payload, {"blocks": [{"id": 1, "concepts": [_concept("Mitosis", "Mitosis")]}]}
    )
    ambiguous = _run_payload(
        conn,
        alice,
        payload,
        {
            "blocks": [
                {
                    "id": 1,
                    "concepts": [_concept("Cell", "Cell", ["Cell (biology)", "Cell (battery)"])],
                }
            ]
        },
    )
    concepts = ambiguous["blocks"][0]["concepts"]
    assert [item["conceptId"] for item in concepts] == [mitosis, None]
    assert concepts[1]["candidates"] != []
    assert block_concepts(conn, alice, payload["page_key"], "hash-pending-join") == [mitosis]


def test_answered_which_one_item_joins_remembered_block(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "extract-answered-join")
    area, topic = _shared_topic(conn)
    mitosis = _shared_concept(conn, topic, "Mitosis")
    meiosis = _shared_concept(conn, topic, "Meiosis")
    payload = _hashed_payload(area, topic, "hash-answered-join")
    _run_payload(
        conn,
        alice,
        payload,
        {"blocks": [{"id": 1, "concepts": [_concept("Splitting", "Mitosis")]}]},
    )
    remember_choice(conn, alice, topic, "Cell", meiosis)
    answered = _run_payload(
        conn,
        alice,
        payload,
        {
            "blocks": [
                {
                    "id": 1,
                    "concepts": [_concept("Cell", "Cell", ["Cell (biology)", "Cell (battery)"])],
                }
            ]
        },
    )
    assert [item["conceptId"] for item in answered["blocks"][0]["concepts"]] == [mitosis, meiosis]
    assert block_concepts(conn, alice, payload["page_key"], "hash-answered-join") == [
        mitosis,
        meiosis,
    ]
    assert page_block_words(conn, alice, payload["page_key"]) == {
        "hash-answered-join": {mitosis: "Splitting", meiosis: "Cell"}
    }


@pytest.mark.parametrize(
    ("extra", "expected"),
    [
        pytest.param({"bad_lines": 2}, 2, id="integer-copied"),
        pytest.param({}, 0, id="missing-reads-zero"),
    ],
)
def test_bad_lines_is_copied_and_missing_reads_zero(
    conn: psycopg.Connection[Any], extra: dict[str, Any], expected: int
) -> None:
    alice = _user(conn, "extract-bad-lines")
    area, topic = _shared_topic(conn)
    worker = {"blocks": [{"id": 1, "concepts": []}], **extra}
    output = _run(conn, alice, area, topic, [(1, TEACHABLE)], worker)
    assert output["bad_lines"] == expected


@pytest.mark.parametrize("value", ["2", True], ids=["text", "bool"])
def test_non_integer_bad_lines_is_rejected(conn: psycopg.Connection[Any], value: object) -> None:
    alice = _user(conn, "extract-bad-lines-type")
    area, topic = _shared_topic(conn)
    worker = {"blocks": [{"id": 1, "concepts": []}], "bad_lines": value}
    with pytest.raises(ValueError, match="bad_lines must be an integer"):
        _run(conn, alice, area, topic, [(1, TEACHABLE)], worker)


def test_block_with_no_concept_and_no_memory_has_no_concepts_flag(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "extract-no-concepts")
    area, topic = _shared_topic(conn)
    worker = {"blocks": [{"id": 1, "concepts": []}]}
    output = _run(conn, alice, area, topic, [(1, TEACHABLE)], worker)
    assert output["blocks"][0]["noConcepts"] is True


def test_skipped_block_has_no_concepts_flag(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "extract-skipped-flag")
    area, topic = _shared_topic(conn)
    worker = {"blocks": [{"id": 1, "concepts": []}]}
    output = _run(conn, alice, area, topic, [(1, PHONE)], worker)
    assert "noConcepts" not in output["blocks"][0]


def test_block_with_all_concepts_ignored_has_no_concepts_flag(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "extract-ignored-flag")
    area, topic = _shared_topic(conn)
    mitosis = _shared_concept(conn, topic, "Mitosis")
    ignore_concept(conn, alice, mitosis)
    worker = {"blocks": [{"id": 1, "concepts": [_concept("Mitosis", "Mitosis")]}]}
    output = _run(conn, alice, area, topic, [(1, TEACHABLE)], worker)
    assert output["blocks"][0]["concepts"] == []
    assert "noConcepts" not in output["blocks"][0]


def test_block_with_bad_lines_has_no_concepts_flag(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "extract-bad-flag")
    area, topic = _shared_topic(conn)
    worker = {"bad_lines": 1, "blocks": [{"id": 1, "concepts": []}]}
    output = _run(conn, alice, area, topic, [(1, TEACHABLE)], worker)
    assert "noConcepts" not in output["blocks"][0]
