"""Stub Ollama server for tests and local dev. Standard library only; binds 127.0.0.1 on an ephemeral port.

Routes: GET /api/tags and POST /v1/chat/completions. The reply depends on the mode, set at start or
per request with the X-Stub-Mode header:
  ok         classification or tag reply when the prompt has the marker, else fixed text; the worker's
             real tag and scan prompts get the JSON replies parse_tag and parse_classification read
Every handled request is appended to StubOllama.requests, so a test can assert what the client sent.
  garbage    200 with a body that is not JSON
  reasoning  empty content, a reasoning field and finish_reason 'length' when max_tokens is small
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

MODES = ("ok", "garbage", "reasoning", "error500", "slow")
MODE_HEADER = "X-Stub-Mode"
TAGS_PATH = "/api/tags"
CHAT_PATH = "/v1/chat/completions"
LOOPBACK = "127.0.0.1"
SERVER_THREAD_NAME = "stub-ollama"
DEFAULT_MODEL = "stub-model"
REASONING_MAX_TOKENS = 64
CLASSIFY_MARKER = "CLASSIFY"
TAG_MARKER = "TAGS"
# Substrings of the worker's real system prompts (kata_worker.model.SYSTEM_PROMPT and
# kata_worker.handlers.scan_classify.SCAN_SYSTEM_PROMPT); the JSON replies match what parse_tag and
# parse_classification read back.
WORKER_TAG_MARKER = '"category"'
WORKER_SCAN_MARKER = "classify one scanned page"
CLASSIFY_REPLY = "label: stub-class"
TAG_REPLY = json.dumps({"category": "stub-category", "topic": "stub-topic"})
SCAN_REPLY = json.dumps({"area": "stub-area", "topic": "stub-topic", "candidates": []})
FIXED_REPLY = "stub reply"
REASONING_TEXT = "stub reasoning"
GARBAGE_BODY = b"<<not json>>"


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
    if TAG_MARKER in prompt or WORKER_TAG_MARKER in prompt:
        return TAG_REPLY
    return FIXED_REPLY


def _envelope(model: str, message: dict[str, str], finish_reason: str) -> dict[str, Any]:
    return {
        "object": "chat.completion",
        "model": model,
        "choices": [
            {
                "index": 0,
                "message": {"role": "assistant", **message},
                "finish_reason": finish_reason,
            }
        ],
    }


def _chat_body(model: str, request: dict[str, Any], mode: str) -> dict[str, Any]:
    if mode == "reasoning":
        max_tokens = request.get("max_tokens")
        if isinstance(max_tokens, int) and max_tokens <= REASONING_MAX_TOKENS:
            return _envelope(model, {"content": "", "reasoning": REASONING_TEXT}, "length")
    return _envelope(model, {"content": _ok_content(_prompt_text(request))}, "stop")


class _Handler(BaseHTTPRequestHandler):
    def log_message(self, format: str, *args: Any) -> None:
        """Keep test output free of the default per-request line."""

    @property
    def _stub(self) -> StubOllama:
        return cast(_Server, self.server).stub

    def do_GET(self) -> None:
        if self.path != TAGS_PATH:
            self._send_json(HTTPStatus.NOT_FOUND, {"error": f"no route: {self.path}"})
            return
        self._stub._record({"method": "GET", "path": TAGS_PATH})
        models = [{"name": name, "model": name} for name in self._stub.models]
        self._send_json(HTTPStatus.OK, {"models": models})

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
            self._send_json(HTTPStatus.NOT_FOUND, {"error": f"model not found: {model}"})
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
