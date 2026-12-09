"""A fake Anthropic Messages server for browser tests: records each request and answers POST /v1/messages.

The add-on's cloud call posts the Messages body with the user's key to the stored base URL. This fake runs
on 127.0.0.1 (an ephemeral port) and appends each request's headers and body to the list the test passes in,
so the test can check what the add-on sent. Nothing here reaches beyond 127.0.0.1.
"""

from __future__ import annotations

import json
import threading
from collections.abc import Generator
from contextlib import contextmanager
from dataclasses import dataclass
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

FAKE_HOST = "127.0.0.1"
MESSAGES_PATH = "/v1/messages"
# The text the fake answers with; the relay posts the raw answer JSON, so this text is in the post.
ANSWER_TEXT = "FAKE CLOUD ANSWER"
INPUT_TOKENS = 11
OUTPUT_TOKENS = 4
NOT_FOUND = 404
OK = 200
JSON_TYPE = "application/json"
SHUTDOWN_JOIN_SECONDS = 10


@dataclass(frozen=True, slots=True)
class RecordedRequest:
    """One request the fake received: method, path, headers (lower-case names) and raw body."""

    method: str
    path: str
    headers: dict[str, str]
    body: str


def _answer_for(model: Any) -> dict[str, Any]:
    """A Messages answer: the request's model, one text block and the usage block."""
    return {
        "id": "msg_fake",
        "type": "message",
        "role": "assistant",
        "model": model,
        "content": [{"type": "text", "text": ANSWER_TEXT}],
        "stop_reason": "end_turn",
        "usage": {"input_tokens": INPUT_TOKENS, "output_tokens": OUTPUT_TOKENS},
    }


def _handler_for(requests: list[RecordedRequest], status: int = OK) -> type[BaseHTTPRequestHandler]:
    """A request handler class that records each request and answers the Messages path.

    With `status` other than 200 the Messages path answers that status with an Anthropic error body.
    """

    class _FakeAnthropicHandler(BaseHTTPRequestHandler):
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
                error = json.dumps({"type": "error", "error": {"type": "authentication_error"}})
                failed = error.encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", JSON_TYPE)
                self.send_header("Content-Length", str(len(failed)))
                self.end_headers()
                self.wfile.write(failed)
                return
            body = json.dumps(_answer_for(json.loads(raw).get("model"))).encode("utf-8")
            self.send_response(OK)
            self.send_header("Content-Type", JSON_TYPE)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, format: str, *args: Any) -> None:
            return

    return _FakeAnthropicHandler


@contextmanager
def fake_anthropic(requests: list[RecordedRequest], status: int = OK) -> Generator[str]:
    """Serve the fake Anthropic API for the with-block; yield its base URL (http://127.0.0.1:<port>).

    Each request is appended to `requests` in arrival order, so a test reads the headers and body the
    add-on sent.
    """
    server = ThreadingHTTPServer((FAKE_HOST, 0), _handler_for(requests, status))
    thread = threading.Thread(target=server.serve_forever, name="fake-anthropic", daemon=True)
    thread.start()
    try:
        yield f"http://{FAKE_HOST}:{server.server_address[1]}"
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=SHUTDOWN_JOIN_SECONDS)
