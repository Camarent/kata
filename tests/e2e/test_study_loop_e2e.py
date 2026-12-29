"""Study loop, end to end: a live core and the real worker, with a fake add-on that answers from a script.

`[models] local_enabled` is off (KATA_MODELS_LOCAL_ENABLED), so the study_quick chain routes to its cloud tier alone.
The fake add-on leases each cloud call over loopback and answers it with one scripted reply. It calls no model
and no network. A quiz answer that is not an exact match is graded by the model path; an explain back text is marked
by the same path. Both write their attempts when the worker dispatches the reply.
"""

from __future__ import annotations

import json
import os
import threading
import time
from typing import Any

import httpx
import pytest
from kata_core.config import Config, load_config
from kata_core.relay import service as relay_service
from kata_core.study.explain_back import WRONG_FACT, WRONG_MISSING
from support.concepts import seed_concept
from support.oidc import FAKE_PREFIX

WORKER_USER = "worker"
USER = "learner"
ADD_ON_LABEL = "e2e-study-add-on"
CLOUD_TARGET = "cloud"
LOCAL_ENABLED_ENV = "KATA_MODELS_LOCAL_ENABLED"
LOW_TIER = "low"
MID_TIER = "mid"
HTTP_TIMEOUT_SECONDS = 10.0
ASK_WAIT_SECONDS = 60.0
ASK_POLL_SECONDS = 0.2
ADD_ON_POLL_SECONDS = 0.1
THREAD_JOIN_TIMEOUT_SECONDS = 10.0
ASK_DONE_STATUSES = frozenset({"answered", "failed"})
CLOUD_USAGE = {"input_tokens": 11, "output_tokens": 7}
QUIZ_ANSWER = "They multiply the two numbers together."
QUIZ_POINT_QUESTION = "What does a ratio compare?"
QUIZ_POINT_ANSWER = "Two quantities, by dividing one by the other."
QUIZ_POINT_QUOTE = "A ratio compares two quantities by dividing one by the other."
GRADE_REPLY = "GRADE|correct|the learner gives the same idea in other words"
EXPLAIN_TEXT = "A ratio divides one quantity by another, and a rate is one kind of ratio."
EXPLAIN_CONCEPT = "Ratio"
POINT_IDENTITY_PREFIX = "study-loop-e2e"
COVERED_LABEL = "1"
MISSED_LABEL = "2"
WRONG_LABEL = "3"
WRONG_DETAIL = "says a rate is the same as a ratio"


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


class ScriptedAddon:
    """The add-on's cloud relay loop: leases each cloud call and answers it with the scripted `reply`.

    Each leased call is recorded in `leased`. Used as a context manager: the polling thread is joined on exit.
    """

    def __init__(self, core_base: str, token: str, reply_text: str) -> None:
        self._core = core_base
        self._token = token
        self._reply_text = reply_text
        self.leased: list[dict[str, Any]] = []
        self._stop = threading.Event()
        self._failure: BaseException | None = None
        self._thread = threading.Thread(target=self._run, name="e2e-study-add-on", daemon=True)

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
        result = {
            "v": 2,
            "engine": "cloud",
            "text": self._reply_text,
            "usage": {**CLOUD_USAGE, "model": LOW_TIER},
        }
        answered = client.post(
            f"/relay/{call['id']}/result",
            params={"lease_expires_at": call["lease_expires_at"]},
            json={"result": result},
        )
        assert answered.status_code == 204, answered.text


def _auth(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def _seed_concept(db: Any, name: str, points: list[tuple[str, str, str]]) -> tuple[int, list[int]]:
    """Seed one concept of the learner with shared core points (question, answer, quote); return the concept and point ids."""
    with db.connect(autocommit=True) as conn:
        user = conn.execute("SELECT id FROM users WHERE name = %s", (USER,)).fetchone()
        assert user is not None
        concept_id = seed_concept(conn, name, int(user[0]))
        point_ids: list[int] = []
        for index, (question, answer, quote) in enumerate(points):
            row = conn.execute(
                "INSERT INTO kg_points (concept_id, question, answer, quote, priority, qtype, identity_key) "
                "VALUES (%s, %s, %s, %s, 'core', 'recall', %s) RETURNING id",
                (concept_id, question, answer, quote, f"{POINT_IDENTITY_PREFIX}-{name}-{index}"),
            ).fetchone()
            assert row is not None
            point_ids.append(int(row[0]))
    return concept_id, point_ids


def _meet(db: Any, user_name: str, point_id: int) -> None:
    """Give the point a source page of the user: the user met it."""
    with db.connect(autocommit=True) as conn:
        user = conn.execute("SELECT id FROM users WHERE name = %s", (user_name,)).fetchone()
        assert user is not None
        source = conn.execute(
            "INSERT INTO kg_sources (user_id, page_key, url) VALUES (%s, %s, 'https://example.org') "
            "RETURNING id",
            (user[0], f"e2e-page-{point_id}"),
        ).fetchone()
        assert source is not None
        conn.execute(
            "INSERT INTO kg_point_sources (point_id, source_id) VALUES (%s, %s)",
            (point_id, source[0]),
        )


def _ask_reply(core_base: str, token: str, ask_id: int) -> dict[str, Any]:
    """Poll one study ask until it is answered or failed; return the ask body."""
    deadline = time.monotonic() + ASK_WAIT_SECONDS
    while True:
        body = httpx.get(
            f"{core_base}/v1/study/asks/{ask_id}",
            headers=_auth(token),
            timeout=HTTP_TIMEOUT_SECONDS,
        ).json()
        if body["status"] in ASK_DONE_STATUSES:
            return body
        assert time.monotonic() < deadline, f"study ask {ask_id} not finished: {body}"
        time.sleep(ASK_POLL_SECONDS)


def _ask_refs(db: Any, ask_id: int) -> dict[str, int]:
    """The ref_ids of a queued study ask: the label of each point, read from its job payload."""
    with db.connect(autocommit=True) as conn:
        row = conn.execute("SELECT payload FROM jobs WHERE id = %s", (ask_id,)).fetchone()
    assert row is not None, ask_id
    refs: dict[str, int] = json.loads(row[0])["ref_ids"]
    return refs


def test_quiz_answer_graded_by_model_cloud_only(
    live_core: str,
    db: Any,
    enrolled: Any,
    running_worker: Any,
) -> None:
    token = enrolled(USER, ADD_ON_LABEL)
    _concept, (point_id,) = _seed_concept(
        db, "Ratio", [(QUIZ_POINT_QUESTION, QUIZ_POINT_ANSWER, QUIZ_POINT_QUOTE)]
    )
    _meet(db, USER, point_id)
    quiz = httpx.post(
        f"{live_core}/v1/study/quizzes", headers=_auth(token), timeout=HTTP_TIMEOUT_SECONDS
    )
    assert quiz.status_code == 201, quiz.text
    item = quiz.json()["items"][0]
    assert item["point_id"] == point_id, item

    with ScriptedAddon(live_core, token, GRADE_REPLY) as addon:
        answered = httpx.post(
            f"{live_core}/v1/study/quizzes/{quiz.json()['id']}/items/{item['pos']}/answer",
            json={"answer": QUIZ_ANSWER},
            headers=_auth(token),
            timeout=HTTP_TIMEOUT_SECONDS,
        )
        assert answered.status_code == 200, answered.text
        queued = answered.json()
        assert queued["status"] == "pending", queued
        assert queued["quote"] == QUIZ_POINT_QUOTE, queued
        assert queued["ask_id"] is not None, queued
        ask = _ask_reply(live_core, token, queued["ask_id"])

    # C3: every study ask leased the cloud route, and only that route.
    assert len(addon.leased) == 1, addon.leased
    leased = addon.leased[0]
    assert leased["target"] == CLOUD_TARGET, leased
    assert [entry["tier"] for entry in leased["route"]["entries"]] == [LOW_TIER], leased["route"]

    assert ask["status"] == "answered", ask
    assert ask["output"]["raw"] == GRADE_REPLY, ask

    # C1: the model graded attempt exists for the point.
    with db.connect(autocommit=True) as conn:
        rows = conn.execute(
            "SELECT verdict, grader FROM study_attempts WHERE point_id = %s", (point_id,)
        ).fetchall()
    assert rows == [("correct", "model")], rows


def test_explain_back_writes_concept_and_wrong_attempts_cloud_only(
    live_core: str,
    db: Any,
    enrolled: Any,
    running_worker: Any,
) -> None:
    token = enrolled(USER, ADD_ON_LABEL)
    concept_id, point_ids = _seed_concept(
        db,
        EXPLAIN_CONCEPT,
        [
            ("What is a ratio?", "A division of one quantity by another.", "a quote one"),
            ("What is a rate?", "A ratio of two different units.", "a quote two"),
            ("What is a proportion?", "Two equal ratios.", "a quote three"),
        ],
    )
    covered_point, missed_point, wrong_point = point_ids

    queued = httpx.post(
        f"{live_core}/study/explain-back",
        json={"concept_id": concept_id, "explanation": EXPLAIN_TEXT},
        headers=_auth(token),
        timeout=HTTP_TIMEOUT_SECONDS,
    )
    assert queued.status_code == 202, queued.text
    job_id = queued.json()["job_id"]
    labels = {point: label for label, point in _ask_refs(db, job_id).items() if label.isdigit()}
    assert set(labels) == set(point_ids), labels
    reply = "\n".join(
        [
            f"COVERED|{labels[covered_point]}",
            f"MISSED|{labels[missed_point]}",
            f"WRONG|{labels[wrong_point]}|{WRONG_DETAIL}",
        ]
    )
    # The explain back ask was queued above; the add-on serves it now with the marked reply.
    with ScriptedAddon(live_core, token, reply) as addon:
        result = _poll_explain(live_core, token, job_id)

    # C3: every study ask leased the cloud route, and only that route.
    assert len(addon.leased) == 1, addon.leased
    leased = addon.leased[0]
    assert leased["target"] == CLOUD_TARGET, leased
    assert [entry["tier"] for entry in leased["route"]["entries"]] == [MID_TIER], leased["route"]

    assert result["status"] == "answered", result
    assert result["covered"] == [covered_point], result
    assert result["missed"] == [missed_point], result
    assert result["wrong"] == [{"point_id": wrong_point, "detail": WRONG_DETAIL}], result

    # C2: the concept attempt and one wrong attempt per marked point are written.
    with db.connect(autocommit=True) as conn:
        rows = conn.execute(
            "SELECT point_id, concept_id, verdict, wrong_kind FROM study_attempts "
            "WHERE concept_id = %s OR point_id = ANY(%s) ORDER BY point_id NULLS FIRST, id",
            (concept_id, list(point_ids)),
        ).fetchall()
    assert (None, concept_id, "partial", None) in rows, rows
    assert (missed_point, concept_id, "wrong", WRONG_MISSING) in rows, rows
    assert (wrong_point, concept_id, "wrong", WRONG_FACT) in rows, rows


def _poll_explain(core_base: str, token: str, job_id: int) -> dict[str, Any]:
    """Poll one explain back ask until it is answered or failed; return the result body."""
    deadline = time.monotonic() + ASK_WAIT_SECONDS
    while True:
        body = httpx.get(
            f"{core_base}/study/explain-back/{job_id}",
            headers=_auth(token),
            timeout=HTTP_TIMEOUT_SECONDS,
        ).json()
        if body["status"] in {"answered", "failed"}:
            return body
        assert time.monotonic() < deadline, f"explain back {job_id} not finished: {body}"
        time.sleep(ASK_POLL_SECONDS)
