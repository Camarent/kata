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

STUB_HOST = "127.0.0.1"
NOT_FOUND = 404
JSON_TYPE = "application/json"
SHUTDOWN_JOIN_SECONDS = 10
# A route that returns NO_CONTENT answers 204 with no body: the core's "no relay call waits" answer.
NO_CONTENT = object()
NO_CONTENT_STATUS = 204
# An extract_output answer of scan_job_routes: the job fails at once (no 30 s wait for a timeout).
JOB_FAILED: Any = object()


@dataclass(frozen=True)
class FailedJob:
    """An extract_output answer: the job ends as failed and its status carries `output` (error, detail)."""

    output: Mapping[str, Any]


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
SCAN_GRAPH_KIND = "scan.graph"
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
        elif body["kind"] == SCAN_GRAPH_KIND:
            # A graph job is done at once: its view comes from graph_routes.
            jobs[job_id] = {"output": {}}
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


def graph_routes(
    topics: list[Any],
    page: Mapping[str, Any],
    concept_id: int,
    concept: Mapping[str, Any],
) -> dict[str, Any]:
    """Routes for the three graph reads: the topic tree, one page by key and one concept by id."""
    return {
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

        def _answer(self) -> None:
            path = self.path.split("?", 1)[0]
            length = int(self.headers.get("Content-Length") or 0)
            raw = self.rfile.read(length).decode("utf-8") if length else ""
            # The route runs under the record lock, right after its request is recorded: a route that reads
            # queries[-1] sees the query of its own request, never another thread's.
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
                answer = (reply() if callable(reply) else reply) if known else None
            if not known:
                self.send_response(NOT_FOUND)
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            if answer is NO_CONTENT:
                self.send_response(NO_CONTENT_STATUS)
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            body = json.dumps(answer).encode("utf-8")
            self.send_response(200)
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
    thread = threading.Thread(target=server.serve_forever, name="stub-core", daemon=True)
    thread.start()
    try:
        yield f"http://{STUB_HOST}:{server.server_address[1]}"
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=SHUTDOWN_JOIN_SECONDS)
