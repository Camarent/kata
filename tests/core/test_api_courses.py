"""API courses: queue from gaps or named concepts, paging, read, delete, feature gate, against a real migrated Postgres."""

from __future__ import annotations

import json
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from kata_core.config import Config
from kata_core.jobs.queue import get_job
from kata_core.learn import client as learn_client
from kata_core.trainer import unpublish
from support.oidc import bearer_for
from support.scratch_db import ScratchDatabase

NOW = datetime.now(UTC)  # the API checks tokens against the real clock


def _token_for(client: TestClient, db: ScratchDatabase, cfg: Config, name: str) -> dict[str, str]:
    """Create user `name`, sign in the user, return the bearer header for it."""
    return bearer_for(db, name)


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


def _create(
    client: TestClient, headers: dict[str, str], body: dict[str, object]
) -> dict[str, object]:
    resp = client.post("/v1/courses", json=body, headers=headers)
    assert resp.status_code == 202, resp.text
    result: dict[str, object] = resp.json()
    return result


def test_create_without_concepts_selects_gaps_and_queues_job(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = _token_for(client, db, cfg, "ana")
    topic = _shared_topic(client, headers, "Python")
    first = _concept(client, headers, topic, "lists")
    second = _concept(client, headers, topic, "dicts")

    body = _create(client, headers, {"title": "Basics"})

    assert body["status"] == "queued"
    assert body["title"] == "Basics"
    assert body["concept_ids"] == [first, second]
    with db.connect() as conn:
        job = conn.execute(
            "SELECT kind, status, payload FROM jobs WHERE id = %s", (body["job_id"],)
        ).fetchone()
        course = conn.execute(
            "SELECT status, concept_ids FROM course WHERE id = %s", (body["id"],)
        ).fetchone()
    assert job is not None and course is not None
    assert job[0] == "course.generate"
    assert job[1] == "queued"
    assert json.loads(job[2]) == {
        "course_id": body["id"],
        "concepts": [
            {"id": first, "label": "lists", "start_rung": 0},
            {"id": second, "label": "dicts", "start_rung": 0},
        ],
    }
    assert course[0] == "queued"
    assert list(course[1]) == [first, second]


def test_job_payload_carries_each_concepts_own_definition_cut_to_200(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = _token_for(client, db, cfg, "ana")
    python = _shared_topic(client, headers, "Python")
    go = _shared_topic(client, headers, "Go")
    py_basics = _concept(client, headers, python, "basics")
    go_basics = _concept(client, headers, go, "basics")
    long_definition = "d" * 250
    with db.connect() as conn:
        conn.execute(
            "UPDATE concepts SET definition = %s WHERE id = %s", (long_definition, py_basics)
        )
        conn.execute("UPDATE concepts SET definition = %s WHERE id = %s", ("Go basics", go_basics))

    body = _create(client, headers, {"title": "Mixed"})

    with db.connect() as conn:
        job = conn.execute("SELECT payload FROM jobs WHERE id = %s", (body["job_id"],)).fetchone()
    assert job is not None
    by_id = {item["id"]: item for item in json.loads(job[0])["concepts"]}
    assert by_id[py_basics]["description"] == "d" * 200
    assert by_id[go_basics]["description"] == "Go basics"


def test_known_concepts_are_not_gaps(client: TestClient, db: ScratchDatabase, cfg: Config) -> None:
    headers = _token_for(client, db, cfg, "ana")
    topic = _shared_topic(client, headers, "Python")
    known = _concept(client, headers, topic, "lists")
    gap = _concept(client, headers, topic, "dicts")
    resp = client.put(f"/concepts/{known}/mark", json={"state": "known"}, headers=headers)
    assert resp.status_code == 200

    body = _create(client, headers, {"title": "gaps"})

    assert body["concept_ids"] == [gap]


def test_named_concepts_are_used_as_given_except_known_ones(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = _token_for(client, db, cfg, "ana")
    topic = _shared_topic(client, headers, "Python")
    known = _concept(client, headers, topic, "lists")
    named = _concept(client, headers, topic, "dicts")
    resp = client.put(f"/concepts/{known}/mark", json={"state": "known"}, headers=headers)
    assert resp.status_code == 200

    body = _create(client, headers, {"title": "named", "concept_ids": [known, named]})

    assert body["concept_ids"] == [named]


def test_named_known_concepts_only_are_422_and_store_nothing(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = _token_for(client, db, cfg, "ana")
    topic = _shared_topic(client, headers, "Python")
    known = _concept(client, headers, topic, "lists")
    _concept(client, headers, topic, "dicts")
    resp = client.put(f"/concepts/{known}/mark", json={"state": "known"}, headers=headers)
    assert resp.status_code == 200

    resp = client.post(
        "/v1/courses", json={"title": "only known", "concept_ids": [known]}, headers=headers
    )

    assert resp.status_code == 422
    assert resp.json()["detail"]["code"] == "nothing_to_study"
    with db.connect() as conn:
        count = conn.execute("SELECT count(*) FROM course").fetchone()
    assert count is not None and count[0] == 0


def test_course_from_list_leaves_out_known_concepts(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = _token_for(client, db, cfg, "ana")
    topic = _shared_topic(client, headers, "Python")
    known = _concept(client, headers, topic, "lists")
    other = _concept(client, headers, topic, "dicts")
    resp = client.put(f"/concepts/{known}/mark", json={"state": "known"}, headers=headers)
    assert resp.status_code == 200
    resp = client.post("/v1/lists", json={"name": "basics"}, headers=headers)
    assert resp.status_code == 200
    list_id = resp.json()["id"]
    client.post(
        f"/v1/lists/{list_id}/concepts", json={"concept_ids": [known, other]}, headers=headers
    )

    resp = client.post(f"/v1/lists/{list_id}/course", json={"title": "From list"}, headers=headers)

    assert resp.status_code == 202, resp.text
    assert resp.json()["concept_ids"] == [other]


def test_no_gaps_is_422_and_stores_nothing(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = _token_for(client, db, cfg, "ana")

    resp = client.post("/v1/courses", json={}, headers=headers)

    assert resp.status_code == 422
    with db.connect() as conn:
        count = conn.execute("SELECT count(*) FROM course").fetchone()
    assert count is not None and count[0] == 0


def test_unknown_or_foreign_concept_id_is_422(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana = _token_for(client, db, cfg, "ana")
    ben = _token_for(client, db, cfg, "ben")
    topic = _shared_topic(client, ana, "Python")
    private = _concept(client, ben, topic, "private to ben")

    assert (
        client.post("/v1/courses", json={"concept_ids": [999999]}, headers=ana).status_code == 422
    )
    assert (
        client.post("/v1/courses", json={"concept_ids": [private]}, headers=ana).status_code == 422
    )
    with db.connect() as conn:
        count = conn.execute("SELECT count(*) FROM course").fetchone()
    assert count is not None and count[0] == 0


def test_list_pages_newest_first(client: TestClient, db: ScratchDatabase, cfg: Config) -> None:
    headers = _token_for(client, db, cfg, "ana")
    topic = _shared_topic(client, headers, "Python")
    _concept(client, headers, topic, "lists")
    older = _create(
        client,
        headers,
        {"title": "older", "concept_ids": [_concept(client, headers, topic, "dicts")]},
    )
    newer = _create(
        client,
        headers,
        {"title": "newer", "concept_ids": [_concept(client, headers, topic, "sets")]},
    )

    first = client.get("/v1/courses?limit=1", headers=headers).json()
    assert [item["id"] for item in first["items"]] == [newer["id"]]
    assert first["next_before_id"] == newer["id"]

    second = client.get(f"/v1/courses?limit=1&before_id={newer['id']}", headers=headers).json()
    assert [item["id"] for item in second["items"]] == [older["id"]]
    assert second["next_before_id"] == older["id"]

    last = client.get(f"/v1/courses?limit=5&before_id={older['id']}", headers=headers).json()
    assert last == {
        "items": [],
        "next_before_id": None,
        "limit": cfg.get("trainer", "max_courses_per_user"),
        "total": 2,
    }


def _limit(client: TestClient, monkeypatch: pytest.MonkeyPatch, cfg: Config, limit: int) -> None:
    """Set the course limit on this test's app only; monkeypatch restores the app config after the test."""
    trainer = {**cfg.sections["trainer"], "max_courses_per_user": limit}
    monkeypatch.setattr(client.app.state, "cfg", Config({**cfg.sections, "trainer": trainer}))


def _job_count(db: ScratchDatabase) -> int:
    with db.connect() as conn:
        row = conn.execute("SELECT count(*) FROM jobs WHERE kind = 'course.generate'").fetchone()
    assert row is not None
    return int(row[0])


def test_course_limit_is_409_and_queues_nothing(
    client: TestClient, db: ScratchDatabase, cfg: Config, monkeypatch: pytest.MonkeyPatch
) -> None:
    headers = _token_for(client, db, cfg, "ana")
    topic = _shared_topic(client, headers, "Python")
    concept = _concept(client, headers, topic, "lists")
    _limit(client, monkeypatch, cfg, 1)
    _create(client, headers, {"title": "First", "concept_ids": [concept]})
    jobs_before = _job_count(db)

    resp = client.post(
        "/v1/courses", json={"title": "Second", "concept_ids": [concept]}, headers=headers
    )

    assert resp.status_code == 409
    assert resp.json()["detail"]["code"] == "course_limit"
    assert _job_count(db) == jobs_before
    with db.connect() as conn:
        row = conn.execute("SELECT count(*) FROM course").fetchone()
    assert row is not None and row[0] == 1


def test_zero_limit_is_unlimited(
    client: TestClient, db: ScratchDatabase, cfg: Config, monkeypatch: pytest.MonkeyPatch
) -> None:
    headers = _token_for(client, db, cfg, "ana")
    topic = _shared_topic(client, headers, "Python")
    concept = _concept(client, headers, topic, "lists")
    _limit(client, monkeypatch, cfg, 0)
    for title in ("First", "Second", "Third"):
        _create(client, headers, {"title": title, "concept_ids": [concept]})
    with db.connect() as conn:
        row = conn.execute("SELECT count(*) FROM course").fetchone()
    assert row is not None and row[0] == 3


def test_taken_title_is_409_name_taken_and_queues_nothing(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = _token_for(client, db, cfg, "ana")
    topic = _shared_topic(client, headers, "Python")
    concept = _concept(client, headers, topic, "lists")
    _create(client, headers, {"title": "Basics", "concept_ids": [concept]})
    jobs_before = _job_count(db)

    resp = client.post(
        "/v1/courses", json={"title": "  BASICS ", "concept_ids": [concept]}, headers=headers
    )

    assert resp.status_code == 409
    assert resp.json()["detail"]["code"] == "course_name_taken"
    assert _job_count(db) == jobs_before


def test_empty_title_is_422_and_queues_nothing(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = _token_for(client, db, cfg, "ana")
    topic = _shared_topic(client, headers, "Python")
    concept = _concept(client, headers, topic, "lists")
    jobs_before = _job_count(db)

    resp = client.post(
        "/v1/courses", json={"title": "   ", "concept_ids": [concept]}, headers=headers
    )

    assert resp.status_code == 422
    assert resp.json()["detail"]["code"] == "course_title_empty"
    assert _job_count(db) == jobs_before


def test_list_shows_limit_and_total_of_any_status(
    client: TestClient, db: ScratchDatabase, cfg: Config, monkeypatch: pytest.MonkeyPatch
) -> None:
    headers = _token_for(client, db, cfg, "ana")
    topic = _shared_topic(client, headers, "Python")
    concept = _concept(client, headers, topic, "lists")
    _limit(client, monkeypatch, cfg, 3)
    _create(client, headers, {"title": "First", "concept_ids": [concept]})

    page = client.get("/v1/courses", headers=headers).json()

    assert page["limit"] == 3
    assert page["total"] == 1
    assert page["items"][0]["status"] == "queued"


def test_list_before_id_out_of_range_is_422(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = _token_for(client, db, cfg, "ana")
    assert client.get("/v1/courses?before_id=0", headers=headers).status_code == 422
    assert (
        client.get("/v1/courses?before_id=99999999999999999999", headers=headers).status_code == 422
    )


def test_list_limit_out_of_range_is_422(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = _token_for(client, db, cfg, "ana")
    assert client.get("/v1/courses?limit=0", headers=headers).status_code == 422
    assert client.get("/v1/courses?limit=101", headers=headers).status_code == 422


def test_get_own_course_and_hide_others(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana = _token_for(client, db, cfg, "ana")
    ben = _token_for(client, db, cfg, "ben")
    topic = _shared_topic(client, ana, "Python")
    course = _create(
        client, ana, {"title": "lists", "concept_ids": [_concept(client, ana, topic, "lists")]}
    )

    own = client.get(f"/v1/courses/{course['id']}", headers=ana)
    assert own.status_code == 200
    assert own.json()["id"] == course["id"]
    assert own.json()["status"] == "queued"

    assert client.get(f"/v1/courses/{course['id']}", headers=ben).status_code == 404
    assert client.get("/v1/courses/999999", headers=ana).status_code == 404


def test_delete_own_course_and_refuse_others(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana = _token_for(client, db, cfg, "ana")
    ben = _token_for(client, db, cfg, "ben")
    topic = _shared_topic(client, ana, "Python")
    course = _create(
        client, ana, {"title": "lists", "concept_ids": [_concept(client, ana, topic, "lists")]}
    )

    assert client.delete(f"/v1/courses/{course['id']}", headers=ben).status_code == 404
    with db.connect() as conn:
        still = conn.execute(
            "SELECT count(*) FROM course WHERE id = %s", (course["id"],)
        ).fetchone()
    assert still is not None and still[0] == 1

    assert client.delete(f"/v1/courses/{course['id']}", headers=ana).status_code == 204
    assert client.get(f"/v1/courses/{course['id']}", headers=ana).status_code == 404
    assert client.delete(f"/v1/courses/{course['id']}", headers=ana).status_code == 404


def test_feature_off_is_404(client: TestClient, db: ScratchDatabase, cfg: Config) -> None:
    headers = _token_for(client, db, cfg, "ana")
    client.app.state.cfg = Config(
        sections={**cfg.sections, "trainer": {**cfg.sections["trainer"], "enabled": False}}
    )

    for resp in (
        client.post("/v1/courses", json={}, headers=headers),
        client.get("/v1/courses", headers=headers),
        client.get("/v1/courses/1", headers=headers),
        client.delete("/v1/courses/1", headers=headers),
    ):
        assert resp.status_code == 404
        assert resp.json() == {"detail": "feature disabled: trainer"}


def _rung_job(db: ScratchDatabase, job_id: object) -> dict[str, object]:
    with db.connect() as conn:
        row = conn.execute("SELECT payload FROM jobs WHERE id = %s", (job_id,)).fetchone()
    assert row is not None
    payload: dict[str, object] = json.loads(row[0])
    return payload


def _mark(client: TestClient, headers: dict[str, str], concept: int, state: str) -> None:
    resp = client.put(f"/concepts/{concept}/mark", json={"state": state}, headers=headers)
    assert resp.status_code == 200


def test_learning_concept_starts_at_requested_rung(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = _token_for(client, db, cfg, "ana")
    topic = _shared_topic(client, headers, "Python")
    learning = _concept(client, headers, topic, "lists")
    new = _concept(client, headers, topic, "dicts")
    known = _concept(client, headers, topic, "sets")
    _mark(client, headers, learning, "learning")
    _mark(client, headers, known, "known")

    body = _create(
        client,
        headers,
        {"title": "rungs", "concept_ids": [learning, new, known], "learning_rung": 1},
    )

    assert body["concept_ids"] == [learning, new]
    with db.connect() as conn:
        rung = conn.execute(
            "SELECT learning_rung FROM course WHERE id = %s", (body["id"],)
        ).fetchone()
    assert rung is not None and rung[0] == 1
    assert _rung_job(db, body["job_id"])["concepts"] == [
        {"id": learning, "label": "lists", "start_rung": 1},
        {"id": new, "label": "dicts", "start_rung": 0},
    ]


def test_omitted_learning_rung_takes_config_default(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = _token_for(client, db, cfg, "ana")
    topic = _shared_topic(client, headers, "Python")
    learning = _concept(client, headers, topic, "lists")
    _mark(client, headers, learning, "learning")

    body = _create(client, headers, {"title": "default", "concept_ids": [learning]})

    default = int(cfg.get("trainer", "learning_start_rung"))
    with db.connect() as conn:
        rung = conn.execute(
            "SELECT learning_rung FROM course WHERE id = %s", (body["id"],)
        ).fetchone()
    assert rung is not None and rung[0] == default
    assert _rung_job(db, body["job_id"])["concepts"] == [
        {"id": learning, "label": "lists", "start_rung": default}
    ]


@pytest.mark.parametrize("rung", [-1, 4])
def test_learning_rung_out_of_range_is_422_and_queues_nothing(
    client: TestClient, db: ScratchDatabase, cfg: Config, rung: int
) -> None:
    headers = _token_for(client, db, cfg, "ana")
    topic = _shared_topic(client, headers, "Python")
    concept = _concept(client, headers, topic, "lists")

    resp = client.post(
        "/v1/courses",
        json={"title": "bad", "concept_ids": [concept], "learning_rung": rung},
        headers=headers,
    )

    assert resp.status_code == 422
    assert _job_count(db) == 0


def test_course_out_carries_version_one_then_two_after_regenerate(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    headers = _token_for(client, db, cfg, "ana")
    concept = _concept(client, headers, _shared_topic(client, headers, "Python"), "lists")
    course = _create(client, headers, {"title": "lists", "concept_ids": [concept]})
    course_id = int(str(course["id"]))
    assert course["version"] == 1
    assert client.get(f"/v1/courses/{course_id}", headers=headers).json()["version"] == 1

    with db.connect() as conn:
        conn.execute("UPDATE course SET status = 'ready' WHERE id = %s", (course_id,))
    resp = client.post(f"/v1/courses/{course_id}/regenerate", headers=headers)
    assert resp.status_code == 202, resp.text

    assert client.get(f"/v1/courses/{course_id}", headers=headers).json()["version"] == 2


class _FakeLearn:
    """Answers the learn platform's calls with `status`, or raises `exc`; records each (method, url)."""

    def __init__(self, status: int = 200, exc: Exception | None = None) -> None:
        self.status = status
        self.exc = exc
        self.seen: list[tuple[str, str]] = []

    def request(self, method: str, url: str, **kwargs: Any) -> httpx.Response:
        self.seen.append((method, url))
        if self.exc is not None:
            raise self.exc
        return httpx.Response(self.status, json={})


class _FakeToken:
    def __init__(
        self, cfg: Config, client_id: str, scope: str, resource: str, *, audience: str = ""
    ) -> None:
        self.scope = scope

    def get(self) -> str:
        return "tok"


def _learn_on(
    client: TestClient, cfg: Config, monkeypatch: pytest.MonkeyPatch, fake: _FakeLearn
) -> Config:
    """Turn the learn integration on against `fake`; the cfg change lives on this test's app only."""
    learn = {**cfg.sections["learn_api"], "base_url": "https://learn.test"}
    learn_cfg = Config(sections={**cfg.sections, "learn_api": learn})
    client.app.state.cfg = learn_cfg
    monkeypatch.setattr(
        learn_client.httpx,
        "Client",
        lambda *args, **kwargs: SimpleNamespace(request=fake.request, close=lambda: None),
    )
    monkeypatch.setattr(learn_client, "TokenSource", _FakeToken)
    return learn_cfg


def _learn_id(db: ScratchDatabase, course_id: object) -> str:
    with db.connect() as conn:
        row = conn.execute(
            "SELECT learn_course_id FROM course WHERE id = %s", (course_id,)
        ).fetchone()
    assert row is not None and row[0] is not None
    learn_id: str = row[0]
    return learn_id


def _set_publish_state(db: ScratchDatabase, course_id: object, state: str) -> None:
    with db.connect() as conn:
        conn.execute("UPDATE course SET publish_state = %s WHERE id = %s", (state, course_id))


def test_open_url_only_when_publish_is_ready(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana = _token_for(client, db, cfg, "ana")
    topic = _shared_topic(client, ana, "Python")
    course = _create(
        client, ana, {"title": "lists", "concept_ids": [_concept(client, ana, topic, "lists")]}
    )
    template = str(cfg.get("learn_api", "open_url_template"))

    fresh = client.get(f"/v1/courses/{course['id']}", headers=ana).json()
    assert fresh["publish_state"] == "draft"
    assert fresh["open_url"] is None

    for state in ("queued", "building", "failed"):
        _set_publish_state(db, course["id"], state)
        assert client.get(f"/v1/courses/{course['id']}", headers=ana).json()["open_url"] is None

    _set_publish_state(db, course["id"], "ready")
    learn_id = _learn_id(db, course["id"])
    ready = client.get(f"/v1/courses/{course['id']}", headers=ana).json()
    assert ready["open_url"] == template.format(learn_course_id=learn_id)
    assert ready["open_url"] == f"https://learn.invalid/courses/{learn_id}/"
    listed = client.get("/v1/courses", headers=ana).json()["items"]
    assert [item["open_url"] for item in listed] == [ready["open_url"]]


def test_ready_course_open_url_is_template_output(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    """The open_url the core sends is exactly the learn template filled with the course's learn id."""
    ana = _token_for(client, db, cfg, "ana")
    topic = _shared_topic(client, ana, "Python")
    course = _create(
        client, ana, {"title": "dicts", "concept_ids": [_concept(client, ana, topic, "dicts")]}
    )
    _set_publish_state(db, course["id"], "ready")
    template = str(cfg.get("learn_api", "open_url_template"))

    body = client.get(f"/v1/courses/{course['id']}", headers=ana).json()

    assert body["open_url"] == template.format(learn_course_id=_learn_id(db, course["id"]))


def _run_queued_unpublish(
    db: ScratchDatabase, learn_cfg: Config, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Run every queued `course.unpublish` job, with `learn_cfg` as the process config."""
    monkeypatch.setattr(unpublish, "process_config", lambda: learn_cfg)
    with db.connect() as conn:
        queued = conn.execute(
            "SELECT id, user_id FROM jobs WHERE kind = %s", (unpublish.KIND,)
        ).fetchall()
        for job_id, user_id in queued:
            job = get_job(conn, job_id, user_id)
            assert job is not None
            unpublish.handle(conn, job)


def _unpublish_job_count(db: ScratchDatabase) -> int:
    with db.connect() as conn:
        row = conn.execute(
            "SELECT count(*) FROM jobs WHERE kind = %s", (unpublish.KIND,)
        ).fetchone()
    assert row is not None
    count: int = row[0]
    return count


def test_delete_calls_learn_and_removes_course(
    client: TestClient, db: ScratchDatabase, cfg: Config, monkeypatch: pytest.MonkeyPatch
) -> None:
    ana = _token_for(client, db, cfg, "ana")
    topic = _shared_topic(client, ana, "Python")
    course = _create(
        client, ana, {"title": "lists", "concept_ids": [_concept(client, ana, topic, "lists")]}
    )
    learn_id = _learn_id(db, course["id"])
    fake = _FakeLearn(status=200)
    learn_cfg = _learn_on(client, cfg, monkeypatch, fake)

    assert client.delete(f"/v1/courses/{course['id']}", headers=ana).status_code == 204
    assert fake.seen == []
    assert _unpublish_job_count(db) == 1
    _run_queued_unpublish(db, learn_cfg, monkeypatch)
    assert fake.seen == [("DELETE", f"https://learn.test/api/v1/courses/{learn_id}")]
    assert client.get(f"/v1/courses/{course['id']}", headers=ana).status_code == 404


def test_delete_survives_upstream_500(
    client: TestClient, db: ScratchDatabase, cfg: Config, monkeypatch: pytest.MonkeyPatch
) -> None:
    ana = _token_for(client, db, cfg, "ana")
    topic = _shared_topic(client, ana, "Python")
    course = _create(
        client, ana, {"title": "lists", "concept_ids": [_concept(client, ana, topic, "lists")]}
    )
    fake = _FakeLearn(status=500)
    learn_cfg = _learn_on(client, cfg, monkeypatch, fake)

    assert client.delete(f"/v1/courses/{course['id']}", headers=ana).status_code == 204
    _run_queued_unpublish(db, learn_cfg, monkeypatch)
    assert [method for method, _ in fake.seen] == ["DELETE"]
    assert client.get(f"/v1/courses/{course['id']}", headers=ana).status_code == 404


def test_delete_survives_network_failure(
    client: TestClient, db: ScratchDatabase, cfg: Config, monkeypatch: pytest.MonkeyPatch
) -> None:
    ana = _token_for(client, db, cfg, "ana")
    topic = _shared_topic(client, ana, "Python")
    course = _create(
        client, ana, {"title": "lists", "concept_ids": [_concept(client, ana, topic, "lists")]}
    )
    fake = _FakeLearn(exc=httpx.ConnectError("refused"))
    learn_cfg = _learn_on(client, cfg, monkeypatch, fake)

    assert client.delete(f"/v1/courses/{course['id']}", headers=ana).status_code == 204
    _run_queued_unpublish(db, learn_cfg, monkeypatch)
    assert [method for method, _ in fake.seen] == ["DELETE"]
    assert client.get(f"/v1/courses/{course['id']}", headers=ana).status_code == 404


def test_delete_survives_malformed_learn_base_url(
    client: TestClient, db: ScratchDatabase, cfg: Config, monkeypatch: pytest.MonkeyPatch
) -> None:
    ana = _token_for(client, db, cfg, "ana")
    topic = _shared_topic(client, ana, "Python")
    course = _create(
        client, ana, {"title": "lists", "concept_ids": [_concept(client, ana, topic, "lists")]}
    )
    learn = {**cfg.sections["learn_api"], "base_url": "http://[bad"}
    bad_cfg = Config(sections={**cfg.sections, "learn_api": learn})
    client.app.state.cfg = bad_cfg
    monkeypatch.setattr(learn_client, "TokenSource", _FakeToken)

    assert client.delete(f"/v1/courses/{course['id']}", headers=ana).status_code == 204
    _run_queued_unpublish(db, bad_cfg, monkeypatch)
    assert client.get(f"/v1/courses/{course['id']}", headers=ana).status_code == 404


def test_learn_id_and_delete_url_use_course_prefix(
    client: TestClient, db: ScratchDatabase, cfg: Config, monkeypatch: pytest.MonkeyPatch
) -> None:
    prefixed = Config(
        sections={
            **cfg.sections,
            "learn_api": {**cfg.sections["learn_api"], "course_prefix": "kata-"},
        }
    )
    client.app.state.cfg = prefixed
    ana = _token_for(client, db, cfg, "ana")
    topic = _shared_topic(client, ana, "Python")
    course = _create(
        client, ana, {"title": "lists", "concept_ids": [_concept(client, ana, topic, "lists")]}
    )
    assert _learn_id(db, course["id"]) == f"kata-{course['id']}"
    fake = _FakeLearn(status=200)
    learn_cfg = _learn_on(client, prefixed, monkeypatch, fake)

    assert client.delete(f"/v1/courses/{course['id']}", headers=ana).status_code == 204
    _run_queued_unpublish(db, learn_cfg, monkeypatch)
    assert fake.seen == [("DELETE", f"https://learn.test/api/v1/courses/kata-{course['id']}")]


def test_delete_uses_stored_learn_id_after_course_prefix_change(
    client: TestClient, db: ScratchDatabase, cfg: Config, monkeypatch: pytest.MonkeyPatch
) -> None:
    created_under = Config(
        sections={
            **cfg.sections,
            "learn_api": {**cfg.sections["learn_api"], "course_prefix": "old-"},
        }
    )
    client.app.state.cfg = created_under
    ana = _token_for(client, db, cfg, "ana")
    topic = _shared_topic(client, ana, "Python")
    course = _create(
        client, ana, {"title": "lists", "concept_ids": [_concept(client, ana, topic, "lists")]}
    )
    assert _learn_id(db, course["id"]) == f"old-{course['id']}"
    fake = _FakeLearn(status=200)
    # the operator changes the prefix after the course was created
    learn_cfg = _learn_on(
        client,
        Config(
            sections={
                **cfg.sections,
                "learn_api": {**cfg.sections["learn_api"], "course_prefix": "new-"},
            }
        ),
        monkeypatch,
        fake,
    )

    assert client.delete(f"/v1/courses/{course['id']}", headers=ana).status_code == 204
    _run_queued_unpublish(db, learn_cfg, monkeypatch)
    assert fake.seen == [("DELETE", f"https://learn.test/api/v1/courses/old-{course['id']}")]


def test_delete_without_learn_base_url_makes_no_upstream_call(
    client: TestClient, db: ScratchDatabase, cfg: Config, monkeypatch: pytest.MonkeyPatch
) -> None:
    ana = _token_for(client, db, cfg, "ana")
    topic = _shared_topic(client, ana, "Python")
    course = _create(
        client, ana, {"title": "lists", "concept_ids": [_concept(client, ana, topic, "lists")]}
    )
    fake = _FakeLearn()
    monkeypatch.setattr(
        learn_client.httpx,
        "Client",
        lambda *args, **kwargs: SimpleNamespace(request=fake.request, close=lambda: None),
    )

    assert client.delete(f"/v1/courses/{course['id']}", headers=ana).status_code == 204
    assert _unpublish_job_count(db) == 0
    assert fake.seen == []
    assert client.get(f"/v1/courses/{course['id']}", headers=ana).status_code == 404


def test_routes_need_a_token(client: TestClient) -> None:
    assert client.get("/v1/courses").status_code == 401
    assert client.post("/v1/courses", json={}).status_code == 401
