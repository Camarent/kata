"""Smoke core with fakes only: allow-list, usage reader, cases, dev completer and report line.

No network and no server key: a case runs through a fake completer that records its calls, and the
usage transport wraps an httpx.MockTransport.
"""

from __future__ import annotations

import importlib.util
import sys
from collections.abc import Iterator
from pathlib import Path
from types import ModuleType
from typing import Any

import httpx
import pytest
from kata_core.config import Config, load_config
from kata_core.relay.contract import NeutralRequest

REPO_ROOT = Path(__file__).parents[2]
SMOKE_PATH = REPO_ROOT / "scripts" / "smoke" / "smoke_core.py"
EXAMPLE_PATH = REPO_ROOT / "config" / "kata.example.toml"
MODULE_NAME = "smoke_core_under_test"
HAIKU = "claude-haiku-5-5"
REFUSED_MODELS = ("claude-sonnet-5-5", "claude-opus-5-5", "claude-fable-5-5")
KEY = "sk-ant-test-SECRET-0123456789"
EXPECTED_IDS = ["explain", "summary", "generate_course"]


@pytest.fixture
def smoke(monkeypatch: pytest.MonkeyPatch) -> Iterator[ModuleType]:
    """Load scripts/smoke/smoke_core.py as a module; sys.modules is restored by monkeypatch."""
    spec = importlib.util.spec_from_file_location(MODULE_NAME, SMOKE_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    monkeypatch.setitem(sys.modules, MODULE_NAME, module)
    spec.loader.exec_module(module)
    yield module


class FakeComplete:
    """A Completer that records each (system, user) call and answers with a fixed text or error."""

    def __init__(self, text: str = "a short answer", error: Exception | None = None) -> None:
        self.text = text
        self.error = error
        self.calls: list[tuple[str, str]] = []

    def __call__(self, system: str, user: str) -> str:
        self.calls.append((system, user))
        if self.error is not None:
            raise self.error
        return self.text


class FakeAnswerer:
    """A dev client model object: returns a fixed NeutralResult-shaped dict and records requests."""

    def __init__(self, answer: dict[str, Any] | Exception) -> None:
        self.reply = answer
        self.requests: list[NeutralRequest] = []

    def answer(self, request: NeutralRequest) -> dict[str, Any]:
        self.requests.append(request)
        if isinstance(self.reply, Exception):
            raise self.reply
        return self.reply


def _config(allowed: str = HAIKU) -> Config:
    """The example config with the [smoke] allow-list overridden."""
    base = load_config(EXAMPLE_PATH, env={})
    sections: dict[str, Any] = dict(base.sections)
    sections["smoke"] = {**base.sections["smoke"], "allowed_models": allowed}
    return Config(sections=sections)


def _case(smoke: ModuleType, case_id: str) -> Any:
    return next(case for case in smoke.load_cases() if case.id == case_id)


def _openai_handler(prompt_tokens: int, completion_tokens: int) -> Any:
    def handler(request: httpx.Request) -> httpx.Response:
        body = {
            "choices": [{"message": {"content": "x"}}],
            "usage": {"prompt_tokens": prompt_tokens, "completion_tokens": completion_tokens},
        }
        return httpx.Response(200, json=body)

    return handler


def test_allow_list_reads_config(smoke: ModuleType) -> None:
    config = _config(allowed=f"{HAIKU}, claude-other-1")
    assert smoke.allowed_models(config) == frozenset({HAIKU, "claude-other-1"})


def test_allow_list_accepts_literal_id_unchanged(smoke: ModuleType) -> None:
    # A literal id equal to a generic name ("cloud") is kept verbatim, never mapped to a provider.
    config = _config(allowed=f"cloud, {HAIKU}")
    assert smoke.allowed_models(config) == frozenset({"cloud", HAIKU})


def test_refused_model_is_refused_by_the_check_itself(smoke: ModuleType) -> None:
    for model in REFUSED_MODELS:
        with pytest.raises(smoke.SmokeRefused):
            smoke.check_model(model, {HAIKU})


def test_check_model_passes_an_allowed_model(smoke: ModuleType) -> None:
    assert smoke.check_model(HAIKU, {HAIKU}) is None
    assert smoke.check_model(HAIKU, {HAIKU, "claude-other-1"}) is None


def test_usage_transport_records_tokens_and_keeps_body(smoke: ModuleType) -> None:
    usage = smoke.UsageTransport(
        httpx.MockTransport(_openai_handler(12, 34)), smoke.openai_reply_usage
    )
    with httpx.Client(transport=usage) as client:
        response = client.post("https://example.invalid/v1/chat/completions", json={"x": 1})
    assert response.json()["choices"][0]["message"]["content"] == "x"
    assert usage.usage == [smoke.ReplyUsage(input_tokens=12, output_tokens=34)]


def test_usage_transport_skips_reply_without_usage(smoke: ModuleType) -> None:
    def no_usage(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"choices": []})

    usage = smoke.UsageTransport(httpx.MockTransport(no_usage), smoke.openai_reply_usage)
    with httpx.Client(transport=usage) as client:
        response = client.post("https://example.invalid/v1/chat/completions", json={})
    assert response.status_code == 200
    assert usage.usage == []


def test_usage_transport_skips_non_json_body(smoke: ModuleType) -> None:
    def not_json(request: httpx.Request) -> httpx.Response:
        return httpx.Response(502, text="<html>bad gateway</html>")

    usage = smoke.UsageTransport(httpx.MockTransport(not_json), smoke.openai_reply_usage)
    with httpx.Client(transport=usage) as client:
        response = client.post("https://example.invalid/v1/chat/completions", json={})
    assert response.status_code == 502
    assert usage.usage == []


def test_run_case_plain_text_pass_sends_system_and_user(smoke: ModuleType) -> None:
    complete = FakeComplete(text="Two short sentences.")
    case = _case(smoke, "explain")
    result = smoke.run_case(case, complete)
    assert result.passed is True
    assert result.case_id == "explain"
    assert result.excerpt == "Two short sentences."
    assert complete.calls == [(case.system, case.input_path.read_text(encoding="utf-8"))]


def test_run_case_empty_reply_fails(smoke: ModuleType) -> None:
    result = smoke.run_case(_case(smoke, "summary"), FakeComplete(text="   "))
    assert result.passed is False


SCAN_EXTRACT_REPLY = '{"blocks": [{"id": 1, "concepts": [{"word": "w", "name": "n", "definition": "d", "candidates": []}]}]}'


def _scan_extract_case(smoke: ModuleType) -> Any:
    return smoke.Case(
        id="scan_extract",
        task_class="scan_extract",
        system="s",
        input_path=Path("unused"),
        is_json=True,
    )


def test_shape_ok_accepts_a_valid_scan_extract_reply(smoke: ModuleType) -> None:
    case = _scan_extract_case(smoke)
    assert smoke.shape_ok(case, SCAN_EXTRACT_REPLY) is True
    assert smoke.shape_ok(case, "```json\n" + SCAN_EXTRACT_REPLY + "\n```") is True


def test_shape_ok_rejects_a_bad_scan_extract_reply(smoke: ModuleType) -> None:
    case = _scan_extract_case(smoke)
    assert smoke.shape_ok(case, '{"blocks": "no"}') is False
    assert smoke.shape_ok(case, "not json") is False


SCAN_CLASSIFY_REPLY = "CLASS: Networks | TCP\nCANDIDATE: Networks | UDP"


def _scan_classify_case(smoke: ModuleType) -> Any:
    return smoke.Case(
        id="scan_classify",
        task_class="scan_classify",
        system="s",
        input_path=Path("unused"),
        is_json=True,
    )


def test_shape_ok_accepts_a_valid_scan_classify_line_reply(smoke: ModuleType) -> None:
    case = _scan_classify_case(smoke)
    assert smoke.shape_ok(case, SCAN_CLASSIFY_REPLY) is True


def test_shape_ok_rejects_a_scan_classify_reply_without_a_class_line(smoke: ModuleType) -> None:
    case = _scan_classify_case(smoke)
    assert smoke.shape_ok(case, '{"area": "Networks", "topic": "TCP"}') is False
    assert smoke.shape_ok(case, "CANDIDATE: Networks | UDP") is False


def test_excerpt_masks_the_secret_before_the_cut(smoke: ModuleType) -> None:
    echo = f"my key is {KEY} and more text"
    masked = smoke.excerpt(echo, KEY)
    assert KEY not in masked
    assert smoke.SECRET_MASK in masked


def test_completion_error_is_a_fail_not_a_stop(smoke: ModuleType) -> None:
    result = smoke.run_case(
        _case(smoke, "explain"), FakeComplete(error=smoke.CompletionError("boom"))
    )
    assert result.passed is False
    assert result.excerpt == "boom"


def test_run_cases_runs_all_three_in_order(smoke: ModuleType) -> None:
    complete = FakeComplete()
    results = smoke.run_cases(smoke.load_cases(), complete)
    assert [result.case_id for result in results] == EXPECTED_IDS
    assert len(complete.calls) == 3


def test_run_cases_goes_on_after_a_completion_error(smoke: ModuleType) -> None:
    complete = FakeComplete(error=smoke.CompletionError("down"))
    results = smoke.run_cases(smoke.load_cases(), complete)
    assert [result.passed for result in results] == [False] * 3
    assert len(complete.calls) == 3


def test_dev_completer_sends_one_request_and_returns_the_text(smoke: ModuleType) -> None:
    answer = {"v": 2, "engine": "cloud", "text": "hi there", "usage": None}
    answerer = FakeAnswerer(answer)
    complete = smoke.dev_completer(answerer, "cloud", 64)
    assert complete("sys", "usr") == "hi there"
    request = answerer.requests[0]
    assert (request.target, request.system, request.user, request.max_tokens) == (
        "cloud",
        "sys",
        "usr",
        64,
    )


def test_dev_completer_refuses_a_reply_for_another_engine(smoke: ModuleType) -> None:
    answer = {"v": 2, "engine": "local", "text": "hi", "usage": None}
    complete = smoke.dev_completer(FakeAnswerer(answer), "cloud", 64)
    with pytest.raises(smoke.CompletionError, match="answered for local"):
        complete("sys", "usr")


def test_dev_completer_turns_a_model_failure_into_a_completion_error(smoke: ModuleType) -> None:
    complete = smoke.dev_completer(FakeAnswerer(RuntimeError("model down")), "cloud", 64)
    with pytest.raises(smoke.CompletionError, match="model down"):
        complete("sys", "usr")


@pytest.mark.parametrize(
    ("body", "expected"),
    [
        ({"usage": {"prompt_tokens": 12, "completion_tokens": 34}}, (12, 34)),
        ({"choices": []}, None),
        ({"usage": {"prompt_tokens": 12}}, None),
        ({"usage": {"prompt_tokens": "12", "completion_tokens": 34}}, None),
        ({"usage": {"prompt_tokens": True, "completion_tokens": 34}}, None),
        ({"usage": {"prompt_tokens": -1, "completion_tokens": 34}}, None),
        ({"usage": "12 tokens"}, None),
        ([1, 2], None),
    ],
)
def test_openai_reply_usage_reads_prompt_and_completion(
    smoke: ModuleType, body: object, expected: tuple[int, int] | None
) -> None:
    found = smoke.openai_reply_usage(httpx.Response(200, json=body))
    if expected is None:
        assert found is None
    else:
        assert found == smoke.ReplyUsage(input_tokens=expected[0], output_tokens=expected[1])


def test_openai_reply_usage_is_none_for_a_non_json_body(smoke: ModuleType) -> None:
    assert smoke.openai_reply_usage(httpx.Response(502, text="<html>bad gateway</html>")) is None


def _timed(
    smoke: ModuleType,
    *,
    passed: bool = True,
    completion: int = 20,
    seconds: float = 2.0,
    excerpt: str = "ok",
) -> Any:
    return smoke.TimedResult(
        case_id="explain",
        task_class="explain",
        prompt_tokens=10,
        completion_tokens=completion,
        seconds=seconds,
        passed=passed,
        reason="",
        excerpt=excerpt,
    )


def test_timed_result_tokens_per_second_is_zero_without_time(smoke: ModuleType) -> None:
    assert _timed(smoke, completion=20, seconds=2.0).tokens_per_second == 10.0
    assert _timed(smoke, seconds=0.0).tokens_per_second == 0.0


def test_format_timed_line_pins_the_report_format(smoke: ModuleType) -> None:
    result = smoke.TimedResult(
        case_id="explain",
        task_class="explain",
        prompt_tokens=12,
        completion_tokens=34,
        seconds=2.0,
        passed=False,
        reason='bad "shape"',
        excerpt='say "hi"\nnext',
    )
    assert smoke.format_timed_line(result) == (
        "explain FAIL class=explain prompt_tokens=12 completion_tokens=34 seconds=2.00 "
        'tokens_per_s=17.0 reason="bad \\"shape\\"" excerpt="say \\"hi\\"\\nnext"'
    )


def test_format_timed_line_caps_the_excerpt(smoke: ModuleType) -> None:
    line = smoke.format_timed_line(_timed(smoke, excerpt="w" * 500))
    assert line.endswith('excerpt="' + "w" * smoke.EXCERPT_CHARS + '"')


def test_summarize_model_counts_passes_and_means(smoke: ModuleType) -> None:
    results = [
        _timed(smoke, passed=True, completion=20, seconds=2.0),
        _timed(smoke, passed=False, completion=10, seconds=4.0),
    ]
    assert smoke.summarize_model(HAIKU, results) == smoke.ModelSummary(
        model=HAIKU, cases=2, passes=1, mean_seconds=3.0, mean_tokens_per_second=6.25
    )


def test_summarize_model_with_no_cases_is_safe(smoke: ModuleType) -> None:
    assert smoke.summarize_model(HAIKU, []) == smoke.ModelSummary(
        model=HAIKU, cases=0, passes=0, mean_seconds=0.0, mean_tokens_per_second=0.0
    )
