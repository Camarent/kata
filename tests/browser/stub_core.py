"""A stub core server for browser tests: serves JSON for the /v1 routes a test passes in.

The extension talks to the core over HTTP; a browser test points the extension at this stub instead
of a real core. Routes are data: the test maps a path (for example "/v1/courses") to the JSON body
it wants answered, and every other path gets a 404. Nothing here reaches beyond 127.0.0.1.
"""

from __future__ import annotations

import json
import threading
from collections import ChainMap
from collections.abc import Callable, Generator, Mapping
from contextlib import contextmanager
from dataclasses import dataclass
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

from browser.serving import serving

STUB_HOST = "127.0.0.1"
NOT_FOUND = 404
JSON_TYPE = "application/json"
# A route that returns NO_CONTENT answers 204 with no body: the core's "no relay call waits" answer.
NO_CONTENT = object()
NO_CONTENT_STATUS = 204


@dataclass(frozen=True, slots=True)
class HeldReply:
    """A route's answer that waits on `event` (up to `timeout_seconds`) before `reply` is sent.

    The wait runs outside the core's record lock, so a held request never blocks other requests.
    `answered` (optional) is set once the stub has finished the held request: its answer is written, or the
    write failed because the client already went away (a Stop aborts the panel's request).
    """

    event: threading.Event
    timeout_seconds: float
    reply: Any
    answered: threading.Event | None = None


# An extract_output answer of scan_job_routes: the job fails at once (no 30 s wait for a timeout).
JOB_FAILED: Any = object()


@dataclass(frozen=True)
class FailedJob:
    """An extract_output answer: the job ends as failed and its status carries `output` (error, detail)."""

    output: Mapping[str, Any]


@dataclass(frozen=True)
class StatusReply:
    """A route answer with its HTTP status, for a reply that is not 200: a queued 202 or a refused 413."""

    status: int
    body: Any


RELAY_NEXT_PATH = "/relay/next"
# The panel probes the server link on open; an unanswered probe leaves the panel offline. A route a test
# passes for this path wins over the default answer.
HEALTH_PATH = "/v1/health/deep"
HEALTH_REPLY: Any = {"status": "ok", "checks": {}}


def relay_routes(call: Mapping[str, Any]) -> dict[str, Any]:
    """Routes for the add-on relay loop: the first GET /relay/next leases `call`, later ones answer 204.

    The result and fail posts of that call are accepted. `call` is the NextResponse body the core sends
    (id, lease_expires_at, request).
    """
    queue = [dict(call)]

    def next_call() -> Any:
        return queue.pop(0) if queue else NO_CONTENT

    call_id = call["id"]
    return {
        RELAY_NEXT_PATH: next_call,
        f"/relay/{call_id}/result": {"ok": True},
        f"/relay/{call_id}/fail": {"ok": True},
    }


SCAN_JOBS_PATH = "/jobs"
JOB_PATH_PREFIX = "/jobs/"
SCAN_CLASSIFY_KIND = "scan.classify"
SCAN_EXTRACT_KIND = "scan.extract"
# Job ids the scan routes answer: 1..MAX_SCAN_JOBS, a route per id (the stub matches exact paths).
MAX_SCAN_JOBS = 32


def scan_job_routes(
    bodies: list[str],
    classify_output: Mapping[str, Any],
    extract_output: Callable[[int, int], Mapping[str, Any] | None],
) -> dict[str, Any]:
    """Routes for the scan job queue: POST /jobs queues a job, GET /jobs/<id> answers its status.

    The job kind comes from the POST body (`bodies` must be the stub_core bodies list, so the newest
    body is the one being answered). A classify job is done at once with `classify_output`. An extract
    job carries one chunk, its id is the chunk index; `extract_output(chunk, attempt)` gives its output
    (attempt counts the extract jobs of that chunk, from 1) or None while the job still runs, or
    `JOB_FAILED` when the job ends as failed at once, or `FailedJob(output)` to end it as failed with
    the output (the error code and detail) the core stores.
    """
    jobs: dict[int, dict[str, Any]] = {}
    attempts: dict[int, int] = {}

    def queue_job() -> dict[str, int]:
        body = json.loads(bodies[-1])
        job_id = len(jobs) + 1
        if body["kind"] == SCAN_CLASSIFY_KIND:
            jobs[job_id] = {"output": dict(classify_output)}
        else:
            chunk = json.loads(body["payload"])["blocks"][0]["id"]
            attempt = attempts.get(chunk, 0) + 1
            attempts[chunk] = attempt
            jobs[job_id] = {"chunk": chunk, "attempt": attempt}
        return {"id": job_id}

    def job_status(job_id: int) -> dict[str, Any]:
        job = jobs.get(job_id)
        if job is None:
            return {"status": "failed"}
        if "output" in job:
            return {"status": "done", "output": job["output"]}
        output = extract_output(job["chunk"], job["attempt"])
        if output is None:
            return {"status": "running"}
        if isinstance(output, FailedJob):
            return {"status": "failed", "output": dict(output.output)}
        if output is JOB_FAILED:
            return {"status": "failed"}
        return {"status": "done", "output": dict(output)}

    routes: dict[str, Any] = {SCAN_JOBS_PATH: queue_job}
    for job_id in range(1, MAX_SCAN_JOBS + 1):
        routes[f"{JOB_PATH_PREFIX}{job_id}"] = lambda job_id=job_id: job_status(job_id)
    return routes


# The marks reads of the stored page rows (extension/src/sidepanelRows.ts readPageStates): no concept marks
# and no stored page blocks, so every row reads New with no definition line. A 404 here fails the whole row
# load and the graph never draws, so the graph routes answer these too.
MARKS_ROUTES: dict[str, Any] = {
    "/concepts/marks": [],
    "/scan/marks": {"area": "", "area_id": 0, "blocks": [], "topic": "", "topic_id": 0},
}


def graph_routes(
    topics: list[Any],
    page: Mapping[str, Any],
    concept_id: int,
    concept: Mapping[str, Any],
) -> dict[str, Any]:
    """Routes for the stored graph reads: the topic tree, one page by key, one concept by id, and the two marks reads the row load needs."""
    return {
        **MARKS_ROUTES,
        "/v1/graph/topics": topics,
        "/v1/graph/pages": dict(page),
        f"/v1/graph/concepts/{concept_id}": dict(concept),
    }


STUDY_REPORTS_PATH = "/v1/study/reports"
STUDY_REPORT_REPLY = {
    "created_at": "2026-01-01T00:00:00Z",
    "entity": "concept",
    "entity_id": 0,
    "id": 1,
    "note": "",
    "prior_trust": None,
    "reviewed_at": None,
    "status": "open",
}


def study_report_routes() -> dict[str, Any]:
    """Routes for the study report create method: POST /v1/study/reports answers one open report."""
    return {STUDY_REPORTS_PATH: dict(STUDY_REPORT_REPLY)}


STUDY_QUIZ_ID = 1
STUDY_QUIZ_POINT_ID = 21
STUDY_QUIZ_QUOTE = "Heat spreads through the base"
STUDY_QUIZ_ANSWER_REPLY = {
    "ask_id": None,
    "attempt_id": 1,
    "quote": STUDY_QUIZ_QUOTE,
    "status": "graded",
    "verdict": "correct",
}
STUDY_GRADE_ASK_ID = 1
EXPLAIN_JOB_ID = 1
EXPLAIN_COVERED_CONCEPT = 1
EXPLAIN_MISSED_CONCEPT = 2
CALIBRATION_RUN_ID = 1
CALIBRATION_FIRST_PROBE = 30
# The concept the stub's calibration run probes, as the real reply's probe_name carries it.
CALIBRATION_PROBE_NAME = "pan"
# Probes a calibration run serves before it is done: the next call after the cap answers done with no probe.
CALIBRATION_PROBE_CAP = 4
DAILY_POINT_IDS = (11, 12, 13, 14)
ASSISTANT_CONVERSATION_ID = 1
ASSISTANT_USER_TURN_ID = 1
ASSISTANT_KATA_TURN_ID = 2
ASSISTANT_KATA_TEXT = "The base spreads heat to the whole pan."
# The kata turn the stub answers a posted text turn with (the second and later posts to the turns route):
# distinct from ASSISTANT_KATA_TEXT, so a test can tell the submit's reply apart from the mode button's.
ASSISTANT_REPLY_TEXT = "Noted: heat moves through the base by conduction."
KATA_ROLE = "kata"
USER_ROLE = "user"


def study_routes() -> dict[str, Any]:
    """Routes for the study quiz, explain back, calibration, daily and assistant calls, with canned replies.

    A quiz item is graded correct with its exact quote. An explain back covers one concept and misses
    another. A calibration run serves CALIBRATION_PROBE_CAP probes, then answers done. A daily session holds
    one item per DAILY_POINT_IDS entry, each answered correct. An assistant conversation holds one user turn
    and one kata turn that references the quiz (ref_kind quiz, ref_id STUDY_QUIZ_ID), so the assistant's quiz
    view can grade its answer through the quiz item route. The first post to the turns route answers that
    conversation; later posts answer it with an extra kata turn of ASSISTANT_REPLY_TEXT.
    """
    probes_served = 0

    def next_probe() -> dict[str, Any]:
        nonlocal probes_served
        probes_served += 1
        done = probes_served > CALIBRATION_PROBE_CAP
        return {
            "run_id": CALIBRATION_RUN_ID,
            "asked": min(probes_served, CALIBRATION_PROBE_CAP),
            "done": done,
            "probe": None if done else CALIBRATION_FIRST_PROBE + probes_served,
            "written": [],
            "written_names": [],
            "probe_name": None if done else CALIBRATION_PROBE_NAME,
            "detail": None,
        }

    user_turn = {
        "ask_id": None,
        "id": ASSISTANT_USER_TURN_ID,
        "ref_id": None,
        "ref_kind": None,
        "role": USER_ROLE,
        "selection": "",
        "text": "What does the base do?",
    }
    kata_turn = {
        "ask_id": None,
        "id": ASSISTANT_KATA_TURN_ID,
        "ref_id": STUDY_QUIZ_ID,
        "ref_kind": "quiz",
        "role": KATA_ROLE,
        "selection": "",
        "text": ASSISTANT_KATA_TEXT,
    }
    conversation = {
        "id": ASSISTANT_CONVERSATION_ID,
        "mode": "assistant",
        "page_title": GRAPH_CLAIM_SOURCE,
        "page_url": "https://example.test/lesson",
        "turns": [user_turn, kata_turn],
    }
    turns_posts = 0

    def post_turn() -> dict[str, Any]:
        # The first post is a mode button (its reply is the base conversation); a posted text turn gets
        # ASSISTANT_REPLY_TEXT as its kata turn, so a test can wait on the submit's own reply.
        nonlocal turns_posts
        turns_posts += 1
        if turns_posts == 1:
            return conversation
        reply = {
            **kata_turn,
            "id": ASSISTANT_KATA_TURN_ID + turns_posts,
            "text": ASSISTANT_REPLY_TEXT,
        }
        return dict(conversation, turns=[user_turn, kata_turn, reply])

    daily_items = [
        {
            "concept_id": point_id,
            "kind": kind,
            "point_id": point_id,
            "qtype": "fact",
            "question_text": f"Daily question {point_id}",
        }
        for point_id, kind in zip(DAILY_POINT_IDS, ("review", "new", "cold", "review"), strict=True)
    ]
    routes: dict[str, Any] = {
        "/v1/study/quizzes": {
            "id": STUDY_QUIZ_ID,
            "items": [
                {
                    "attempt_id": None,
                    "point_id": STUDY_QUIZ_POINT_ID,
                    "pos": 0,
                    "qtype": "exact",
                    "question_text": "How does heat move?",
                }
            ],
        },
        f"/v1/study/quizzes/{STUDY_QUIZ_ID}": {
            "id": STUDY_QUIZ_ID,
            "items": [
                {
                    "attempt_id": None,
                    "point_id": STUDY_QUIZ_POINT_ID,
                    "pos": 0,
                    "qtype": "recall",
                    "question_text": "How does heat move?",
                }
            ],
        },
        f"/v1/study/quizzes/{STUDY_QUIZ_ID}/items/0/answer": dict(STUDY_QUIZ_ANSWER_REPLY),
        f"/v1/study/asks/{STUDY_GRADE_ASK_ID}/grade": {
            "ask_id": STUDY_GRADE_ASK_ID,
            "attempt_id": 1,
            "quote": STUDY_QUIZ_QUOTE,
            "status": "graded",
            "verdict": "correct",
        },
        "/study/explain-back": {"job_id": EXPLAIN_JOB_ID, "status": "pending"},
        f"/study/explain-back/{EXPLAIN_JOB_ID}": {
            "job_id": EXPLAIN_JOB_ID,
            "status": "answered",
            "covered": [EXPLAIN_COVERED_CONCEPT],
            "missed": [EXPLAIN_MISSED_CONCEPT],
            "wrong": [],
            "follow_up": None,
        },
        "/study/calibration": next_probe,
        f"/study/calibration/{CALIBRATION_RUN_ID}/next": next_probe,
        f"/study/calibration/{CALIBRATION_RUN_ID}/answer": next_probe,
        "/v1/study/daily": {"items": daily_items},
        "/v1/study/assistant/conversations": dict(conversation, turns=[]),
        f"/v1/study/assistant/conversations/{ASSISTANT_CONVERSATION_ID}": conversation,
        f"/v1/study/assistant/conversations/{ASSISTANT_CONVERSATION_ID}/turns": post_turn,
    }
    for point_id in DAILY_POINT_IDS:
        routes[f"/v1/study/daily/items/{point_id}/answer"] = dict(STUDY_QUIZ_ANSWER_REPLY)
    return routes


MINI_QUIZ_PATH = "/quiz/mini"
QUIZ_ANSWER_PATH = "/quiz/answer"
MINI_QUIZ_QUOTE = "A kata is a practised form"


def mini_quiz_routes(questions: list[dict[str, Any]]) -> dict[str, Any]:
    """Routes for the on-page quiz: GET /quiz/mini answers `questions`, POST /quiz/answer grades right.

    The answer reply has the core's AnswerOut shape: the first choice is the right one.
    """
    return {
        MINI_QUIZ_PATH: questions,
        QUIZ_ANSWER_PATH: {
            "correct": True,
            "state": "learning",
            "right_index": 0,
            "quote": MINI_QUIZ_QUOTE,
            "concept": {"id": 1, "label": "Kata", "state": "learning"},
        },
    }


GRAPH_CLAIM_SOURCE = "Kitchen guide"
GRAPH_CLAIM_ANSWER = "Heat spreads through the base"
CLAIM_POINT_ID = 3


def claim_page(claim_source: str | None) -> dict[str, Any]:
    """A graph page with one claim point: its claim_source (None for a plain point) is what the view shows."""
    point = {
        "id": CLAIM_POINT_ID,
        "question": "How does heat move?",
        "answer": GRAPH_CLAIM_ANSWER,
        "claim_source": claim_source,
        "priority": "core",
        "private": False,
        "qtype": "fact",
        "quote": "",
        "trust": "high",
    }
    return {
        "page_key": "https://example.test/lesson",
        "concepts": [],
        "contexts": [],
        "mentions": [],
        "points": [point],
    }


def source_read_routes(track_id: int, rows: list[Any]) -> dict[str, Any]:
    """Routes for one pasted-source read: POST source-reads queues it as job 1, GET /jobs/1 answers done with `rows`."""
    return {
        f"/v1/tracks/{track_id}/source-reads": {"job_id": 1},
        f"{JOB_PATH_PREFIX}1": {"status": "done", "output": {"rows": rows}},
    }


def _mark_answered(held: HeldReply | None) -> None:
    """Sets the held answer's `answered` event once the held request is finished, also when its write failed."""
    if held is not None and held.answered is not None:
        held.answered.set()


def _handler_for(
    routes: Mapping[str, Any],
    received: list[str] | None,
    bodies: list[str] | None = None,
    queries: list[str] | None = None,
    headers: list[dict[str, str]] | None = None,
) -> type[BaseHTTPRequestHandler]:
    """A request handler class that answers each routed path with its JSON body.

    When `received` is given, every request is appended to it as "METHOD /path" so a test can assert
    that the extension sent it. `bodies` gets the raw request body of each request, in the same order.
    `queries` gets the raw query string of each request (without the "?"), e.g. the relay poll's kinds.
    `headers` gets each request's headers as a lower-case-name dict, in the same order. The four lists are
    appended under one lock, so concurrent requests cannot interleave between them and keep them index-aligned.
    """
    record_lock = threading.Lock()
    # ChainMap keeps the test's dict live (a test may add a route after the stub started); the health
    # default is the fallback, so a route a test passes for HEALTH_PATH wins.
    routes = ChainMap(routes, {HEALTH_PATH: HEALTH_REPLY})

    class _StubHandler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            self._answer()

        def do_POST(self) -> None:
            self._answer()

        def do_PUT(self) -> None:
            self._answer()

        def do_DELETE(self) -> None:
            self._answer()

        def do_PATCH(self) -> None:
            self._answer()

        def _answer(self) -> None:
            path = self.path.split("?", 1)[0]
            length = int(self.headers.get("Content-Length") or 0)
            raw = self.rfile.read(length).decode("utf-8") if length else ""
            # The route runs under the record lock, right after its request is recorded: a route that reads
            # queries[-1] sees the query of its own request, never another thread's.
            held: HeldReply | None = None
            with record_lock:
                if bodies is not None:
                    bodies.append(raw)
                if queries is not None:
                    queries.append(self.path.partition("?")[2])
                if headers is not None:
                    headers.append({name.lower(): value for name, value in self.headers.items()})
                if received is not None:
                    received.append(f"{self.command} {path}")
                known = path in routes
                # A route may be a callable that returns the body per request, so a test can answer a later GET differently.
                reply = routes.get(path)
                # The callable is resolved first, so a callable that returns a HeldReply is held like a HeldReply route.
                value = (reply() if callable(reply) else reply) if known else None
                if isinstance(value, HeldReply):
                    held = value
                    answer = None
                else:
                    answer = value
            if held is not None:
                # Wait outside the lock: the held request blocks only itself, not the other requests of the stub.
                held.event.wait(held.timeout_seconds)
                answer = held.reply
            if not known:
                self.send_response(NOT_FOUND)
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            try:
                self._send_answer(answer)
            finally:
                _mark_answered(held)

        def _send_answer(self, answer: Any) -> None:
            if answer is NO_CONTENT:
                self.send_response(NO_CONTENT_STATUS)
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            status, payload = (answer.status, answer.body) if isinstance(answer, StatusReply) else (200, answer)
            body = json.dumps(payload).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", JSON_TYPE)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, format: str, *args: Any) -> None:
            return

    return _StubHandler


@contextmanager
def stub_core(
    routes: Mapping[str, Any],
    received: list[str] | None = None,
    bodies: list[str] | None = None,
    queries: list[str] | None = None,
    headers: list[dict[str, str]] | None = None,
) -> Generator[str]:
    """Serve routes on 127.0.0.1 port 0 for the duration of the with-block; yield the base URL.

    `received` (optional) collects the "METHOD /path" of every request, `bodies` the raw body of each
    request in the same order, `queries` the raw query string of each, `headers` the lower-case header
    dict of each, see _handler_for.
    """
    server = ThreadingHTTPServer(
        (STUB_HOST, 0), _handler_for(routes, received, bodies, queries, headers)
    )
    with serving(server):
        yield f"http://{STUB_HOST}:{server.server_address[1]}"
