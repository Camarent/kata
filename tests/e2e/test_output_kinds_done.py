"""E2E output kinds: a job of each output kind reaches done once its output is posted and its hook accepts it.

Jobs are queued straight into the scratch database, because the core refuses worker-only kinds at POST /jobs.
Each job is leased as the worker device, then given an output the way the worker posts it. No model runs.
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Callable
from typing import Any

import httpx
import pytest
from kata_core.jobs.queue import enqueue
from kata_core.jobs.runner import load_registry
from kata_core.planning.goals_store import add_source
from kata_core.quiz.service import generate_payload
from kata_core.storage.quiz import put_source
from kata_core.storage.reader_documents import insert_document
from kata_core.storage.taxonomy import ensure_category, ensure_topic
from kata_core.study.asks import ASSISTANT, TUTOR
from kata_core.study.assistant import start_conversation
from kata_core.trainer.lesson_job import LESSON_KIND
from kata_core.trainer.lesson_store import make_path, set_lesson_job
from kata_core.trainer.outline import OutlineLesson
from kata_core.trainer.store import create_course
from support.scratch_db import ScratchDatabase

HTTP_TIMEOUT_SECONDS = 10.0
# The worker leases only jobs of its own user (core jobs queue is per user). Same name as conftest WORKER_USER.
USER = "worker"
LAPTOP_LABEL = "e2e-laptop"
WORKER_LABEL = "e2e-output-kinds-worker"
PAGE_KEY = "e2e-page-1"
ITEM_TEXT = "A fraction names a part of a whole number, written with a top and a bottom."
CONCEPT_ID = 7
QUOTE = "names a part of a whole number"
PNG_BYTES = b"\x89PNG\r\n\x1a\n" + b"x" * 8

QUESTION = {
    "question": "What does a fraction describe?",
    "choices": ["A part of a whole", "A full circle", "A prime number"],
    "answer_index": 0,
    "quote": QUOTE,
}
COURSE_ITEM = {
    "concept_id": CONCEPT_ID,
    "prompt": "What is a fraction?",
    "answer": "A part of a whole.",
}

# Kinds with an output hook in the core registry, with a payload seeded in the database and a
# valid output for that hook. The payload function takes the open connection and the owner's id.
# An output that needs ids seeded by the payload function is a function of (connection, owner id).
OutputCase = tuple[
    str,
    Callable[[Any, int], str],
    dict[str, Any] | Callable[[Any, int], dict[str, Any]],
]
LESSON_TITLE = "Parts of a whole"
LESSON_SOURCE = "Fractions notes"


def _classify_payload(_conn: Any, _uid: int) -> str:
    return json.dumps({"page_key": PAGE_KEY, "text": ITEM_TEXT})


def _extract_payload(conn: Any, _uid: int) -> str:
    category = ensure_category(conn, "Maths")
    topic = ensure_topic(conn, category, "Fractions", owner_user_id=None)
    return json.dumps(
        {
            "area_id": category,
            "topic_id": topic,
            "page_key": PAGE_KEY,
            "blocks": [{"id": 1, "text": ITEM_TEXT}],
        }
    )


def _summary_payload(_conn: Any, _uid: int) -> str:
    return json.dumps(
        {
            "url": "https://example.test/page",
            "text_sha256": "a" * 64,
            "prompt": "Summarise the page.",
        }
    )


def _reader_payload(conn: Any, uid: int) -> str:
    document = insert_document(conn, uid, "image/png", "0" * 64, PNG_BYTES)
    return json.dumps({"document_id": document})


def _source_read_payload(_conn: Any, _uid: int) -> str:
    return json.dumps({"track_id": 1, "body": ITEM_TEXT})


def _quiz_payload(conn: Any, _uid: int) -> str:
    digest = hashlib.sha256(ITEM_TEXT.encode("utf-8")).hexdigest()
    source = put_source(conn, "https://example.test/fractions", 1, "CC-BY-SA-4.0", None, digest)
    return generate_payload(source, ITEM_TEXT, chunk_bytes=10_000_000)


def _course_payload(conn: Any, uid: int) -> str:
    course = create_course(conn, uid, "Fractions course", [CONCEPT_ID])
    concepts = [{"id": CONCEPT_ID, "label": "Fraction"}]
    return json.dumps({"course_id": course.id, "concepts": concepts})


def _lesson_payload(conn: Any, uid: int) -> str:
    """A path lesson of a goal with one source. The job is linked to the lesson by the loop."""
    track = conn.execute(
        "INSERT INTO track (user_id, name, deadline, status) VALUES (%s, 'e2e track', '2030-01-01', "
        "'active') RETURNING id",
        (uid,),
    ).fetchone()
    goal = conn.execute(
        "INSERT INTO track_goal (track_id, name) VALUES (%s, 'e2e goal') RETURNING id", (track[0],)
    ).fetchone()
    add_source(conn, uid, goal[0], "text", LESSON_SOURCE, ITEM_TEXT)
    course = create_course(conn, uid, "Fractions path", [])
    outline = [OutlineLesson(title=LESSON_TITLE, concept_ids=(str(CONCEPT_ID),))]
    assert make_path(conn, uid, course.id, goal[0], outline)
    return json.dumps({"lesson_title": LESSON_TITLE})


def _link_lesson(conn: Any, uid: int, job_id: int) -> None:
    """Link the lesson that `_lesson_payload` seeded to the job that carries its payload."""
    row = conn.execute(
        "SELECT l.id FROM course_lesson AS l JOIN course AS c ON c.id = l.course_id "
        "WHERE l.title = %s AND c.user_id = %s",
        (LESSON_TITLE, uid),
    ).fetchone()
    assert row is not None
    assert set_lesson_job(conn, uid, row[0], job_id)


def _lesson_output(conn: Any, uid: int) -> dict[str, Any]:
    """A reply the lesson check accepts: a quote of the seeded source, a card, and a check question."""
    source = conn.execute(
        "SELECT s.id FROM track_goal_source AS s JOIN track_goal AS g ON g.id = s.goal_id "
        "JOIN track AS t ON t.id = g.track_id WHERE s.label = %s AND t.user_id = %s",
        (LESSON_SOURCE, uid),
    ).fetchone()
    assert source is not None
    return {
        "explanation": "A fraction is a part of a whole.",
        "example": "Half of a pizza.",
        "quotes": [{"source_id": str(source[0]), "text": QUOTE}],
        "practice": [
            {"type": "card", "prompt": "What is a fraction?", "back": "A part of a whole."}
        ],
        "check": [
            {
                "concept_id": str(CONCEPT_ID),
                "question": "Which one is a fraction?",
                "choices": ["1/2", "2"],
                "answer_index": 0,
            }
        ],
    }


def _modelhost_payload(_conn: Any, _uid: int) -> str:
    return json.dumps({})


def _study_ask_payload(conn: Any, uid: int) -> str:
    conversation = start_conversation(
        conn, uid, "assistant", "https://example.test/fractions", "Fractions"
    )
    return json.dumps(
        {
            "task_class": TUTOR,
            "purpose": ASSISTANT,
            "prompt": "Explain fractions.",
            "ref_ids": {"conversation": conversation},
        }
    )


OUTPUT_CASES: list[OutputCase] = [
    ("scan.classify", _classify_payload, {"area": "Biology", "topic": "Cells", "candidates": []}),
    ("scan.extract", _extract_payload, {"blocks": [{"id": 1, "concepts": []}]}),
    ("page.summary", _summary_payload, {"raw": "A fraction is a part of a whole."}),
    ("reader.extract", _reader_payload, {"pages": [{"n": 1, "text": ITEM_TEXT}]}),
    (
        "track.source_read",
        _source_read_payload,
        {"concepts": [{"area": "Maths", "topic": "Fractions", "name": "Fraction"}]},
    ),
    ("quiz.generate", _quiz_payload, {"raw": json.dumps({"questions": [QUESTION]})}),
    ("course.generate", _course_payload, {"items": [COURSE_ITEM]}),
    (LESSON_KIND, _lesson_payload, _lesson_output),
    (
        "scan.match",
        lambda _conn, _uid: json.dumps({"concept_id": CONCEPT_ID}),
        {
            "concept_id": CONCEPT_ID,
            "candidates": [],
            "counts": {"pairs": 0, "name_hit": False},
            "prompt_version": "scan-match-1",
        },
    ),
    ("modelhost.use", _modelhost_payload, {"ok": True, "text": "loaded"}),
    ("modelhost.up", _modelhost_payload, {"ok": True, "text": "up"}),
    ("modelhost.status", _modelhost_payload, {"ok": True, "text": "ready"}),
    ("modelhost.measure", _modelhost_payload, {"ok": True, "text": "1.2 s"}),
    (
        "study.ask",
        _study_ask_payload,
        {"raw": "REPLY|A fraction is a part of a whole."},
    ),
]

# Kinds that are not output jobs in this repo's registry, with the reason. Each is checked against the registry.
NOT_OUTPUT_KINDS: dict[str, str] = {
    "tag": "the default kind; the worker's tag handler finishes it, and the registry has no output hook for it",
    "exam.analyse": "not a job kind: exam analysis runs through the exam lane (kinds page and signal)",
    "exam.import": "not a job kind: exam import is the exam lane kind import, not a queued job",
}


def _bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def _owner_id(db: ScratchDatabase) -> int:
    with db.connect() as conn:
        row = conn.execute("SELECT id FROM users WHERE name = %s", (USER,)).fetchone()
    assert row is not None, f"user {USER} not enrolled"
    return int(row[0])


@pytest.mark.parametrize(
    ("kind", "make_payload", "output"),
    [pytest.param(kind, make, out, id=kind) for kind, make, out in OUTPUT_CASES],
)
def test_output_kind_job_reaches_done(
    kind: str,
    make_payload: Callable[[Any, int], str],
    output: dict[str, Any] | Callable[[Any, int], dict[str, Any]],
    db: ScratchDatabase,
    live_core: str,
    enrolled: Callable[[str, str], str],
) -> None:
    laptop = enrolled(USER, LAPTOP_LABEL)
    worker = enrolled(USER, WORKER_LABEL)
    owner = _owner_id(db)
    with db.connect() as conn:
        job_id = enqueue(conn, owner, make_payload(conn, owner), kind=kind)
        if kind == LESSON_KIND:
            _link_lesson(conn, owner, job_id)
        reply = output(conn, owner) if callable(output) else output
        conn.commit()

    lease = httpx.get(
        f"{live_core}/jobs/next",
        params={"kind": kind},
        headers=_bearer(worker),
        timeout=HTTP_TIMEOUT_SECONDS,
    )
    assert lease.status_code == 200, lease.text
    assert lease.json()["id"] == job_id

    posted = httpx.post(
        f"{live_core}/jobs/{job_id}/output",
        json={"output": reply},
        params={"lease_expires_at": lease.json()["lease_expires_at"]},
        headers=_bearer(worker),
        timeout=HTTP_TIMEOUT_SECONDS,
    )
    # 204 only after the kind's output hook accepted the output and the job was marked done in one transaction.
    assert posted.status_code == 204, posted.text

    status = httpx.get(
        f"{live_core}/jobs/{job_id}", headers=_bearer(laptop), timeout=HTTP_TIMEOUT_SECONDS
    )
    assert status.status_code == 200, status.text
    assert status.json()["status"] == "done", status.json()


def test_output_cases_name_registry_output_kinds() -> None:
    registered = set(load_registry().output_hooks)
    assert {kind for kind, _make, _out in OUTPUT_CASES} == registered


@pytest.mark.parametrize("kind", sorted(NOT_OUTPUT_KINDS), ids=sorted(NOT_OUTPUT_KINDS))
def test_non_output_kind_has_no_output_hook(kind: str) -> None:
    assert NOT_OUTPUT_KINDS[kind]
    assert kind not in load_registry().output_hooks
