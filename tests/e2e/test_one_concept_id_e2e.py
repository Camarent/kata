"""One concept id, scan to study and exam: a live core, the real worker and a scripted add-on.

A page is scanned through the scan.extract worker handler. The worker leases its model call from the add-on,
which answers with the page's scripted lines, and the core hook stores the page and returns the concept id.
That id is then read by every later step: the concepts row, its points, a quiz answer in study, an explain
back attempt and a confirmed exam result. `[models] local_enabled` is off, so every model call leases the cloud
route. The add-on answers each call from a script over loopback: no model and no network.
"""

from __future__ import annotations

import json
import os
import threading
import time
from collections.abc import Iterator
from typing import Any

import httpx
import pytest
from e2e.scan_pages_support import PageFixture, load_page
from kata_core.config import Config, load_config
from kata_core.relay import service as relay_service
from kata_core.scan.job_kinds import SCAN_EXTRACT_KIND
from kata_core.graph.scan_rows import SCAN_MATCH_KIND
from kata_core.storage.taxonomy import ensure_category, ensure_topic
from kata_worker.config import worker_config
from support.oidc import FAKE_PREFIX

WORKER_USER = "worker"
USER = "learner"
PAGE_ID = "a-07"
BLOCK_ID = 1
CONCEPT_MARK = "(C) "
CONCEPT_NAME = "Rubber duck debugging"
CLOUD_TARGET = "cloud"
LOCAL_ENABLED_ENV = "KATA_MODELS_LOCAL_ENABLED"
HTTP_TIMEOUT_SECONDS = 10.0
WAIT_SECONDS = 60.0
POLL_SECONDS = 0.2
ADD_ON_POLL_SECONDS = 0.1
THREAD_JOIN_TIMEOUT_SECONDS = 10.0
ASK_DONE_STATUSES = frozenset({"answered", "failed"})
CLOUD_USAGE = {"input_tokens": 11, "output_tokens": 7}
QUIZ_ANSWER = "They explain their code step by step to a listener."
MATCH_REPLY = "NONE"
REWRITE_REPLY = "QUESTION|What does the learner do in rubber duck debugging?|They explain the code to a listener."
GRADE_REPLY = "GRADE|correct|the learner gives the same idea in other words"
# The prompt prefixes of the two study asks the quiz phase leases (kata_core.study.prompts), in any order.
REWRITE_PROMPT_PREFIX = "Rewrite the study question below"
GRADE_PROMPT_PREFIX = "Grade the learner answer against"
EXPLAIN_TEXT = (
    "The duck is a listener: you explain the code line by line until the bug shows itself."
)
WRONG_DETAIL = "says the listener must know programming"
EXAM_RESULT = {
    "origin": "dojo",
    "taken_at": "2026-12-01T10:00:00+00:00",
    "passed": True,
    "score": 0.8,
    "concepts": [{"concept": CONCEPT_NAME, "correct": True}],
}


@pytest.fixture
def cfg(cfg: Config, monkeypatch: pytest.MonkeyPatch) -> Config:
    """The shared `cfg` with local tiers off. The env var also reaches the worker, which loads its own config."""
    monkeypatch.setenv(LOCAL_ENABLED_ENV, "false")
    return load_config(env=os.environ)


@pytest.fixture
def enrolled(cfg: Config, enrolled: Any) -> Any:
    """The shared `enrolled`, except the worker is a machine caller: the relay routes accept only that."""
    machine_sub = f"{cfg.get('oidc', 'machine_sub_prefix')}{WORKER_USER}"

    def _enrolled(name: str, label: str) -> str:
        if name == WORKER_USER:
            return f"{FAKE_PREFIX}{machine_sub}"
        return str(enrolled(name, label))

    return _enrolled


@pytest.fixture(autouse=True)
def fresh_poll_times(monkeypatch: pytest.MonkeyPatch) -> None:
    """Empty the core's in-process poll times: an earlier test's cloud poll must not make this one's add-on look present."""
    monkeypatch.setattr(relay_service, "_last_poll", {})


@pytest.fixture(autouse=True)
def worker_on_scratch_db(db: Any, monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """The worker's scan.match handler opens its own connection from the cached `worker_config()`, read from
    the environment: point its [database] name at the scratch database the live core uses, and clear the cache
    again after the test so no other test in this process sees the scratch database."""
    monkeypatch.setenv("KATA_DATABASE_NAME", db.name)
    worker_config.cache_clear()
    yield
    worker_config.cache_clear()


class ScriptedAddon:
    """The add-on's cloud relay loop: leases each cloud call and answers it with the next scripted reply.

    Each leased call is recorded in `leased`. Used as a context manager: the polling thread is joined on exit.
    A call with no reply left fails the add-on, and the failure is raised on exit.
    """

    def __init__(
        self,
        core_base: str,
        token: str,
        replies: list[str],
        by_prompt: dict[str, str] | None = None,
    ) -> None:
        self._core = core_base
        self._token = token
        self._replies = list(replies)
        # Prompt-prefix replies: for phases whose calls arrive in no fixed order (a quiz queues one
        # rewrite ask per uncached item plus the grade ask), answer each call by its prompt's prefix.
        # A call matching no prefix fails the add-on, like a call with no scripted reply left.
        self._by_prompt = by_prompt or {}
        self.leased: list[dict[str, Any]] = []
        self._stop = threading.Event()
        self._failure: BaseException | None = None
        self._thread = threading.Thread(
            target=self._run, name="e2e-one-concept-add-on", daemon=True
        )

    def __enter__(self) -> ScriptedAddon:
        self._thread.start()
        return self

    def __exit__(self, *_exc: object) -> None:
        self._stop.set()
        self._thread.join(THREAD_JOIN_TIMEOUT_SECONDS)
        assert not self._thread.is_alive(), "scripted add-on thread did not stop"
        if self._failure is not None:
            raise self._failure

    def _run(self) -> None:
        headers = {"Authorization": f"Bearer {self._token}"}
        try:
            with httpx.Client(
                base_url=self._core, headers=headers, timeout=HTTP_TIMEOUT_SECONDS
            ) as client:
                while not self._stop.is_set():
                    self._serve_one(client)
        except BaseException as exc:  # noqa: BLE001 - any add-on failure must reach the test thread, not die here
            self._failure = exc

    def _serve_one(self, client: httpx.Client) -> None:
        polled = client.get("/relay/next", params={"target": CLOUD_TARGET, "format": 2})
        if polled.status_code == 204:
            self._stop.wait(ADD_ON_POLL_SECONDS)
            return
        call = polled.json()
        self.leased.append(call)
        prompt = json.loads(call["request"]).get("user", "")
        if self._by_prompt:
            reply = next(
                (text for prefix, text in self._by_prompt.items() if prompt.startswith(prefix)),
                None,
            )
            assert reply is not None, f"no prompt reply for call {call['id']}: {prompt[:120]!r}"
        else:
            assert self._replies, f"scripted add-on has no reply left for call {call['id']}"
            reply = self._replies.pop(0)
        result = {
            "v": 2,
            "engine": "cloud",
            "text": reply,
            "usage": {**CLOUD_USAGE, "model": "low"},
        }
        answered = client.post(
            f"/relay/{call['id']}/result",
            params={"lease_expires_at": call["lease_expires_at"]},
            json={"result": result},
        )
        assert answered.status_code == 204, answered.text


def _auth(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def _shared_topic_ids(db: Any, page: PageFixture) -> tuple[int, int]:
    """Return (area_id, topic_id) of the shared topic the page names; the scan needs a visible topic."""
    with db.connect(autocommit=True) as conn:
        area_id = ensure_category(conn, page.truth["topic_path"][0])
        topic_id = ensure_topic(conn, area_id, page.truth["topic_path"][-1], owner_user_id=None)
    return area_id, topic_id


def _scan_payload(db: Any, page: PageFixture) -> str:
    """The scan.extract job payload: the page as one block, with the concept marks removed as the extension does."""
    area_id, topic_id = _shared_topic_ids(db, page)
    return json.dumps(
        {
            "area_id": area_id,
            "topic_id": topic_id,
            "page_key": page.page_id,
            "url": page.truth["url"],
            "title": page.truth["source"],
            "blocks": [{"id": BLOCK_ID, "text": page.page_text.replace(CONCEPT_MARK, "")}],
        }
    )


def _wait_job_output(core_base: str, token: str, job_id: int) -> dict[str, Any]:
    """Poll one job until it is done: the output route stores the raw reply first, then the hook rewrites it
    and marks the job done. Return the rewritten output."""
    deadline = time.monotonic() + WAIT_SECONDS
    while True:
        body = httpx.get(
            f"{core_base}/jobs/{job_id}", headers=_auth(token), timeout=HTTP_TIMEOUT_SECONDS
        ).json()
        if body["status"] == "done" and body["output"] is not None:
            return dict(body["output"])
        assert time.monotonic() < deadline, f"job {job_id} has no output: {body}"
        time.sleep(POLL_SECONDS)


def _ask_reply(core_base: str, token: str, ask_id: int) -> dict[str, Any]:
    """Poll one study ask until it is answered or failed; return the ask body."""
    deadline = time.monotonic() + WAIT_SECONDS
    while True:
        body = httpx.get(
            f"{core_base}/v1/study/asks/{ask_id}",
            headers=_auth(token),
            timeout=HTTP_TIMEOUT_SECONDS,
        ).json()
        if body["status"] in ASK_DONE_STATUSES:
            return body
        assert time.monotonic() < deadline, f"study ask {ask_id} not finished: {body}"
        time.sleep(POLL_SECONDS)


def _poll_explain(core_base: str, token: str, job_id: int) -> dict[str, Any]:
    """Poll one explain back ask until it is answered or failed; return the result body."""
    deadline = time.monotonic() + WAIT_SECONDS
    while True:
        body = httpx.get(
            f"{core_base}/study/explain-back/{job_id}",
            headers=_auth(token),
            timeout=HTTP_TIMEOUT_SECONDS,
        ).json()
        if body["status"] in ASK_DONE_STATUSES:
            return body
        assert time.monotonic() < deadline, f"explain back {job_id} not finished: {body}"
        time.sleep(POLL_SECONDS)


def _ask_refs(db: Any, ask_id: int) -> dict[str, int]:
    """The ref_ids of a queued study ask: the label of each point, read from its job payload."""
    with db.connect(autocommit=True) as conn:
        row = conn.execute("SELECT payload FROM jobs WHERE id = %s", (ask_id,)).fetchone()
    assert row is not None, ask_id
    refs: dict[str, int] = json.loads(row[0])["ref_ids"]
    return refs


def _point_ids(db: Any, concept_id: int) -> list[int]:
    with db.connect(autocommit=True) as conn:
        rows = conn.execute(
            "SELECT id FROM kg_points WHERE concept_id = %s ORDER BY id", (concept_id,)
        ).fetchall()
    return [int(row[0]) for row in rows]


def _wait_scan_matches_settled(db: Any, user_id: int) -> None:
    """Wait until no scan.match job of the user is queued or leased: the scan queues them, and each one asks the
    model, so the add-on must still be up to answer it."""
    deadline = time.monotonic() + WAIT_SECONDS
    while True:
        with db.connect(autocommit=True) as conn:
            row = conn.execute(
                "SELECT count(*) FROM jobs WHERE user_id = %s AND kind = %s AND status IN ('queued', 'leased')",
                (user_id, SCAN_MATCH_KIND),
            ).fetchone()
        assert row is not None
        if int(row[0]) == 0:
            return
        assert time.monotonic() < deadline, f"scan match jobs of user {user_id} never settled"
        time.sleep(POLL_SECONDS)


def _scan_concept_id(live_core: str, db: Any, token: str, page: PageFixture, user_id: int) -> int:
    """Scan the page through the worker and the core hook; return the one concept id it returns."""
    with ScriptedAddon(live_core, token, [page.lines, MATCH_REPLY]):
        queued = httpx.post(
            f"{live_core}/jobs",
            json={"kind": SCAN_EXTRACT_KIND, "payload": _scan_payload(db, page)},
            headers=_auth(token),
            timeout=HTTP_TIMEOUT_SECONDS,
        )
        assert queued.is_success, queued.text
        output = _wait_job_output(live_core, token, int(queued.json()["id"]))
        _wait_scan_matches_settled(db, user_id)
    concepts = [concept for block in output["blocks"] for concept in block["concepts"]]
    assert [concept["word"] for concept in concepts] == [CONCEPT_NAME], output
    concept_id = int(concepts[0]["conceptId"])
    with db.connect(autocommit=True) as conn:
        row = conn.execute("SELECT label FROM concepts WHERE id = %s", (concept_id,)).fetchone()
    assert row is not None and row[0] == CONCEPT_NAME, (concept_id, row)
    return concept_id


def _quiz_answer_point(
    live_core: str, db: Any, token: str, concept_id: int, point_ids: list[int]
) -> None:
    """Answer one quiz question of the concept in study; the model grades it. The attempt names the point, and
    the point names the concept id."""
    quiz = httpx.post(
        f"{live_core}/v1/study/quizzes", headers=_auth(token), timeout=HTTP_TIMEOUT_SECONDS
    )
    assert quiz.status_code == 201, quiz.text
    item = quiz.json()["items"][0]
    point_id = int(item["point_id"])
    assert point_id in point_ids, (point_id, point_ids)
    # Creating the quiz queues a rewrite ask per item whose chosen type has no cached rewrite; the answer
    # queues the grade ask. Their relay calls arrive in no fixed order, so the add-on answers by prompt.
    with ScriptedAddon(
        live_core,
        token,
        [],
        by_prompt={REWRITE_PROMPT_PREFIX: REWRITE_REPLY, GRADE_PROMPT_PREFIX: GRADE_REPLY},
    ):
        answered = httpx.post(
            f"{live_core}/v1/study/quizzes/{quiz.json()['id']}/items/{item['pos']}/answer",
            json={"answer": QUIZ_ANSWER},
            headers=_auth(token),
            timeout=HTTP_TIMEOUT_SECONDS,
        )
        assert answered.status_code == 200, answered.text
        queued = answered.json()
        assert queued["status"] == "pending", queued
        ask = _ask_reply(live_core, token, queued["ask_id"])
    assert ask["status"] == "answered", ask
    with db.connect(autocommit=True) as conn:
        rows = conn.execute(
            "SELECT a.point_id, p.concept_id, a.verdict, a.grader FROM study_attempts a "
            "JOIN kg_points p ON p.id = a.point_id WHERE a.point_id = %s",
            (point_id,),
        ).fetchall()
    assert rows == [(point_id, concept_id, "correct", "model")], rows


def _explain_back(
    live_core: str, db: Any, token: str, concept_id: int, point_ids: list[int]
) -> None:
    """Explain the concept back: the marked covered, missed and wrong points are stored against the concept id."""
    queued = httpx.post(
        f"{live_core}/study/explain-back",
        json={"concept_id": concept_id, "explanation": EXPLAIN_TEXT},
        headers=_auth(token),
        timeout=HTTP_TIMEOUT_SECONDS,
    )
    assert queued.status_code == 202, queued.text
    job_id = int(queued.json()["job_id"])
    labels = {point: label for label, point in _ask_refs(db, job_id).items() if label.isdigit()}
    assert set(labels) == set(point_ids), labels
    covered, missed, wrong = point_ids[:-2], point_ids[-2], point_ids[-1]
    reply = [f"COVERED|{labels[point]}" for point in covered]
    reply += [f"MISSED|{labels[missed]}", f"WRONG|{labels[wrong]}|{WRONG_DETAIL}"]
    with ScriptedAddon(live_core, token, ["\n".join(reply)]):
        result = _poll_explain(live_core, token, job_id)
    assert result["status"] == "answered", result
    assert result["covered"] == covered, result
    assert result["missed"] == [missed], result
    assert result["wrong"] == [{"point_id": wrong, "detail": WRONG_DETAIL}], result
    with db.connect(autocommit=True) as conn:
        rows = conn.execute(
            "SELECT point_id, concept_id, verdict FROM study_attempts WHERE concept_id = %s ORDER BY id",
            (concept_id,),
        ).fetchall()
    assert (None, concept_id, "partial") in rows, rows
    assert (missed, concept_id, "wrong") in rows, rows
    assert (wrong, concept_id, "wrong") in rows, rows


def _confirm_exam(live_core: str, token: str, concept_id: int) -> None:
    """Import an exam result that names the concept and confirm it; the result keeps the concept id."""
    imported = httpx.post(
        f"{live_core}/exams/import",
        content=json.dumps(EXAM_RESULT),
        headers={**_auth(token), "Content-Type": "application/json"},
        timeout=HTTP_TIMEOUT_SECONDS,
    )
    assert imported.status_code == 200, imported.text
    exam = imported.json()
    assert [concept["concept_id"] for concept in exam["concepts"]] == [concept_id], exam
    confirmed = httpx.post(
        f"{live_core}/exams/{exam['id']}/confirm",
        json={"concept_ids": [concept_id]},
        headers=_auth(token),
        timeout=HTTP_TIMEOUT_SECONDS,
    )
    assert confirmed.status_code == 200, confirmed.text
    body = confirmed.json()
    assert body["status"] == "confirmed", body
    assert [(c["concept_id"], c["confirmed"]) for c in body["concepts"]] == [(concept_id, True)], (
        body
    )


def test_one_concept_id_from_scan_to_exam(
    live_core: str,
    db: Any,
    enrolled: Any,
    running_worker: Any,
) -> None:
    token = enrolled(USER, "e2e-one-concept")
    page = load_page(PAGE_ID)
    with db.connect(autocommit=True) as conn:
        user_row = conn.execute("SELECT id FROM users WHERE name = %s", (USER,)).fetchone()
    assert user_row is not None, USER
    concept_id = _scan_concept_id(live_core, db, token, page, int(user_row[0]))
    point_ids = _point_ids(db, concept_id)
    assert len(point_ids) >= 3, point_ids

    _quiz_answer_point(live_core, db, token, concept_id, point_ids)
    _explain_back(live_core, db, token, concept_id, point_ids)
    _confirm_exam(live_core, token, concept_id)

    # C2: one concept row for the name, the id the scan returned.
    with db.connect(autocommit=True) as conn:
        rows = conn.execute("SELECT id FROM concepts WHERE label = %s", (CONCEPT_NAME,)).fetchall()
    assert rows == [(concept_id,)], rows
