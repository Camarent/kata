"""A fake Anthropic Messages server for browser tests: records each request and answers POST /v1/messages.

The add-on's cloud call posts the Messages body with the user's key to the stored base URL. This fake runs
on 127.0.0.1 (an ephemeral port) and appends each request's headers and body to the list the test passes in,
so the test can check what the add-on sent. Nothing here reaches beyond 127.0.0.1.
"""

from __future__ import annotations

import json
import re
from collections.abc import Callable, Generator, Mapping
from contextlib import contextmanager
from dataclasses import dataclass
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

from browser.serving import serving

FAKE_HOST = "127.0.0.1"
MESSAGES_PATH = "/v1/messages"
# The text the fake answers with; the relay posts the raw answer JSON, so this text is in the post.
ANSWER_TEXT = "FAKE CLOUD ANSWER"
INPUT_TOKENS = 11
OUTPUT_TOKENS = 4
NOT_FOUND = 404
OK = 200
JSON_TYPE = "application/json"
# Distinctive substrings of the worker's four scan system prompts (kata_worker/handlers/scan_*.py,
# kata_worker/match_prompt.py); the Messages body carries the neutral request's system verbatim.
CLASSIFY_MARKER = "You classify one scanned page"
EXTRACT_MARKER = "You read the blocks of a course page"
GRAPH_MARKER = "write its knowledge graph"
MATCH_MARKER = "You judge how two concepts"
# Distinctive substrings of the core's study prompts (kata_core/study/prompts.py). A study ask carries its
# whole prompt as the user text, with an empty system prompt.
REWRITE_MARKER = "Rewrite the study question below"
GRADE_MARKER = "Grade the learner answer against the reference answer"
EXPLAIN_BACK_MARKER = "Compare the learner explanation with each numbered point"
TRANSCRIPT_MARKER = "Read the transcript below as a tutor"
ASSISTANT_MARKER = "You are the tutor for the page below"
EARLIER_REPLY_PREFIX = "Earlier kata turn: "
POINT_LINE = re.compile(r"^(\d+): ", re.MULTILINE)
# The numbered candidates of a match request, one `Candidate <n>:` line each (match_prompt).
CANDIDATE_NUMBER = re.compile(r"^Candidate (\d+): ", re.MULTILINE)
ANSWER_PREFIX = "ANSWER: "
CONCEPT_TAG = "CONCEPT"
ROW_TAGS = ("POINT", "CONTEXT", "MENTIONED", "EDGE")
# A parsed Messages body to the (HTTP status, error body) that fails it; None answers the body normally.
FailureFor = Callable[[dict[str, Any]], tuple[int, dict[str, Any]] | None]


@dataclass(frozen=True, slots=True)
class RecordedRequest:
    """One request the fake received: method, path, headers (lower-case names) and raw body."""

    method: str
    path: str
    headers: dict[str, str]
    body: str


@dataclass(frozen=True, slots=True)
class LinePlan:
    """The line-format replies the fake answers the worker's scan prompts with.

    classify_area/classify_topic go on the CLASS line; extract_concepts maps a word to its concept name:
    each scan.extract block gets one CONCEPT line per word its text holds; graph_reply is the D10 line block of the page; match_reply is
    the match judge's ANSWER fields, given once per candidate of the request under its number.
    """

    classify_area: str
    classify_topic: str
    extract_concepts: Mapping[str, str]
    graph_reply: str
    match_reply: str


@dataclass(frozen=True, slots=True)
class StudyPlan:
    """The replies the fake gives to the study prompts, in the line formats of LINE_FIELDS.

    `answer` is the tutor reply to a first question, `follow_up` the reply once the prompt quotes an
    earlier kata turn. `grade_verdict` goes on the GRADE line. An explain back covers the first numbered
    point and misses the others.
    """

    answer: str = "FAKE TUTOR ANSWER"
    follow_up: str = "FAKE FOLLOW UP ANSWER"
    grade_verdict: str = "partial"


def study_reply(prompt: str, plan: StudyPlan) -> str | None:
    """The reply lines for one study prompt by its purpose; None when `prompt` is no study prompt."""
    if ASSISTANT_MARKER in prompt:
        return f"REPLY|{plan.follow_up if EARLIER_REPLY_PREFIX in prompt else plan.answer}"
    if GRADE_MARKER in prompt:
        return f"GRADE|{plan.grade_verdict}|fake reason"
    if EXPLAIN_BACK_MARKER in prompt:
        covered, *missed = POINT_LINE.findall(prompt)
        lines = [f"COVERED|{covered}"]
        for label in missed:
            lines.extend((f"MISSED|{label}", f"ASK|{label}|What about point {label}?"))
        return "\n".join(lines)
    if REWRITE_MARKER in prompt:
        return "QUESTION|What is the rewritten question?|fake short answer"
    if TRANSCRIPT_MARKER in prompt:
        return "OFFER|Fake concept|It matters for the test"
    return None


def _user_text(body: dict[str, Any]) -> str:
    """The text of the first user message of a Messages body."""
    messages = body.get("messages")
    if not isinstance(messages, list) or not messages:
        return ""
    content = messages[0].get("content")
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "".join(
            block.get("text", "")
            for block in content
            if isinstance(block, dict) and block.get("type") == "text"
        )
    return ""


def study_prompts(requests: list[RecordedRequest], marker: str) -> list[str]:
    """The user texts of the recorded requests that are the study prompt of `marker`, in order."""
    texts = (_user_text(json.loads(request.body)) for request in requests if request.body)
    return [text for text in texts if marker in text]


def _rows_by_concept(graph_reply: str) -> dict[str, list[str]]:
    """The POINT, CONTEXT, MENTIONED and EDGE lines of a graph reply, keyed by the CONCEPT line they follow.

    An extract reply gives a concept the same row lines, so the scan.extract answer carries the rows the graph reply had.
    """
    rows: dict[str, list[str]] = {}
    concept: str | None = None
    for line in graph_reply.splitlines():
        tag, _, body = line.partition(": ")
        if tag == CONCEPT_TAG:
            concept = body
            rows.setdefault(body, [])
        elif tag in ROW_TAGS and concept is not None:
            rows[concept].append(line)
    return rows


def line_reply(body: dict[str, Any], plan: LinePlan, study: StudyPlan = StudyPlan()) -> str:
    """The reply text for one Messages body, dispatched on the system prompt of the scan task classes.

    classify answers CLASS plus one PICKS line naming every chunk id of the request; extract answers
    one BLOCK line per request block with its CONCEPT line; graph and match answer the plan's lines.
    A study prompt (in the user text) answers by its purpose from `study`.
    """
    system = str(body.get("system") or "")
    user = _user_text(body)
    reply = study_reply(user, study)
    if reply is not None:
        return reply
    if CLASSIFY_MARKER in system:
        chunks = json.loads(user).get("chunks") or []
        picks = ", ".join(str(chunk["id"]) for chunk in chunks)
        return f"CLASS: {plan.classify_area} | {plan.classify_topic}\nPICKS: {picks}"
    if EXTRACT_MARKER in system:
        rows = _rows_by_concept(plan.graph_reply)
        lines = []
        for block in json.loads(user).get("blocks") or []:
            lines.append(f"BLOCK: {block['id']}")
            for word, name in plan.extract_concepts.items():
                if word not in block["text"]:
                    continue
                lines.append(f"CONCEPT: {word} | {name} | what {name.lower()} means in this block")
                lines.extend(rows.get(name, []))
        return "\n".join(lines)
    if GRAPH_MARKER in system:
        return plan.graph_reply
    if MATCH_MARKER in system:
        fields = plan.match_reply.removeprefix(ANSWER_PREFIX)
        return "\n".join(
            f"ANSWER: {number} | {fields}" for number in CANDIDATE_NUMBER.findall(user)
        )
    return ANSWER_TEXT


def _answer_for(model: Any, text: str) -> dict[str, Any]:
    """A Messages answer: the request's model, one text block and the usage block."""
    return {
        "id": "msg_fake",
        "type": "message",
        "role": "assistant",
        "model": model,
        "content": [{"type": "text", "text": text}],
        "stop_reason": "end_turn",
        "usage": {"input_tokens": INPUT_TOKENS, "output_tokens": OUTPUT_TOKENS},
    }


def _handler_for(
    requests: list[RecordedRequest],
    status: int = OK,
    answer_for: Callable[[dict[str, Any]], str] | None = None,
    failure_for: FailureFor | None = None,
) -> type[BaseHTTPRequestHandler]:
    """A request handler class that records each request and answers the Messages path.

    With `status` other than 200 the Messages path answers that status with an Anthropic error body.
    `answer_for` maps the parsed request body to the reply text; None answers ANSWER_TEXT.
    `failure_for` maps the parsed request body to a (status, error body) reply, or None to answer normally.
    """

    class _FakeAnthropicHandler(BaseHTTPRequestHandler):
        def _reply(self, reply_status: int, payload: dict[str, Any]) -> None:
            encoded = json.dumps(payload).encode("utf-8")
            self.send_response(reply_status)
            self.send_header("Content-Type", JSON_TYPE)
            self.send_header("Content-Length", str(len(encoded)))
            self.end_headers()
            self.wfile.write(encoded)

        def do_POST(self) -> None:
            path = self.path.split("?", 1)[0]
            length = int(self.headers.get("Content-Length") or 0)
            raw = self.rfile.read(length).decode("utf-8") if length else ""
            headers = {name.lower(): value for name, value in self.headers.items()}
            requests.append(RecordedRequest(self.command, path, headers, raw))
            if path != MESSAGES_PATH:
                self.send_response(NOT_FOUND)
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            if status != OK:
                self._reply(status, {"type": "error", "error": {"type": "authentication_error"}})
                return
            parsed = json.loads(raw) if raw else {}
            if failure_for is not None:
                failure = failure_for(parsed)
                if failure is not None:
                    self._reply(*failure)
                    return
            text = answer_for(parsed) if answer_for is not None else ANSWER_TEXT
            self._reply(OK, _answer_for(parsed.get("model"), text))

        def log_message(self, format: str, *args: Any) -> None:
            return

    return _FakeAnthropicHandler


@contextmanager
def fake_anthropic(
    requests: list[RecordedRequest],
    status: int = OK,
    answer_for: Callable[[dict[str, Any]], str] | None = None,
    failure_for: FailureFor | None = None,
) -> Generator[str]:
    """Serve the fake Anthropic API for the with-block; yield its base URL (http://127.0.0.1:<port>).

    Each request is appended to `requests` in arrival order, so a test reads the headers and body the
    add-on sent. `answer_for` maps a parsed request body to the reply text (see line_reply).
    `failure_for` maps a parsed request body to (status, error body) to fail that request, or None to
    answer it as `answer_for` does; without it every request is answered as before.
    """
    handler = _handler_for(requests, status, answer_for, failure_for)
    server = ThreadingHTTPServer((FAKE_HOST, 0), handler)
    with serving(server):
        yield f"http://{FAKE_HOST}:{server.server_address[1]}"
