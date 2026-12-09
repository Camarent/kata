"""The dev test client answers relay calls through a fake httpx transport: no network, no sleep."""

from __future__ import annotations

import importlib.util
import json
import threading
from pathlib import Path
from types import ModuleType
from typing import Any

import httpx
import pytest
from kata_core.relay.contract import NeutralRequest, NeutralResult

DEV_CLIENT_PATH = Path(__file__).parents[2] / "scripts" / "dev" / "dev_client.py"
BASE = "http://core.test"
MODEL_BASE = "http://model.test"
TOKEN = "dev-token"
LEASE = "2026-12-09T10:00:00+00:00"
JOB_ID = 7


def _load() -> ModuleType:
    spec = importlib.util.spec_from_file_location("dev_client", DEV_CLIENT_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


dev_client = _load()


def _request_json(target: str) -> str:
    request = NeutralRequest(
        v=2, target=target, task_class="tag", system="sys", user="hello there", max_tokens=50
    )
    return request.model_dump_json()


def _call(target: str, job_id: int = JOB_ID) -> dict[str, Any]:
    return {
        "id": job_id,
        "lease_expires_at": LEASE,
        "request": _request_json(target),
        "kind": "relay.cloud" if target == "cloud" else "relay.local",
        "target": target,
    }


class FakeCore:
    """Serves queued calls on GET /relay/next and records every POST. Answers 204 when empty."""

    def __init__(self, calls: list[dict[str, Any]]) -> None:
        self.calls = list(calls)
        self.polls: list[httpx.Request] = []
        self.posts: list[tuple[str, dict[str, str], Any]] = []
        self.on_post: Any = None

    def handle(self, request: httpx.Request) -> httpx.Response:
        if request.method == "GET" and request.url.path == "/relay/next":
            self.polls.append(request)
            if not self.calls:
                return httpx.Response(204)
            return httpx.Response(200, json=self.calls.pop(0))
        if request.method == "POST":
            self.posts.append(
                (request.url.path, dict(request.url.params), json.loads(request.content))
            )
            if self.on_post is not None:
                self.on_post()
            return httpx.Response(204)
        return httpx.Response(404)

    def http(self) -> httpx.Client:
        return httpx.Client(
            base_url=BASE,
            headers={"Authorization": f"Bearer {TOKEN}"},
            transport=httpx.MockTransport(self.handle),
        )


class RaisingModel:
    def answer(self, request: NeutralRequest) -> dict[str, Any]:
        raise dev_client.ModelError("model is down")


def test_local_call_is_answered_by_the_local_engine() -> None:
    core = FakeCore([_call("local")])
    with core.http() as http:
        handled = dev_client.DevClient(http, dev_client.FakeModel()).run_once()

    assert handled is True
    path, params, body = core.posts[0]
    assert path == f"/relay/{JOB_ID}/result"
    assert params == {"lease_expires_at": LEASE}
    assert NeutralResult.model_validate(body["result"]).engine == "local"


def test_cloud_call_is_answered_by_the_cloud_engine() -> None:
    core = FakeCore([_call("cloud")])
    with core.http() as http:
        dev_client.DevClient(http, dev_client.FakeModel()).run_once()

    path, _params, body = core.posts[0]
    assert path == f"/relay/{JOB_ID}/result"
    result = NeutralResult.model_validate(body["result"])
    assert result.engine == "cloud"
    assert result.text.startswith("dev fake cloud reply ")


def test_poll_asks_both_targets_with_format_2_and_the_bearer_token() -> None:
    core = FakeCore([])
    with core.http() as http:
        assert dev_client.DevClient(http, dev_client.FakeModel()).run_once() is False

    poll = core.polls[0]
    assert poll.url.params.get_list("target") == ["local", "cloud"]
    assert poll.url.params.get("format") == "2"
    assert poll.headers["authorization"] == f"Bearer {TOKEN}"
    assert core.posts == []


def test_fake_model_is_deterministic_and_neutral() -> None:
    request = NeutralRequest(
        v=2, target="local", task_class="tag", system="sys", user="same text", max_tokens=10
    )
    first = dev_client.FakeModel().answer(request)
    second = dev_client.FakeModel().answer(request)

    assert first == second
    assert NeutralResult.model_validate(first).engine == "local"


def test_model_failure_is_posted_as_fail_with_model_error() -> None:
    core = FakeCore([_call("cloud")])
    with core.http() as http:
        handled = dev_client.DevClient(http, RaisingModel()).run_once()

    assert handled is True
    assert core.posts == [
        (f"/relay/{JOB_ID}/fail", {"lease_expires_at": LEASE}, {"reason": "model_error"})
    ]


def test_openai_model_http_error_is_posted_as_fail() -> None:
    core = FakeCore([_call("local")])

    def model_500(request: httpx.Request) -> httpx.Response:
        return httpx.Response(500, json={"error": "boom"})

    model_http = httpx.Client(base_url=MODEL_BASE, transport=httpx.MockTransport(model_500))
    with core.http() as http:
        dev_client.DevClient(http, dev_client.OpenAIModel(model_http, "qwen")).run_once()

    assert core.posts[0][0] == f"/relay/{JOB_ID}/fail"
    assert core.posts[0][2] == {"reason": "model_error"}


def test_openai_model_reply_is_posted_with_the_call_engine_and_no_key() -> None:
    core = FakeCore([_call("cloud")])
    model_requests: list[httpx.Request] = []

    def model_ok(request: httpx.Request) -> httpx.Response:
        model_requests.append(request)
        body = {
            "model": "qwen",
            "choices": [{"message": {"content": "cloud text"}, "finish_reason": "stop"}],
            "usage": {"prompt_tokens": 3, "completion_tokens": 2},
        }
        return httpx.Response(200, json=body)

    model_http = httpx.Client(base_url=MODEL_BASE, transport=httpx.MockTransport(model_ok))
    with core.http() as http:
        dev_client.DevClient(http, dev_client.OpenAIModel(model_http, "qwen")).run_once()

    assert "authorization" not in model_requests[0].headers
    _path, _params, body = core.posts[0]
    result = NeutralResult.model_validate(body["result"])
    assert result.engine == "cloud"
    assert result.text == "cloud text"
    assert result.usage is not None and result.usage.input_tokens == 3


def test_run_stops_when_the_stop_flag_is_set_after_a_post() -> None:
    stop = threading.Event()
    core = FakeCore([_call("local", 1), _call("cloud", 2)])
    core.on_post = stop.set
    with core.http() as http:
        dev_client.DevClient(http, dev_client.FakeModel()).run(stop, idle_seconds=0.0)

    assert [path for path, _p, _b in core.posts] == ["/relay/1/result"]


@pytest.mark.parametrize(
    "value", [None, "0", "yes", "true", " 1"], ids=["unset", "zero", "yes", "true", "padded"]
)
def test_main_refuses_unless_the_gate_is_exactly_one(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], value: str | None
) -> None:
    requests_seen: list[httpx.Request] = []

    def record(_self: httpx.HTTPTransport, request: httpx.Request) -> httpx.Response:
        requests_seen.append(request)
        return httpx.Response(204)

    monkeypatch.setattr(httpx.HTTPTransport, "handle_request", record)
    env = {} if value is None else {"KATA_DEV_CLIENT": value}

    code = dev_client.main(["--core-url", BASE], env=env)

    assert code == 2
    assert requests_seen == []
    assert "KATA_DEV_CLIENT=1" in capsys.readouterr().err


def test_main_refuses_before_it_reads_the_token_or_builds_a_client(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def no_client(*_args: Any, **_kwargs: Any) -> None:
        raise AssertionError("no client may be built while the gate is closed")

    monkeypatch.setattr(dev_client.httpx, "Client", no_client)

    assert dev_client.main(["--core-url", BASE], env={"KATA_DEV_CLIENT": "0"}) == 2
