"""Daily session, project check and transcript, end to end: a live core and the real worker, cloud only.

The fake add-on leases each cloud call over loopback and answers it with one scripted reply. It calls no model
and no network. `[models] local_enabled` is off (KATA_MODELS_LOCAL_ENABLED), so every study ask routes to its
cloud tier alone. The daily cold test is graded by the exact check, so it makes no model call at all.
"""

from __future__ import annotations

import json
import os
import threading
import time
from datetime import UTC, datetime
from typing import Any

import httpx
import pytest
from kata_core.config import Config, load_config
from kata_core.relay import service as relay_service
from kata_core.study.known import COLD_TEST_REASON
from kata_core.study.transcripts import TRANSCRIPT_KEY, TRANSCRIPT_STATUS_EXTRACTED
from support.oidc import FAKE_PREFIX

WORKER_USER = "worker"
USER = "learner"
ADD_ON_LABEL = "e2e-daily-add-on"
CLOUD_TARGET = "cloud"
LOCAL_ENABLED_ENV = "KATA_MODELS_LOCAL_ENABLED"
TUTOR_TIER = "mid"
HTTP_TIMEOUT_SECONDS = 10.0
ASK_WAIT_SECONDS = 60.0
ASK_POLL_SECONDS = 0.2
ADD_ON_POLL_SECONDS = 0.1
THREAD_JOIN_TIMEOUT_SECONDS = 10.0
TRANSCRIPT_DONE_STATUSES = frozenset({"done", "failed"})
CLOUD_USAGE = {"input_tokens": 11, "output_tokens": 7}
DAILY = "/v1/study/daily"
EVENTS = "/v1/events"
TRANSCRIPTS = "/v1/study/transcripts"
KNOWN_CONCEPT = "Atoms"
COLD_QUESTION = "What is an atom?"
COLD_ANSWER = "The smallest unit of an element."
COLD_QUOTE = "An atom is the smallest unit of an element."
COLD_WRONG_ANSWER = "A word the stored answer does not contain."
RATIO_CONCEPT = "Ratio"
RATIO_QUESTION = "What does a ratio compare?"
RATIO_ANSWER = "Two quantities, by dividing one by the other."
RATIO_QUOTE = "A ratio compares two quantities by dividing one by the other."
PROJECT_NAME = "kata"
PROJECT_CHECK = "pytest -q"
CHECK_DURATION_MS = 1200
TRANSCRIPT_TEXT = "Today we went over ratios and how atoms make up matter."
OFFER_RATIO_WHY = "The transcript explains how two quantities compare."
OFFER_UNKNOWN = "Quantum foam"
OFFER_UNKNOWN_WHY = "Named in the transcript but not in the graph."
OFFER_REPLY = "\n".join(
    [
        f"OFFER|{RATIO_CONCEPT}|{OFFER_RATIO_WHY}",
        f"OFFER|{OFFER_UNKNOWN}|{OFFER_UNKNOWN_WHY}",
    ]
)
BUILT_CONFIDENCE = "built"
BUILT_BASIS = "build"
LEARNING_STATE = "learning"
KNOWN_STATE = "known"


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
        self._thread = threading.Thread(target=self._run, name="e2e-daily-add-on", daemon=True)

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
            "usage": {**CLOUD_USAGE, "model": TUTOR_TIER},
        }
        answered = client.post(
            f"/relay/{call['id']}/result",
            params={"lease_expires_at": call["lease_expires_at"]},
            json={"result": result},
        )
        assert answered.status_code == 204, answered.text


def _auth(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def _seed_concept(db: Any, name: str, question: str, answer: str, quote: str) -> tuple[int, int]:
    """Insert one concept with one shared core point; return the concept and point ids."""
    with db.connect(autocommit=True) as conn:
        concept = conn.execute(
            "INSERT INTO kg_concepts (name, norm_name) VALUES (%s, %s) RETURNING id",
            (name, name.lower()),
        ).fetchone()
        assert concept is not None
        point = conn.execute(
            "INSERT INTO kg_points (concept_id, question, answer, quote, priority, qtype, identity_key) "
            "VALUES (%s, %s, %s, %s, 'core', 'recall', %s) RETURNING id",
            (concept[0], question, answer, quote, f"daily-e2e-{name}"),
        ).fetchone()
        assert point is not None
    return int(concept[0]), int(point[0])


def _meet(db: Any, user_name: str, point_id: int) -> None:
    """Give the point a source page of the user: the user met it."""
    with db.connect(autocommit=True) as conn:
        user = conn.execute("SELECT id FROM users WHERE name = %s", (user_name,)).fetchone()
        assert user is not None
        source = conn.execute(
            "INSERT INTO kg_sources (user_id, page_key, url) VALUES (%s, %s, 'https://example.org') "
            "RETURNING id",
            (user[0], f"daily-e2e-page-{point_id}"),
        ).fetchone()
        assert source is not None
        conn.execute(
            "INSERT INTO kg_point_sources (point_id, source_id) VALUES (%s, %s)",
            (point_id, source[0]),
        )


def _post_project_check(core_base: str, token: str, event_id: str, concepts: list[str]) -> None:
    """Post one passed `project.check` event through the events route; it must be accepted."""
    event = {
        "event_id": event_id,
        "type": "project.check",
        "occurred_at": datetime.now(UTC).isoformat(),
        "payload": {
            "project": PROJECT_NAME,
            "check": PROJECT_CHECK,
            "concepts": concepts,
            "passed": True,
            "exit_code": 0,
            "duration_ms": CHECK_DURATION_MS,
        },
    }
    posted = httpx.post(
        f"{core_base}{EVENTS}",
        json={"events": [event]},
        headers=_auth(token),
        timeout=HTTP_TIMEOUT_SECONDS,
    )
    assert posted.status_code == 200, posted.text
    assert posted.json()["results"][0]["status"] == "accepted", posted.text


def _known_row(db: Any, concept_name: str) -> tuple[str, str, str | None] | None:
    """The study_known state, confidence and basis of a concept, or None when no row exists."""
    with db.connect(autocommit=True) as conn:
        row = conn.execute(
            "SELECT k.state, k.confidence, k.basis FROM study_known k "
            "JOIN kg_concepts c ON c.id = k.concept_id WHERE c.name = %s",
            (concept_name,),
        ).fetchone()
    return None if row is None else (row[0], row[1], row[2])


def _kg_row_counts(db: Any) -> tuple[int, int]:
    """The row counts of kg_concepts and kg_points."""
    with db.connect(autocommit=True) as conn:
        concepts = conn.execute("SELECT count(*) FROM kg_concepts").fetchone()
        points = conn.execute("SELECT count(*) FROM kg_points").fetchone()
    assert concepts is not None and points is not None
    return int(concepts[0]), int(points[0])


def _ask_refs(db: Any, ask_id: int) -> dict[str, Any]:
    """The ref_ids of a queued study ask, read from its job payload."""
    with db.connect(autocommit=True) as conn:
        row = conn.execute("SELECT payload FROM jobs WHERE id = %s", (ask_id,)).fetchone()
    assert row is not None, ask_id
    refs: dict[str, Any] = json.loads(row[0])["ref_ids"]
    return refs


def _poll_offers(core_base: str, token: str, job_id: int) -> dict[str, Any]:
    """Poll one transcript ask until it is done or failed; return the offers body."""
    deadline = time.monotonic() + ASK_WAIT_SECONDS
    while True:
        body = httpx.get(
            f"{core_base}{TRANSCRIPTS}/{job_id}",
            headers=_auth(token),
            timeout=HTTP_TIMEOUT_SECONDS,
        ).json()
        if body["status"] in TRANSCRIPT_DONE_STATUSES:
            return body
        assert time.monotonic() < deadline, f"transcript ask {job_id} not finished: {body}"
        time.sleep(ASK_POLL_SECONDS)


def test_daily_cold_test_project_check_and_transcript_cloud_only(
    live_core: str,
    db: Any,
    enrolled: Any,
    running_worker: Any,
) -> None:
    token = enrolled(USER, ADD_ON_LABEL)
    _atoms_id, atoms_point = _seed_concept(
        db, KNOWN_CONCEPT, COLD_QUESTION, COLD_ANSWER, COLD_QUOTE
    )
    _ratio_id, _ratio_point = _seed_concept(
        db, RATIO_CONCEPT, RATIO_QUESTION, RATIO_ANSWER, RATIO_QUOTE
    )
    _meet(db, USER, atoms_point)
    _meet(db, USER, _ratio_point)

    # The first project check sets the only concept that the daily cold test can pick.
    _post_project_check(live_core, token, "daily-e2e-check-1", [KNOWN_CONCEPT])
    assert _known_row(db, KNOWN_CONCEPT) == (KNOWN_STATE, BUILT_CONFIDENCE, BUILT_BASIS)

    # The day holds the open cold test's point, last, with kind cold.
    day = httpx.get(f"{live_core}{DAILY}", headers=_auth(token), timeout=HTTP_TIMEOUT_SECONDS)
    assert day.status_code == 200, day.text
    items = day.json()["items"]
    assert items[-1]["point_id"] == atoms_point, items
    assert items[-1]["kind"] == "cold", items

    # Answering the cold item grades it by the exact check: a wrong answer fails the cold test.
    answered = httpx.post(
        f"{live_core}{DAILY}/items/{atoms_point}/answer",
        json={"answer": COLD_WRONG_ANSWER},
        headers=_auth(token),
        timeout=HTTP_TIMEOUT_SECONDS,
    )
    assert answered.status_code == 200, answered.text
    assert answered.json()["verdict"] == "wrong", answered.json()

    with db.connect(autocommit=True) as conn:
        attempts = conn.execute(
            "SELECT point_id, mode, verdict, grader FROM study_attempts WHERE point_id = %s",
            (atoms_point,),
        ).fetchall()
        history = conn.execute(
            "SELECT count(*) FROM study_known_history h JOIN kg_concepts c ON c.id = h.concept_id "
            "WHERE c.name = %s AND h.reason = %s",
            (KNOWN_CONCEPT, COLD_TEST_REASON),
        ).fetchone()
    assert attempts == [(atoms_point, "cold_test", "wrong", "exact")], attempts
    assert history is not None and int(history[0]) == 1, history
    assert _known_row(db, KNOWN_CONCEPT) == (LEARNING_STATE, BUILT_CONFIDENCE, BUILT_BASIS)

    # The second project check sets a different concept known with confidence built.
    _post_project_check(live_core, token, "daily-e2e-check-2", [RATIO_CONCEPT])
    assert _known_row(db, RATIO_CONCEPT) == (KNOWN_STATE, BUILT_CONFIDENCE, BUILT_BASIS)

    # A transcript is stored, extracted into offers by the tutor, and its body cleared; no concept row is added.
    counts_before = _kg_row_counts(db)
    queued = httpx.post(
        f"{live_core}{TRANSCRIPTS}",
        json={"text": TRANSCRIPT_TEXT},
        headers=_auth(token),
        timeout=HTTP_TIMEOUT_SECONDS,
    )
    assert queued.status_code == 202, queued.text
    job_id = queued.json()["job_id"]
    transcript_id = _ask_refs(db, job_id)[TRANSCRIPT_KEY]

    with ScriptedAddon(live_core, token, OFFER_REPLY) as addon:
        offers = _poll_offers(live_core, token, job_id)

    # C2: every study ask leased the cloud route and only that route.
    assert len(addon.leased) == 1, addon.leased
    leased = addon.leased[0]
    assert leased["target"] == CLOUD_TARGET, leased
    assert [entry["tier"] for entry in leased["route"]["entries"]] == [TUTOR_TIER], leased["route"]

    assert offers["status"] == "done", offers
    names = [offer["concept_name"] for offer in offers["offers"]]
    assert names == [RATIO_CONCEPT, OFFER_UNKNOWN], offers
    assert _kg_row_counts(db) == counts_before

    with db.connect(autocommit=True) as conn:
        row = conn.execute(
            "SELECT body, status FROM study_transcripts WHERE id = %s", (transcript_id,)
        ).fetchone()
    assert row == ("", TRANSCRIPT_STATUS_EXTRACTED), row
