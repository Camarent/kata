"""course.publish job kind against a fake learn platform: PUT source, poll, mirror state.

The fake answers `LearnClient` through `httpx.request`; tokens come from a fake TokenSource and
the poll delay is a no-op. Jobs and course rows live in the migrated test database.
"""

from __future__ import annotations

import json
from collections.abc import Iterator
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any

import httpx
import psycopg
import pytest
from kata_core.config import Config, process_config
from kata_core.jobs.queue import Job, claim_next, get_job
from kata_core.jobs.runner import Registry, run_once
from kata_core.learn import client as learn_client
from kata_core.trainer import job_kinds, publish
from kata_core.trainer.store import add_files, create_course, get_course, read_files
from support.scratch_db import ScratchDatabase

OWNER = "owner-sub-1"


def _config(base_url: str, **overrides: Any) -> Config:
    learn: dict[str, Any] = {
        "base_url": base_url,
        "token_endpoint": "https://idp.invalid/token",
        "client_id": "kata-client",
        "client_secret_env": "KATA_TEST_UNUSED_SECRET",
        "client_secret_file": "",
        "resource": "",
        "audience": "",
        "topic_stats_scope": "topic-stats:read",
        "publish_scope": "courses:write",
        "publish_client_id": "",
        "token_leeway_seconds": 60,
        "http_timeout_seconds": 2,
        "course_prefix": "pre-",
        "open_url_template": "https://learn.invalid/courses/{learn_course_id}",
        "poll_delay_seconds": 2,
        "poll_max_attempts": 3,
        "topic_stats_path": "/api/v1/courses/{course}/topic-stats",
        "source_path": "/api/v1/courses/{course}/source",
        "build_path": "/api/v1/courses/{course}/build",
        "course_path": "/api/v1/courses/{course}",
        "bundle_max_files": 200,
        "bundle_max_file_bytes": 1048576,
        "bundle_max_total_bytes": 8388608,
    }
    learn.update(overrides)
    return Config(sections={"learn_api": learn, "oidc": {"issuer": ""}})


@dataclass
class FakeLearn:
    """Build states the fake platform reports, in order (the last one repeats), and what it saw."""

    states: list[dict[str, Any]] = field(default_factory=list)
    seen: list[tuple[str, str, Any]] = field(default_factory=list)
    params: list[Any] = field(default_factory=list)

    def request(self, method: str, url: str, **kwargs: Any) -> httpx.Response:
        body = kwargs.get("json")
        self.seen.append((method, url, body))
        self.params.append(kwargs.get("params"))
        if method == "PUT":
            return httpx.Response(200, json={"build_id": "b-1"})
        if method == "GET":
            reply = self.states.pop(0) if len(self.states) > 1 else self.states[0]
            return httpx.Response(200, json=reply)
        raise AssertionError(f"unexpected {method} {url}")


class FakeTokenSource:
    def __init__(
        self, cfg: Config, client_id: str, scope: str, resource: str, *, audience: str = ""
    ) -> None:
        self.scope = scope

    def get(self) -> str:
        return "tok"

    def forget(self) -> None:
        return None


@pytest.fixture(autouse=True)
def _clear_process_config() -> Iterator[None]:
    process_config.cache_clear()
    yield
    process_config.cache_clear()


@pytest.fixture
def conn(db: ScratchDatabase) -> Iterator[psycopg.Connection[Any]]:
    with db.connect() as connection:
        yield connection


@pytest.fixture
def learn(monkeypatch: pytest.MonkeyPatch) -> FakeLearn:
    fake = FakeLearn()
    monkeypatch.setattr(
        learn_client.httpx,
        "Client",
        lambda *args, **kwargs: SimpleNamespace(request=fake.request, close=lambda: None),
    )
    monkeypatch.setattr(learn_client, "TokenSource", FakeTokenSource)
    return fake


def _use_config(monkeypatch: pytest.MonkeyPatch, cfg: Config) -> None:
    monkeypatch.setattr(publish, "process_config", lambda: cfg)


def _owner_course(conn: psycopg.Connection[Any], with_files: bool = True) -> tuple[int, int]:
    row = conn.execute(
        "INSERT INTO users (name, oidc_sub) VALUES (%s, %s) RETURNING id", ("alice", OWNER)
    ).fetchone()
    assert row is not None
    user_id = int(row[0])
    course = create_course(conn, user_id, "algebra", [])
    if with_files:
        add_files(conn, user_id, course.id, {"drafts/0000.json": '{"prompt": "p"}'})
    return user_id, course.id


def _publish_job(conn: psycopg.Connection[Any], user_id: int, payload: dict[str, Any]) -> Job:
    row = conn.execute(
        "INSERT INTO jobs (user_id, payload, status, kind) VALUES (%s, %s, 'leased', %s) "
        "RETURNING id",
        (user_id, json.dumps(payload), publish.KIND),
    ).fetchone()
    assert row is not None
    job = get_job(conn, int(row[0]), user_id)
    assert job is not None
    return job


def _queued_polls(conn: psycopg.Connection[Any], user_id: int) -> list[dict[str, Any]]:
    rows = conn.execute(
        "SELECT payload FROM jobs WHERE user_id = %s AND kind = %s AND status = 'queued' ORDER BY id",
        (user_id, publish.KIND),
    ).fetchall()
    return [json.loads(row[0]) for row in rows]


def _state(conn: psycopg.Connection[Any], course_id: int) -> tuple[str, str | None]:
    row = conn.execute(
        "SELECT publish_state, error FROM course WHERE id = %s", (course_id,)
    ).fetchone()
    assert row is not None
    return str(row[0]), row[1]


def test_start_puts_source_with_owner_and_queues_first_poll(
    conn: psycopg.Connection[Any],
    learn: FakeLearn,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _use_config(monkeypatch, _config("https://learn.test"))
    user_id, course_id = _owner_course(conn)
    job = _publish_job(conn, user_id, {"course_id": course_id})
    publish.handle(conn, job)
    method, url, body = learn.seen[-1]
    assert (method, url) == ("PUT", f"https://learn.test/api/v1/courses/pre-{course_id}/source")
    assert learn.params[-1] == {"owner": OWNER}
    assert body == {
        "files": {
            "course.json": json.dumps({"id": f"pre-{course_id}"}, indent=2) + "\n",
            "drafts/0000.json": '{"prompt": "p"}',
        }
    }
    assert _state(conn, course_id) == ("queued", None)
    assert _queued_polls(conn, user_id) == [{"course_id": course_id, "poll": 1}]


def test_bundle_sets_course_id_and_keeps_stored_files(
    conn: psycopg.Connection[Any],
    learn: FakeLearn,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _use_config(monkeypatch, _config("https://learn.test"))
    user_id, course_id = _owner_course(conn, with_files=False)
    stored = '{"id": 7, "title": "algebra"}'
    add_files(conn, user_id, course_id, {"course.json": stored, "content/a.jsonl": "{}\n"})
    publish.handle(conn, _publish_job(conn, user_id, {"course_id": course_id}))
    files = learn.seen[-1][2]["files"]
    assert json.loads(files["course.json"]) == {"id": f"pre-{course_id}", "title": "algebra"}
    assert files["content/a.jsonl"] == "{}\n"
    assert read_files(conn, user_id, course_id) == {
        "course.json": stored,
        "content/a.jsonl": "{}\n",
    }


def test_bundle_drops_top_level_ids_lock_only(
    conn: psycopg.Connection[Any],
    learn: FakeLearn,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _use_config(monkeypatch, _config("https://learn.test"))
    user_id, course_id = _owner_course(conn, with_files=False)
    add_files(conn, user_id, course_id, {"ids.lock": "1 id", "lock/ids.lock": "kept"})
    publish.handle(conn, _publish_job(conn, user_id, {"course_id": course_id}))
    files = learn.seen[-1][2]["files"]
    assert "ids.lock" not in files
    assert files["lock/ids.lock"] == "kept"


def test_bundle_rejects_non_object_course_json(
    conn: psycopg.Connection[Any],
    learn: FakeLearn,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _use_config(monkeypatch, _config("https://learn.test"))
    user_id, course_id = _owner_course(conn, with_files=False)
    add_files(conn, user_id, course_id, {"course.json": "[1, 2]"})
    publish.handle(conn, _publish_job(conn, user_id, {"course_id": course_id}))
    assert _state(conn, course_id) == ("failed", "publish: course.json is not a JSON object")
    assert learn.seen == []


def test_blank_course_json_is_sent_as_new_with_learn_id(
    conn: psycopg.Connection[Any],
    learn: FakeLearn,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _use_config(monkeypatch, _config("https://learn.test"))
    user_id, course_id = _owner_course(conn, with_files=False)
    add_files(conn, user_id, course_id, {"course.json": "  \n", "content/a.jsonl": "{}\n"})
    publish.handle(conn, _publish_job(conn, user_id, {"course_id": course_id}))
    files = learn.seen[-1][2]["files"]
    assert json.loads(files["course.json"]) == {"id": f"pre-{course_id}"}
    assert _state(conn, course_id)[0] == "queued"


@pytest.mark.parametrize("path", ["", "a//b", "./x", "drafts/../x", "/abs/x", "drafts/."])
def test_bad_path_fails_without_request(
    conn: psycopg.Connection[Any],
    learn: FakeLearn,
    monkeypatch: pytest.MonkeyPatch,
    path: str,
) -> None:
    _use_config(monkeypatch, _config("https://learn.test"))
    user_id, course_id = _owner_course(conn, with_files=False)
    add_files(conn, user_id, course_id, {path: "x"})
    publish.handle(conn, _publish_job(conn, user_id, {"course_id": course_id}))
    state, error = _state(conn, course_id)
    assert state == "failed"
    assert error is not None and error.startswith("publish: file path is not a relative path")
    assert learn.seen == []


@pytest.mark.parametrize(
    ("overrides", "files", "message"),
    [
        ({"bundle_max_files": 1}, {"a.txt": "x"}, "publish: the course has 2 files, the cap is 1"),
        (
            {"bundle_max_file_bytes": 10},
            {"a.txt": "x" * 11},
            "file a.txt is 11 bytes, the cap is 10",
        ),
        # course.json is counted too: the total is the two files plus the generated course.json.
        ({"bundle_max_total_bytes": 40}, {"a.txt": "x" * 20, "b.txt": "y" * 20}, "the cap is 40"),
    ],
)
def test_cap_over_limit_fails_without_request(
    conn: psycopg.Connection[Any],
    learn: FakeLearn,
    monkeypatch: pytest.MonkeyPatch,
    overrides: dict[str, int],
    files: dict[str, str],
    message: str,
) -> None:
    _use_config(monkeypatch, _config("https://learn.test", **overrides))
    user_id, course_id = _owner_course(conn, with_files=False)
    add_files(conn, user_id, course_id, files)
    publish.handle(conn, _publish_job(conn, user_id, {"course_id": course_id}))
    state, error = _state(conn, course_id)
    assert state == "failed"
    assert error is not None and error.startswith("publish: ") and message in error
    assert learn.seen == []


def test_cap_counts_utf8_bytes(
    conn: psycopg.Connection[Any],
    learn: FakeLearn,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _use_config(monkeypatch, _config("https://learn.test", bundle_max_file_bytes=5))
    user_id, course_id = _owner_course(conn, with_files=False)
    add_files(conn, user_id, course_id, {"a.txt": "é" * 3})  # 3 characters, 6 UTF-8 bytes
    publish.handle(conn, _publish_job(conn, user_id, {"course_id": course_id}))
    assert _state(conn, course_id) == ("failed", "publish: file a.txt is 6 bytes, the cap is 5")
    assert learn.seen == []


def _respond(monkeypatch: pytest.MonkeyPatch, status: int, body: Any) -> list[str]:
    """Answer every learn request with `status` and `body`; return the methods seen."""
    seen: list[str] = []

    def answer(method: str, url: str, **kwargs: Any) -> httpx.Response:
        seen.append(method)
        return httpx.Response(status, json=body)

    monkeypatch.setattr(
        learn_client.httpx,
        "Client",
        lambda *args, **kwargs: SimpleNamespace(request=answer, close=lambda: None),
    )
    monkeypatch.setattr(learn_client, "TokenSource", FakeTokenSource)
    return seen


@pytest.mark.parametrize("status", [400, 413, 422])
def test_bundle_rejected_fails_once_with_upstream_code(
    conn: psycopg.Connection[Any],
    monkeypatch: pytest.MonkeyPatch,
    status: int,
) -> None:
    seen = _respond(monkeypatch, status, {"error": "bundle_too_large"})
    _use_config(monkeypatch, _config("https://learn.test"))
    user_id, course_id = _owner_course(conn)
    publish.handle(conn, _publish_job(conn, user_id, {"course_id": course_id}))
    state, error = _state(conn, course_id)
    assert state == "failed"
    assert error is not None and "bundle_too_large" in error
    assert seen == ["PUT"]
    assert _queued_polls(conn, user_id) == []


@pytest.mark.parametrize("status", [401, 403])
def test_refused_credentials_are_logged_without_token(
    conn: psycopg.Connection[Any],
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    status: int,
) -> None:
    _respond(monkeypatch, status, {"error": "no"})
    _use_config(monkeypatch, _config("https://learn.test"))
    user_id, course_id = _owner_course(conn)
    with caplog.at_level("WARNING"):
        publish.handle(conn, _publish_job(conn, user_id, {"course_id": course_id}))
    assert _state(conn, course_id)[0] == "failed"
    assert "misconfigured" in caplog.text
    assert "Bearer" not in caplog.text


def test_poll_404_marks_failed(
    conn: psycopg.Connection[Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _respond(monkeypatch, 404, {"error": "gone"})
    _use_config(monkeypatch, _config("https://learn.test"))
    user_id, course_id = _owner_course(conn)
    publish.handle(conn, _publish_job(conn, user_id, {"course_id": course_id, "poll": 1}))
    state, error = _state(conn, course_id)
    assert state == "failed"
    assert error is not None and error.startswith("learn: ")
    assert _queued_polls(conn, user_id) == []


@pytest.mark.parametrize("code", ["dojo_failed", "dojo_timeout", "dojo_bad_output"])
def test_poll_shows_dojo_build_error_text(
    conn: psycopg.Connection[Any],
    learn: FakeLearn,
    monkeypatch: pytest.MonkeyPatch,
    code: str,
) -> None:
    _use_config(monkeypatch, _config("https://learn.test"))
    user_id, course_id = _owner_course(conn)
    learn.states = [{"state": "failed", "error": code}]
    publish.handle(conn, _publish_job(conn, user_id, {"course_id": course_id, "poll": 1}))
    assert _state(conn, course_id) == ("failed", code)


def test_two_jobs_in_one_process_load_config_once_and_share_one_token_source(
    conn: psycopg.Connection[Any],
    learn: FakeLearn,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    loads: list[Config] = []
    token_scopes: list[str] = []

    def load() -> Config:
        # A fresh Config per call: without the cache the second job would build a second token source.
        cfg = _config("https://learn.test")
        loads.append(cfg)
        return cfg

    class CountingTokenSource(FakeTokenSource):
        def __init__(
            self, cfg: Config, client_id: str, scope: str, resource: str, *, audience: str = ""
        ) -> None:
            super().__init__(cfg, client_id, scope, resource, audience=audience)
            token_scopes.append(scope)

    # Patch the loader under the cache, so the real process_config cache is what the test exercises.
    monkeypatch.setattr("kata_core.config.load_config", load)
    monkeypatch.setattr(learn_client, "TokenSource", CountingTokenSource)
    user_id, course_id = _owner_course(conn)
    publish.handle(conn, _publish_job(conn, user_id, {"course_id": course_id}))
    publish.handle(conn, _publish_job(conn, user_id, {"course_id": course_id}))
    assert len(loads) == 1
    assert len(token_scopes) == 1


def test_poll_is_queued_with_delay_and_not_claimed_before_it(
    conn: psycopg.Connection[Any],
    learn: FakeLearn,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _use_config(monkeypatch, _config("https://learn.test", poll_delay_seconds=60))
    user_id, course_id = _owner_course(conn)
    publish.handle(conn, _publish_job(conn, user_id, {"course_id": course_id}))
    row = conn.execute(
        "SELECT run_after FROM jobs WHERE user_id = %s AND kind = %s AND status = 'queued'",
        (user_id, publish.KIND),
    ).fetchone()
    assert row is not None
    run_after = row[0]
    now = datetime.now(UTC)
    assert now + timedelta(seconds=50) < run_after <= now + timedelta(seconds=60)
    kinds = (publish.KIND,)
    assert claim_next(conn, user_id, now, 30, kinds) is None
    assert claim_next(conn, user_id, run_after, 30, kinds) is not None


def test_polls_mirror_building_then_ready(
    conn: psycopg.Connection[Any],
    learn: FakeLearn,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _use_config(monkeypatch, _config("https://learn.test"))
    user_id, course_id = _owner_course(conn)
    learn.states = [{"state": "building", "error": None}, {"state": "ready", "error": None}]
    publish.handle(conn, _publish_job(conn, user_id, {"course_id": course_id, "poll": 1}))
    assert _state(conn, course_id) == ("building", None)
    assert _queued_polls(conn, user_id) == [{"course_id": course_id, "poll": 2}]
    publish.handle(conn, _publish_job(conn, user_id, {"course_id": course_id, "poll": 2}))
    assert _state(conn, course_id) == ("ready", None)
    assert _queued_polls(conn, user_id) == [{"course_id": course_id, "poll": 2}]


def test_poll_mirrors_failed_with_error_text(
    conn: psycopg.Connection[Any],
    learn: FakeLearn,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _use_config(monkeypatch, _config("https://learn.test"))
    user_id, course_id = _owner_course(conn)
    learn.states = [{"state": "failed", "error": "source has no lessons"}]
    publish.handle(conn, _publish_job(conn, user_id, {"course_id": course_id, "poll": 1}))
    assert _state(conn, course_id) == ("failed", "source has no lessons")
    assert _queued_polls(conn, user_id) == []


def test_polls_run_out_after_max_attempts(
    conn: psycopg.Connection[Any],
    learn: FakeLearn,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _use_config(monkeypatch, _config("https://learn.test", poll_max_attempts=2))
    user_id, course_id = _owner_course(conn)
    learn.states = [{"state": "building", "error": None}]
    publish.handle(conn, _publish_job(conn, user_id, {"course_id": course_id, "poll": 2}))
    state, error = _state(conn, course_id)
    assert state == "failed"
    assert error == "publish: the learn build did not finish after 2 polls"
    assert _queued_polls(conn, user_id) == []


def test_put_failure_marks_course_failed(
    conn: psycopg.Connection[Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def refuse(method: str, url: str, **kwargs: Any) -> httpx.Response:
        return httpx.Response(401, json={"error": "no"})

    monkeypatch.setattr(
        learn_client.httpx,
        "Client",
        lambda *args, **kwargs: SimpleNamespace(request=refuse, close=lambda: None),
    )
    monkeypatch.setattr(learn_client, "TokenSource", FakeTokenSource)
    _use_config(monkeypatch, _config("https://learn.test"))
    user_id, course_id = _owner_course(conn)
    publish.handle(conn, _publish_job(conn, user_id, {"course_id": course_id}))
    state, error = _state(conn, course_id)
    assert state == "failed"
    assert error is not None and error.startswith("learn: ")
    assert _queued_polls(conn, user_id) == []


def test_base_url_empty_queues_nothing_and_course_stays_draft(
    conn: psycopg.Connection[Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cfg = _config("")
    monkeypatch.setattr(job_kinds, "process_config", lambda: cfg)
    user_id, course_id = _owner_course(conn, with_files=False)
    payload = {"course_id": course_id, "concepts": [{"id": 1, "label": "x"}]}
    job = _publish_job(conn, user_id, payload)
    output = {"items": [{"concept_id": 1, "prompt": "p", "answer": "a"}]}
    job_kinds.generate_output_hook(conn, job, output)
    assert _queued_polls(conn, user_id) == []
    assert _state(conn, course_id) == ("draft", None)


def test_hook_queues_publish_when_enabled(
    conn: psycopg.Connection[Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cfg = _config("https://learn.test")
    monkeypatch.setattr(job_kinds, "process_config", lambda: cfg)
    user_id, course_id = _owner_course(conn, with_files=False)
    payload = {"course_id": course_id, "concepts": [{"id": 1, "label": "x"}]}
    job = _publish_job(conn, user_id, payload)
    output = {"items": [{"concept_id": 1, "prompt": "p", "answer": "a"}]}
    job_kinds.generate_output_hook(conn, job, output)
    rows = conn.execute(
        "SELECT payload FROM jobs WHERE user_id = %s AND kind = %s AND status = 'queued'",
        (user_id, publish.KIND),
    ).fetchall()
    assert [json.loads(row[0]) for row in rows] == [{"course_id": course_id}]
    course = get_course(conn, user_id, course_id)
    # C4: the course is usable once its output is stored; the build is tracked by publish_state.
    assert course is not None and course.status == "ready"
    assert _state(conn, course_id) == ("draft", None)


def test_missing_course_raises(
    conn: psycopg.Connection[Any],
    learn: FakeLearn,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _use_config(monkeypatch, _config("https://learn.test"))
    user_id, _ = _owner_course(conn)
    job = _publish_job(conn, user_id, {"course_id": 999999})
    with pytest.raises(LookupError):
        publish.handle(conn, job)
    assert learn.seen == []


def test_run_once_does_not_run_poll_before_its_delay(
    conn: psycopg.Connection[Any],
    learn: FakeLearn,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The runner (the production consumer of a poll) honours run_after: a delayed poll is not run early."""
    _use_config(monkeypatch, _config("https://learn.test", poll_delay_seconds=60))
    user_id, course_id = _owner_course(conn)
    publish.handle(conn, _publish_job(conn, user_id, {"course_id": course_id}))
    registry = Registry(handlers={publish.KIND: publish.handle})
    now = datetime.now(UTC)
    assert run_once(conn, registry, now, 30) is None
    queued = conn.execute(
        "SELECT count(*) FROM jobs WHERE kind = %s AND status = 'queued'", (publish.KIND,)
    ).fetchone()
    assert queued == (1,)
