"""scripts/dev/stub_ollama.py: routes, status codes, reply modes, loopback binding, clean stop, stdlib only."""

from __future__ import annotations

import ast
import http.client
import importlib.util
import json
import queue
import re
import sys
import threading
from collections.abc import Callable, Iterator
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest

REPO_ROOT = Path(__file__).parents[2]
SCRIPT = REPO_ROOT / "scripts" / "dev" / "stub_ollama.py"
TIMEOUT_SECONDS = 10
LOOPBACK = "127.0.0.1"
MODE_HEADER = "X-Stub-Mode"
FIXTURE_DIR = REPO_ROOT / "tests" / "fixtures" / "ollama"
FIXTURE_NAMES = (
    "chat_reasoning_fenced_json_kata_l.json",
    "chat_truncated_finish_length_kata_l.json",
    "classify_reasoning_fenced_json_kata_m.json",
    "model_not_found.json",
)


def _load_script() -> ModuleType:
    spec = importlib.util.spec_from_file_location("stub_ollama", SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


stub_ollama = _load_script()
StubOllama = stub_ollama.StubOllama


@pytest.fixture
def make_stub() -> Iterator[Callable[..., Any]]:
    started: list[Any] = []

    def make(**kwargs: Any) -> Any:
        stub = StubOllama(**kwargs)
        stub.start()
        started.append(stub)
        return stub

    yield make
    for stub in started:
        stub.stop()


def _request(
    stub: Any,
    method: str,
    path: str,
    body: bytes | None = None,
    headers: dict[str, str] | None = None,
) -> tuple[int, bytes]:
    connection = http.client.HTTPConnection(LOOPBACK, stub.port, timeout=TIMEOUT_SECONDS)
    try:
        connection.request(method, path, body=body, headers=headers or {})
        response = connection.getresponse()
        return response.status, response.read()
    finally:
        connection.close()


def _chat(content: str = "hello", model: str = "stub-model", **extra: Any) -> bytes:
    payload: dict[str, Any] = {
        "model": model,
        "messages": [{"role": "user", "content": content}],
        **extra,
    }
    return json.dumps(payload).encode("utf-8")


def _message(body: bytes) -> dict[str, Any]:
    choice = json.loads(body)["choices"][0]
    message: dict[str, Any] = choice["message"]
    return message


def _fixture(name: str) -> dict[str, Any]:
    loaded: dict[str, Any] = json.loads((FIXTURE_DIR / name).read_text(encoding="utf-8"))
    return loaded


def _unfence(text: str) -> str:
    lines = text.splitlines()
    return "\n".join(lines[1:-1])


def test_tags_lists_default_model(make_stub: Callable[..., Any]) -> None:
    stub = make_stub()

    status, body = _request(stub, "GET", "/api/tags")

    assert status == 200
    assert [model["name"] for model in json.loads(body)["models"]] == ["stub-model"]


def test_tags_lists_the_models_given_as_argument(make_stub: Callable[..., Any]) -> None:
    stub = make_stub(models=["alpha", "beta"])

    status, body = _request(stub, "GET", "/api/tags")

    assert status == 200
    assert [model["name"] for model in json.loads(body)["models"]] == ["alpha", "beta"]


def test_chat_rejects_non_json_body_with_400(make_stub: Callable[..., Any]) -> None:
    stub = make_stub()

    status, body = _request(stub, "POST", "/v1/chat/completions", body=b"{not json")

    assert status == 400
    assert json.loads(body)["error"] == "request body is not JSON"


def test_chat_rejects_json_without_model_with_400(make_stub: Callable[..., Any]) -> None:
    stub = make_stub()
    body_without_model = json.dumps({"messages": [{"role": "user", "content": "hi"}]}).encode(
        "utf-8"
    )

    status, body = _request(stub, "POST", "/v1/chat/completions", body=body_without_model)

    assert status == 400
    assert json.loads(body)["error"] == "model is required"


def test_chat_unknown_model_gives_404_in_the_recorded_model_not_found_shape(
    make_stub: Callable[..., Any],
) -> None:
    stub = make_stub()
    recorded = _fixture("model_not_found.json")

    status, body = _request(stub, "POST", "/v1/chat/completions", body=_chat(model="no-such-model"))

    assert status == recorded["status"]
    assert json.loads(body) == recorded["body"]


def test_v1_models_lists_the_models_given_as_argument(make_stub: Callable[..., Any]) -> None:
    stub = make_stub(models=["alpha", "beta"])

    status, body = _request(stub, "GET", "/v1/models")

    assert status == 200
    listing = json.loads(body)
    assert listing["object"] == "list"
    assert [model["id"] for model in listing["data"]] == ["alpha", "beta"]


def test_fixtures_hold_no_http_url_and_no_ip_port() -> None:
    for name in FIXTURE_NAMES:
        text = (FIXTURE_DIR / name).read_text(encoding="utf-8")
        assert not re.search(r"https?://", text), name
        assert not re.search(r"\d{1,3}(?:\.\d{1,3}){3}:\d+", text), name


def test_ok_reply_has_the_recorded_sample_shape(make_stub: Callable[..., Any]) -> None:
    stub = make_stub(mode="ok")
    recorded = _fixture("classify_reasoning_fenced_json_kata_m.json")["body"]

    _, body = _request(stub, "POST", "/v1/chat/completions", body=_chat(content="CLASSIFY this"))

    reply = json.loads(body)
    assert set(reply) == set(recorded)
    assert set(reply["choices"][0]) == set(recorded["choices"][0])
    assert set(reply["choices"][0]["message"]) == set(recorded["choices"][0]["message"])
    assert set(reply["usage"]) == set(recorded["usage"])
    assert set(reply["usage"]["prompt_tokens_details"]) == set(
        recorded["usage"]["prompt_tokens_details"]
    )


def test_length_mode_cuts_the_reply_and_says_finish_reason_length(
    make_stub: Callable[..., Any],
) -> None:
    stub = make_stub(mode="length")
    recorded = _fixture("chat_truncated_finish_length_kata_l.json")["body"]

    status, body = _request(stub, "POST", "/v1/chat/completions", body=_chat())

    reply = json.loads(body)
    assert status == 200
    assert reply["choices"][0]["finish_reason"] == "length"
    assert set(reply["choices"][0]["message"]) == set(recorded["choices"][0]["message"])
    assert set(reply) == set(recorded)


def test_usage_counts_prompt_completion_and_total_tokens(make_stub: Callable[..., Any]) -> None:
    stub = make_stub(mode="ok")

    _, body = _request(stub, "POST", "/v1/chat/completions", body=_chat(content="one two three"))

    usage = json.loads(body)["usage"]
    assert usage["prompt_tokens"] == 3
    assert usage["completion_tokens"] > 0
    assert usage["total_tokens"] == usage["prompt_tokens"] + usage["completion_tokens"]


def test_chat_valid_request_returns_content_in_first_choice(make_stub: Callable[..., Any]) -> None:
    stub = make_stub()

    status, body = _request(stub, "POST", "/v1/chat/completions", body=_chat())

    assert status == 200
    assert _message(body)["content"] == "stub reply"


def test_ok_mode_classifies_a_recognised_classification_prompt(
    make_stub: Callable[..., Any],
) -> None:
    stub = make_stub(mode="ok")

    _, body = _request(
        stub, "POST", "/v1/chat/completions", body=_chat(content="CLASSIFY this page")
    )

    assert json.loads(_unfence(_message(body)["content"])) == {"label": "stub-class"}


def test_ok_mode_returns_a_tag_line_for_a_recognised_tag_prompt(
    make_stub: Callable[..., Any],
) -> None:
    stub = make_stub(mode="ok")

    _, body = _request(
        stub, "POST", "/v1/chat/completions", body=_chat(content="TAGS for this note")
    )

    assert _message(body)["content"] == "TAG: stub-category | stub-topic"


def _worker_module(relative_path: str) -> ModuleType:
    path = REPO_ROOT / "worker" / "kata_worker" / relative_path
    spec = importlib.util.spec_from_file_location(f"kata_worker_{path.stem}", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    # The module imports kata_worker.*; worker/ is on sys.path only in tests/worker, so add it here
    # alone and restore sys.path and sys.modules after.
    saved_path = list(sys.path)
    saved_modules = set(sys.modules)
    sys.path.insert(0, str(REPO_ROOT / "worker"))
    try:
        spec.loader.exec_module(module)
    finally:
        sys.path[:] = saved_path
        for name in set(sys.modules) - saved_modules:
            if name == "kata_worker" or name.startswith("kata_worker."):
                del sys.modules[name]
    return module


def test_ok_mode_answers_the_worker_tag_prompt_with_a_parseable_tag_line(
    make_stub: Callable[..., Any],
) -> None:
    # The worker's real SYSTEM_PROMPT (kata_worker.model), loaded so a prompt change fails here.
    system_prompt = str(_worker_module("model.py").SYSTEM_PROMPT)
    stub = make_stub(mode="ok")
    body = json.dumps(
        {
            "model": "stub-model",
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": "A ratio compares two quantities."},
            ],
        }
    ).encode("utf-8")

    _, reply = _request(stub, "POST", "/v1/chat/completions", body=body)

    category, topic = _worker_module("model.py").tag_fields(_message(reply)["content"])
    assert (category, topic) == ("stub-category", "stub-topic")


def test_ok_mode_answers_the_worker_scan_prompt_with_a_parseable_class_line(
    make_stub: Callable[..., Any],
) -> None:
    parse_classification = _worker_module("handlers/scan_classify.py").parse_classification
    stub = make_stub(mode="ok")

    _, body = _request(
        stub,
        "POST",
        "/v1/chat/completions",
        body=_chat(content="You classify one scanned page of course material for a trainer."),
    )

    assert parse_classification(_message(body)["content"]) == {
        "area": "stub-area",
        "topic": "stub-topic",
        "candidates": [],
    }


def test_ok_mode_answers_the_exam_page_prompt_with_a_parseable_question_line(
    make_stub: Callable[..., Any],
) -> None:
    parse_page_reply = _worker_module("handlers/exam_mode_extract.py").parse_page_reply
    stub = make_stub(mode="ok")

    _, body = _request(
        stub,
        "POST",
        "/v1/chat/completions",
        body=_chat(content="You read one exam page for a student."),
    )

    assert parse_page_reply(_message(body)["content"]) == [
        {"question": "stub question", "choices": ["stub a", "stub b"], "picked": 0}
    ]


def test_ok_mode_answers_the_exam_analyse_prompt_with_a_parseable_outcome_line(
    make_stub: Callable[..., Any],
) -> None:
    parse_reply = _worker_module("handlers/exam_mode_analyse.py").parse_reply
    stub = make_stub(mode="ok")

    _, body = _request(
        stub,
        "POST",
        "/v1/chat/completions",
        body=_chat(content="You analyse one answered exam question for a student."),
    )

    assert parse_reply(_message(body)["content"]) == {
        "topic": "stub-topic",
        "concepts": ["stub-concept"],
        "outcome": "unsure",
    }


def test_ok_mode_answers_the_exam_import_prompt_with_a_parseable_line_reply(
    make_stub: Callable[..., Any],
) -> None:
    parse_import_reply = _worker_module("handlers/exam_mode_import.py").parse_import_reply
    stub = make_stub(mode="ok")

    _, body = _request(
        stub,
        "POST",
        "/v1/chat/completions",
        body=_chat(content="You read one exam file for a student."),
    )

    assert parse_import_reply(_message(body)["content"]) == {
        "title": "stub exam",
        "questions": [
            {
                "question": "stub question",
                "choices": ["stub a", "stub b"],
                "answer": "stub a",
                "picked": "stub a",
                "correct": True,
            }
        ],
    }


def test_exam_import_prompt_with_unmarked_text_answers_answer_null(
    make_stub: Callable[..., Any],
) -> None:
    parse_import_reply = _worker_module("handlers/exam_mode_import.py").parse_import_reply
    stub = make_stub(mode="ok")

    _, body = _request(
        stub,
        "POST",
        "/v1/chat/completions",
        body=_chat(content="You read one exam file for a student. UNMARKED-EXAM stub question"),
    )

    assert parse_import_reply(_message(body)["content"]) == {
        "title": "stub exam",
        "questions": [
            {
                "question": "stub question",
                "choices": ["stub a", "stub b"],
                "answer": "",
                "picked": "",
                "correct": False,
            }
        ],
    }


def test_handled_requests_are_logged_in_order(make_stub: Callable[..., Any]) -> None:
    stub = make_stub(mode="ok")

    _request(stub, "GET", "/api/tags")
    _request(stub, "POST", "/v1/chat/completions", body=_chat(content="TAGS a", model="stub-model"))

    assert stub.requests == [
        {"method": "GET", "path": "/api/tags"},
        {
            "method": "POST",
            "path": "/v1/chat/completions",
            "model": "stub-model",
            "prompt": "TAGS a",
        },
    ]


def test_ok_mode_gives_fixed_text_for_an_unrecognised_prompt(make_stub: Callable[..., Any]) -> None:
    stub = make_stub(mode="ok")

    _, body = _request(stub, "POST", "/v1/chat/completions", body=_chat(content="write a poem"))

    assert _message(body)["content"] == "stub reply"


def test_garbage_mode_returns_200_with_a_body_that_is_not_json(
    make_stub: Callable[..., Any],
) -> None:
    stub = make_stub(mode="garbage")

    status, body = _request(stub, "POST", "/v1/chat/completions", body=_chat())

    assert status == 200
    with pytest.raises(json.JSONDecodeError):
        json.loads(body)


def test_reasoning_mode_small_max_tokens_gives_empty_content_and_length(
    make_stub: Callable[..., Any],
) -> None:
    stub = make_stub(mode="reasoning")

    _, body = _request(stub, "POST", "/v1/chat/completions", body=_chat(max_tokens=8))

    choice = json.loads(body)["choices"][0]
    assert choice["message"]["content"] == ""
    assert choice["message"]["reasoning"] == "stub reasoning"
    assert choice["finish_reason"] == "length"


def test_reasoning_mode_large_max_tokens_gives_normal_reply(make_stub: Callable[..., Any]) -> None:
    stub = make_stub(mode="reasoning")

    _, body = _request(stub, "POST", "/v1/chat/completions", body=_chat(max_tokens=4096))

    choice = json.loads(body)["choices"][0]
    assert choice["message"]["content"] == "stub reply"
    assert choice["finish_reason"] == "stop"


def test_error500_mode_returns_500_with_json_error(make_stub: Callable[..., Any]) -> None:
    stub = make_stub(mode="error500")

    status, body = _request(stub, "POST", "/v1/chat/completions", body=_chat())

    assert status == 500
    assert json.loads(body)["error"] == "stub internal error"


def test_slow_mode_holds_the_reply_until_the_test_sets_the_gate(
    make_stub: Callable[..., Any],
) -> None:
    stub = make_stub(mode="slow")
    outcome: queue.Queue[tuple[int, bytes]] = queue.Queue()
    caller = threading.Thread(
        target=lambda: outcome.put(_request(stub, "POST", "/v1/chat/completions", body=_chat()))
    )
    caller.start()

    assert stub.slow_entered.wait(TIMEOUT_SECONDS)
    assert stub.slow_held.is_set()
    assert outcome.empty()
    stub.slow_gate.set()
    status, body = outcome.get(timeout=TIMEOUT_SECONDS)
    caller.join(TIMEOUT_SECONDS)

    assert not stub.slow_held.is_set()
    assert status == 200
    assert _message(body)["content"] == "stub reply"


def test_slow_held_is_set_while_the_reply_waits_and_cleared_once_read(
    make_stub: Callable[..., Any],
) -> None:
    stub = make_stub(mode="slow")
    outcome: queue.Queue[tuple[int, bytes]] = queue.Queue()
    caller = threading.Thread(
        target=lambda: outcome.put(_request(stub, "POST", "/v1/chat/completions", body=_chat()))
    )
    caller.start()

    assert stub.slow_entered.wait(TIMEOUT_SECONDS)
    assert stub.slow_held.is_set()
    # The gate is still unset: the reply is still outstanding and slow_held must stay set.
    assert not stub.slow_gate.is_set()
    assert outcome.empty()
    assert stub.slow_held.is_set()

    stub.slow_gate.set()
    status, _ = outcome.get(timeout=TIMEOUT_SECONDS)
    caller.join(TIMEOUT_SECONDS)

    assert status == 200
    assert not stub.slow_held.is_set()


def test_header_overrides_the_startup_mode(make_stub: Callable[..., Any]) -> None:
    stub = make_stub(mode="ok")

    status, _ = _request(
        stub, "POST", "/v1/chat/completions", body=_chat(), headers={MODE_HEADER: "error500"}
    )

    assert status == 500


def test_unknown_header_mode_gives_400(make_stub: Callable[..., Any]) -> None:
    stub = make_stub(mode="ok")

    status, body = _request(
        stub, "POST", "/v1/chat/completions", body=_chat(), headers={MODE_HEADER: "nope"}
    )

    assert status == 400
    assert json.loads(body)["error"] == f"unknown {MODE_HEADER}: nope"


def test_unknown_startup_mode_is_rejected() -> None:
    with pytest.raises(ValueError, match="unknown stub mode 'nope'"):
        StubOllama(mode="nope")


def test_binds_loopback_on_an_ephemeral_port(make_stub: Callable[..., Any]) -> None:
    stub = make_stub()

    assert stub.host == LOOPBACK
    assert stub.port != 0
    assert _request(stub, "GET", "/api/tags")[0] == 200


def test_chat_rejects_negative_content_length_with_400(make_stub: Callable[..., Any]) -> None:
    stub = make_stub()

    status, body = _request(stub, "POST", "/v1/chat/completions", headers={"Content-Length": "-1"})

    assert status == 400
    assert json.loads(body)["error"] == "Content-Length is negative"


def test_same_request_gives_equal_bytes(make_stub: Callable[..., Any]) -> None:
    stub = make_stub(mode="ok")

    first = _request(stub, "POST", "/v1/chat/completions", body=_chat(content="TAGS a"))
    second = _request(stub, "POST", "/v1/chat/completions", body=_chat(content="TAGS a"))

    assert first == second


def test_stop_leaves_no_thread_and_no_listening_socket() -> None:
    threads_before = set(threading.enumerate())
    stub = StubOllama()
    stub.start()
    port = stub.port

    stub.stop()

    assert set(threading.enumerate()) - threads_before == set()
    with pytest.raises(OSError):
        http.client.HTTPConnection(LOOPBACK, port, timeout=TIMEOUT_SECONDS).request(
            "GET", "/api/tags"
        )


def test_stop_releases_a_held_slow_reply() -> None:
    stub = StubOllama(mode="slow")
    stub.start()
    outcome: queue.Queue[int] = queue.Queue()
    caller = threading.Thread(
        target=lambda: outcome.put(_request(stub, "POST", "/v1/chat/completions", body=_chat())[0])
    )
    caller.start()
    assert stub.slow_entered.wait(TIMEOUT_SECONDS)

    stub.stop()
    caller.join(TIMEOUT_SECONDS)

    assert not caller.is_alive()
    assert outcome.get_nowait() == 200


def test_restart_clears_the_slow_gate_so_slow_replies_are_held_again() -> None:
    stub = StubOllama(mode="slow")
    stub.start()
    stub.stop()

    stub.start()

    assert not stub.slow_gate.is_set()
    assert not stub.slow_entered.is_set()
    stub.stop()


def test_module_imports_only_the_standard_library() -> None:
    tree = ast.parse(SCRIPT.read_text(encoding="utf-8"))
    imported: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            imported.update(alias.name.split(".")[0] for alias in node.names)
        elif isinstance(node, ast.ImportFrom):
            assert node.level == 0, "relative import in a standalone script"
            assert node.module is not None
            imported.add(node.module.split(".")[0])

    outside = sorted(name for name in imported if name not in sys.stdlib_module_names)
    assert outside == []
