"""Stub Ollama server for tests and local dev. Standard library only; binds 127.0.0.1 on an ephemeral port.

Routes: GET /api/tags, GET /v1/models and POST /v1/chat/completions. The reply depends on the mode, set
at start or per request with the X-Stub-Mode header:
  ok         classification or tag reply when the prompt has the marker, else fixed text; the worker's
             real tag and scan prompts get the TAG and CLASS lines tag_fields and parse_classification read;
             the exam-mode page and analyse prompts get the reply lines those handlers read back; the import
             prompt gets the TITLE, Q, CHOICE, ANSWER and PICKED lines its handler reads back; an exam text holding
             UNMARKED-EXAM gets ANSWER: null, so the question has no marked answer
  length     content cut short with finish_reason 'length', the way a model stops at max_tokens
  garbage    200 with a body that is not JSON
  reasoning  empty content, a reasoning field and finish_reason 'length' when max_tokens is small
Every reply has the response shape of the real server (id, object, created, model, system_fingerprint,
choices with a message that has a reasoning field, usage); an unknown model answers 404 in the real
model_not_found shape. The shapes are the recorded samples under tests/fixtures/ollama.
Every handled request is appended to StubOllama.requests, so a test can assert what the client sent.
  error500   500 with a JSON error body
  slow       holds the reply until the test sets StubOllama.slow_gate; slow_held is set while the
             reply is held and cleared once it is written
Replies are deterministic: the same request gives the same bytes.
Response shapes follow the worker's own chat client. They are not verified against a running Ollama.
"""

from __future__ import annotations

import json
import threading
from collections.abc import Sequence
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from types import TracebackType
from typing import Any, cast

MODES = ("ok", "garbage", "length", "reasoning", "error500", "slow")
MODE_HEADER = "X-Stub-Mode"
TAGS_PATH = "/api/tags"
MODELS_PATH = "/v1/models"
CHAT_PATH = "/v1/chat/completions"
LOOPBACK = "127.0.0.1"
SERVER_THREAD_NAME = "stub-ollama"
DEFAULT_MODEL = "stub-model"
REASONING_MAX_TOKENS = 64
CLASSIFY_MARKER = "CLASSIFY"
TAG_MARKER = "TAGS"
# Substrings of the worker's real system prompts (kata_worker.model.SYSTEM_PROMPT and
# kata_worker.handlers.scan_classify.SCAN_SYSTEM_PROMPT); the line replies match what tag_fields and
# parse_classification read back.
WORKER_TAG_MARKER = "TAG: <category> | <topic>"
WORKER_SCAN_MARKER = "classify one scanned page"
# Substrings of the exam-mode worker prompts (kata_worker.handlers.exam_mode_extract.SYSTEM_PROMPT and
# kata_worker.handlers.exam_mode_analyse.SYSTEM_PROMPT); the page, analyse and import replies are lines.
EXAM_PAGE_MARKER = "You read one exam page"
EXAM_ANALYSE_MARKER = "You analyse one answered exam question"
EXAM_IMPORT_MARKER = "You read one exam file"
# An exam file text holding this marker has no marked answer: the import reply says ANSWER: null.
UNMARKED_EXAM_MARKER = "UNMARKED-EXAM"
EXAM_IMPORT_REPLY = "\n".join(
    [
        "TITLE: stub exam",
        "Q: stub question",
        "CHOICE: stub a",
        "CHOICE: stub b",
        "ANSWER: stub a",
        "PICKED: stub a",
    ]
)
EXAM_IMPORT_UNMARKED_REPLY = "\n".join(
    [
        "TITLE: stub exam",
        "Q: stub question",
        "CHOICE: stub a",
        "CHOICE: stub b",
        "ANSWER: null",
        "PICKED: null",
    ]
)
EXAM_PAGE_REPLY = "Q: stub question\nPICKED: stub a\nCHOICE: stub b"
EXAM_ANALYSE_REPLY = "TOPIC: stub-topic\nCONCEPT: stub-concept\nOUTCOME: unsure"
FENCE = "```"
CLASSIFY_REPLY = f'{FENCE}json\n{{"label": "stub-class"}}\n{FENCE}'
TAG_REPLY = "TAG: stub-category | stub-topic"
SCAN_REPLY = "CLASS: stub-area | stub-topic"
FIXED_REPLY = "stub reply"
TRUNCATED_REPLY = "stub reply cut"
REASONING_TEXT = "stub reasoning"
GARBAGE_BODY = b"<<not json>>"
STUB_ID = "chatcmpl-stub"
STUB_CREATED = 0
STUB_FINGERPRINT = "fp_ollama"


def _prompt_text(request: dict[str, Any]) -> str:
    messages = request.get("messages")
    if not isinstance(messages, list):
        return ""
    return " ".join(
        str(message.get("content", "")) for message in messages if isinstance(message, dict)
    )


def _ok_content(prompt: str) -> str:
    if CLASSIFY_MARKER in prompt:
        return CLASSIFY_REPLY
    if WORKER_SCAN_MARKER in prompt:
        return SCAN_REPLY
    if EXAM_IMPORT_MARKER in prompt:
        if UNMARKED_EXAM_MARKER in prompt:
            return EXAM_IMPORT_UNMARKED_REPLY
        return EXAM_IMPORT_REPLY
    if EXAM_PAGE_MARKER in prompt:
        return EXAM_PAGE_REPLY
    if EXAM_ANALYSE_MARKER in prompt:
        return EXAM_ANALYSE_REPLY
    if TAG_MARKER in prompt or WORKER_TAG_MARKER in prompt:
        return TAG_REPLY
    return FIXED_REPLY


def _usage(prompt: str, content: str, reasoning: str | None) -> dict[str, Any]:
    # Word counts stand in for tokens: deterministic, and the same shape as the real server's usage.
    prompt_tokens = len(prompt.split())
    completion_tokens = len(content.split()) + len((reasoning or "").split())
    return {
        "prompt_tokens": prompt_tokens,
        "prompt_tokens_details": {"cached_tokens": 0},
        "completion_tokens": completion_tokens,
        "total_tokens": prompt_tokens + completion_tokens,
    }


def _completion(
    model: str, prompt: str, content: str, reasoning: str | None, finish_reason: str
) -> dict[str, Any]:
    # The recorded truncated sample has no reasoning field; a reply that reasoned has one.
    message: dict[str, Any] = {"role": "assistant", "content": content}
    if reasoning is not None:
        message["reasoning"] = reasoning
    return {
        "id": STUB_ID,
        "object": "chat.completion",
        "created": STUB_CREATED,
        "model": model,
        "system_fingerprint": STUB_FINGERPRINT,
        "choices": [{"index": 0, "message": message, "finish_reason": finish_reason}],
        "usage": _usage(prompt, content, reasoning),
    }


def _chat_body(model: str, request: dict[str, Any], mode: str) -> dict[str, Any]:
    prompt = _prompt_text(request)
    if mode == "length":
        return _completion(model, prompt, TRUNCATED_REPLY, None, "length")
    if mode == "reasoning":
        max_tokens = request.get("max_tokens")
        if isinstance(max_tokens, int) and max_tokens <= REASONING_MAX_TOKENS:
            return _completion(model, prompt, "", REASONING_TEXT, "length")
    return _completion(model, prompt, _ok_content(prompt), REASONING_TEXT, "stop")


def _not_found_body(model: str) -> dict[str, Any]:
    # The real server's model_not_found error shape, recorded under tests/fixtures/ollama.
    return {
        "error": {
            "message": f"model '{model}' not found",
            "type": "not_found_error",
            "param": None,
            "code": None,
        }
    }


class _Handler(BaseHTTPRequestHandler):
    def log_message(self, format: str, *args: Any) -> None:
        """Keep test output free of the default per-request line."""

    @property
    def _stub(self) -> StubOllama:
        return cast(_Server, self.server).stub

    def do_GET(self) -> None:
        if self.path == TAGS_PATH:
            self._stub._record({"method": "GET", "path": TAGS_PATH})
            models = [{"name": name, "model": name} for name in self._stub.models]
            self._send_json(HTTPStatus.OK, {"models": models})
            return
        if self.path == MODELS_PATH:
            self._stub._record({"method": "GET", "path": MODELS_PATH})
            data = [
                {"id": name, "object": "model", "owned_by": "stub"} for name in self._stub.models
            ]
            self._send_json(HTTPStatus.OK, {"object": "list", "data": data})
            return
        self._send_json(HTTPStatus.NOT_FOUND, {"error": f"no route: {self.path}"})

    def do_POST(self) -> None:
        if self.path != CHAT_PATH:
            self._send_json(HTTPStatus.NOT_FOUND, {"error": f"no route: {self.path}"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Content-Length is not a number"})
            return
        if length < 0:
            # rfile.read(-1) would read to EOF and hold this request thread until the client closes.
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Content-Length is negative"})
            return
        raw = self.rfile.read(length)
        try:
            request = json.loads(raw)
        except ValueError:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": "request body is not JSON"})
            return
        model = request.get("model") if isinstance(request, dict) else None
        if not isinstance(model, str) or not model:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": "model is required"})
            return
        if model not in self._stub.models:
            self._send_json(HTTPStatus.NOT_FOUND, _not_found_body(model))
            return
        mode = self.headers.get(MODE_HEADER) or self._stub.mode
        if mode not in MODES:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": f"unknown {MODE_HEADER}: {mode}"})
            return
        if mode == "slow":
            self._stub.slow_held.set()
        self._stub._record(
            {
                "method": "POST",
                "path": CHAT_PATH,
                "model": model,
                "prompt": _prompt_text(request),
            }
        )
        if mode == "error500":
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "stub internal error"})
            return
        if mode == "garbage":
            self._send(HTTPStatus.OK, GARBAGE_BODY)
            return
        if mode == "slow":
            self._stub.slow_entered.set()
            self._stub.slow_gate.wait()
            # Clear before the reply is sent: the caller may assert on slow_held as soon as it reads the reply.
            self._stub.slow_held.clear()
        self._send_json(HTTPStatus.OK, _chat_body(model, request, mode))

    def _send_json(self, status: HTTPStatus, payload: dict[str, Any]) -> None:
        self._send(status, json.dumps(payload, sort_keys=True).encode("utf-8"))

    def _send(self, status: HTTPStatus, body: bytes) -> None:
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


class _Server(ThreadingHTTPServer):
    # Request threads are not daemons, so server_close() waits for them and stop() leaves none behind.
    daemon_threads = False

    def __init__(self, stub: StubOllama) -> None:
        self.stub = stub
        super().__init__((LOOPBACK, 0), _Handler)


class StubOllama:
    """A stub Ollama on 127.0.0.1. Use as a context manager, or call start() and stop()."""

    def __init__(self, mode: str = "ok", models: Sequence[str] = (DEFAULT_MODEL,)) -> None:
        if mode not in MODES:
            raise ValueError(f"unknown stub mode {mode!r}; use one of {', '.join(MODES)}")
        self.mode = mode
        self.models = tuple(models)
        self.slow_gate = threading.Event()
        self.slow_entered = threading.Event()
        self.slow_held = threading.Event()
        # Every handled request, in order: {"method", "path"} for GET /api/tags, plus "model" and
        # "prompt" for POST /v1/chat/completions. Guarded by a lock: request threads append from many.
        self.requests: list[dict[str, Any]] = []
        self._requests_lock = threading.Lock()
        self._server: _Server | None = None
        self._thread: threading.Thread | None = None

    def _record(self, entry: dict[str, Any]) -> None:
        with self._requests_lock:
            self.requests.append(entry)

    @property
    def host(self) -> str:
        """The bound address; valid only while the stub runs."""
        if self._server is None:
            raise RuntimeError("stub is not started")
        return str(self._server.server_address[0])

    @property
    def port(self) -> int:
        """The bound port; valid only while the stub runs."""
        if self._server is None:
            raise RuntimeError("stub is not started")
        return int(self._server.server_address[1])

    def start(self) -> None:
        if self._server is not None:
            raise RuntimeError("stub already started")
        # stop() sets slow_gate to release held replies; a restart must hold slow replies again.
        self.slow_gate.clear()
        self.slow_entered.clear()
        self.slow_held.clear()
        self._server = _Server(self)
        self._thread = threading.Thread(
            target=self._server.serve_forever, name=SERVER_THREAD_NAME, daemon=True
        )
        self._thread.start()

    def stop(self) -> None:
        server, thread = self._server, self._thread
        self._server = None
        self._thread = None
        if server is None or thread is None:
            return
        self.slow_gate.set()  # release held replies so their request threads can finish
        server.shutdown()
        server.server_close()
        thread.join()

    def __enter__(self) -> StubOllama:
        self.start()
        return self

    def __exit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        tb: TracebackType | None,
    ) -> None:
        self.stop()
