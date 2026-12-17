"""Source-read output hook: validate concept names, match the taxonomy, resolve concepts, rewrite the output."""

from __future__ import annotations

import json
from collections.abc import Iterator
from datetime import UTC, datetime
from typing import Any

import psycopg
import pytest
from fastapi.testclient import TestClient
from kata_core.jobs.queue import Job, claim_next, enqueue, get_job
from kata_core.planning.job_kinds import OUTPUT_HOOKS, SOURCE_READ_KIND
from kata_core.planning.source_read import SOURCE_READ_MAX_CONCEPTS, source_read_output_hook
from kata_core.storage.concepts import ignore_concept
from kata_core.storage.taxonomy import ensure_category, ensure_topic
from support.oidc import bearer_for
from support.scratch_db import ScratchDatabase

T0 = datetime(2026, 1, 1, 12, 0, 0, tzinfo=UTC)
TRACK_ID = 1
BODY = "Cells divide by mitosis, and a nucleus holds the genes."


@pytest.fixture
def conn(db: ScratchDatabase) -> Iterator[psycopg.Connection[Any]]:
    with db.connect() as connection:
        yield connection


def _user(conn: psycopg.Connection[Any], name: str) -> int:
    row = conn.execute("INSERT INTO users (name) VALUES (%s) RETURNING id", (name,)).fetchone()
    assert row is not None
    return int(row[0])


def _leased_job(conn: psycopg.Connection[Any], user_id: int) -> Job:
    payload = json.dumps({"track_id": TRACK_ID, "body": BODY})
    job_id = enqueue(conn, user_id, payload, kind=SOURCE_READ_KIND)
    job = claim_next(conn, user_id, T0, 60, kinds=(SOURCE_READ_KIND,))
    assert job is not None and job.id == job_id
    return job


def _run(conn: psycopg.Connection[Any], user_id: int, output: dict[str, Any]) -> dict[str, Any]:
    job = _leased_job(conn, user_id)
    source_read_output_hook(conn, job, output)
    stored = get_job(conn, job.id, user_id)
    assert stored is not None and stored.output is not None
    return stored.output


def _concept(area: str, topic: str, name: str) -> dict[str, Any]:
    return {"area": area, "topic": topic, "name": name}


def _shared_topic(conn: psycopg.Connection[Any], area: str, topic: str) -> int:
    category = ensure_category(conn, area)
    return ensure_topic(conn, category, topic, owner_user_id=None)


def test_registry_maps_source_read_to_hook() -> None:
    assert OUTPUT_HOOKS[SOURCE_READ_KIND] is source_read_output_hook


def test_source_read_kind_is_worker_only_for_interactive_users(
    client: TestClient, db: ScratchDatabase
) -> None:
    """An interactive user cannot enqueue track.source_read: the core answers 403 and queues nothing."""
    headers = bearer_for(db, "source-read-ana")
    resp = client.post("/jobs", json={"kind": SOURCE_READ_KIND, "payload": "{}"}, headers=headers)
    assert resp.status_code == 403


def test_new_area_topic_and_concept_are_created_and_returned(conn: psycopg.Connection[Any]) -> None:
    user = _user(conn, "source-new")
    output = _run(conn, user, {"concepts": [_concept("Biology", "Cells", "Mitosis")]})
    assert output["dropped"] == 0
    assert len(output["rows"]) == 1
    row = output["rows"][0]
    assert (row["area"], row["topic"], row["label"]) == ("Biology", "Cells", "Mitosis")
    assert isinstance(row["id"], int)


def test_existing_visible_topic_in_other_case_reuses_its_id(conn: psycopg.Connection[Any]) -> None:
    user = _user(conn, "source-case")
    topic_id = _shared_topic(conn, "Biology", "Cells")
    output = _run(conn, user, {"concepts": [_concept("biology", "CELLS", "Nucleus")]})
    assert output["rows"][0]["topic"] == "Cells"
    assert output["rows"][0]["area"] == "Biology"
    concept_id = output["rows"][0]["id"]
    rerun = _run(conn, user, {"concepts": [_concept("BIOLOGY", "cells", "Nucleus")]})
    assert rerun["rows"][0]["id"] == concept_id
    row = conn.execute("SELECT topic_id FROM concepts WHERE id = %s", (concept_id,)).fetchone()
    assert row is not None and row[0] == topic_id


@pytest.mark.parametrize(
    "bad_name",
    [
        pytest.param("Cell\x07wall", id="control-character"),
        pytest.param("Zero\u200bwidth", id="format-character"),
        pytest.param("   ", id="blank"),
        pytest.param("Cell\ud800wall", id="lone-surrogate"),
        pytest.param("a" * 121, id="over-120-characters"),
        pytest.param(42, id="non-string"),
    ],
)
def test_invalid_name_is_dropped_and_counted(conn: psycopg.Connection[Any], bad_name: Any) -> None:
    user = _user(conn, "source-invalid")
    entries = [_concept("Biology", "Cells", bad_name), _concept("Biology", "Cells", "Mitosis")]
    output = _run(conn, user, {"concepts": entries})
    assert output["dropped"] == 1
    assert [row["label"] for row in output["rows"]] == ["Mitosis"]


def test_entry_with_missing_field_is_dropped_and_counted(conn: psycopg.Connection[Any]) -> None:
    user = _user(conn, "source-missing")
    output = _run(conn, user, {"concepts": [{"area": "Biology", "topic": "Cells"}]})
    assert output == {"rows": [], "dropped": 1}


def test_empty_string_field_is_dropped_and_counted(conn: psycopg.Connection[Any]) -> None:
    user = _user(conn, "source-empty-field")
    entries = [_concept("", "Cells", "Mitosis"), _concept("Biology", "Cells", "Meiosis")]
    output = _run(conn, user, {"concepts": entries})
    assert output["dropped"] == 1
    assert [row["label"] for row in output["rows"]] == ["Meiosis"]


def test_area_matches_stored_category_ignoring_case(conn: psycopg.Connection[Any]) -> None:
    user = _user(conn, "source-area-case")
    ensure_category(conn, "Biology")
    output = _run(conn, user, {"concepts": [_concept("biology", "Genetics", "Mitosis")]})
    categories = conn.execute(
        "SELECT count(*) FROM categories WHERE lower(name) = 'biology'"
    ).fetchone()
    assert categories is not None and categories[0] == 1
    assert [row["area"] for row in output["rows"]] == ["Biology"]


def test_more_than_cap_gives_at_most_cap_rows(conn: psycopg.Connection[Any]) -> None:
    user = _user(conn, "source-cap")
    total = SOURCE_READ_MAX_CONCEPTS + 1
    entries = [_concept("Biology", "Cells", f"Concept {index}") for index in range(total)]
    output = _run(conn, user, {"concepts": entries})
    assert len(output["rows"]) == SOURCE_READ_MAX_CONCEPTS
    assert output["dropped"] == 1


def test_ignored_concept_is_left_out(conn: psycopg.Connection[Any]) -> None:
    user = _user(conn, "source-ignored")
    first = _run(conn, user, {"concepts": [_concept("Biology", "Cells", "Mitosis")]})
    ignore_concept(conn, user, first["rows"][0]["id"])
    output = _run(conn, user, {"concepts": [_concept("Biology", "Cells", "Mitosis")]})
    assert output == {"rows": [], "dropped": 0}


def test_second_run_of_same_output_gives_same_ids(conn: psycopg.Connection[Any]) -> None:
    user = _user(conn, "source-twice")
    entries = [_concept("Biology", "Cells", "Mitosis"), _concept("Biology", "Cells", "Nucleus")]
    first = _run(conn, user, {"concepts": entries})
    second = _run(conn, user, {"concepts": entries})
    assert [row["id"] for row in second["rows"]] == [row["id"] for row in first["rows"]]


def test_duplicate_concept_is_listed_once(conn: psycopg.Connection[Any]) -> None:
    user = _user(conn, "source-dup")
    entries = [_concept("Biology", "Cells", "Mitosis"), _concept("Biology", "Cells", "mitosis")]
    output = _run(conn, user, {"concepts": entries})
    assert len(output["rows"]) == 1


def test_empty_concepts_gives_empty_rows(conn: psycopg.Connection[Any]) -> None:
    user = _user(conn, "source-empty")
    assert _run(conn, user, {"concepts": []}) == {"rows": [], "dropped": 0}


def test_payload_without_track_id_raises(conn: psycopg.Connection[Any]) -> None:
    user = _user(conn, "source-payload")
    job_id = enqueue(conn, user, json.dumps({"body": BODY}), kind=SOURCE_READ_KIND)
    job = claim_next(conn, user, T0, 60, kinds=(SOURCE_READ_KIND,))
    assert job is not None and job.id == job_id
    with pytest.raises(ValueError, match="track_id"):
        source_read_output_hook(conn, job, {"concepts": []})


def test_unleased_job_raises_lookup_error(conn: psycopg.Connection[Any]) -> None:
    user = _user(conn, "source-unleased")
    job_id = enqueue(
        conn, user, json.dumps({"track_id": TRACK_ID, "body": BODY}), kind=SOURCE_READ_KIND
    )
    job = get_job(conn, job_id, user)
    assert job is not None
    with pytest.raises(LookupError):
        source_read_output_hook(conn, job, {"concepts": []})
