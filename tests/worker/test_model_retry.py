"""ask_json: parse the model reply, repair missing closers, retry with a hint and a smaller payload."""

from __future__ import annotations

import json
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from kata_worker.config import worker_config
from kata_worker.model_retry import (
    LINE_RETRY_HINT,
    RETRY_HINT,
    WRONG_SHAPE_MESSAGE,
    ask_json,
    ask_lines,
)
from kata_worker.providers.base import ProviderAttempt, ProviderError, ReplyParseError
from kata_worker.providers.client import LOCAL_TARGET
from kata_worker.providers.router import Routed

EXAMPLE_CONFIG = Path(__file__).resolve().parents[2] / "config" / "kata.example.toml"
ATTEMPTS_ENV = "KATA_WORKER_MODEL_ATTEMPTS"
VALID_REPLY = json.dumps({"topic": "pasta"})


class ScriptedRouter:
    """Fake router: answers each route call with the next scripted reply, and records the calls."""

    def __init__(self, replies: list[str]) -> None:
        self._replies = list(replies)
        self.calls: list[tuple[str, str, str]] = []

    def route(self, task_class: str, system: str, user: str, *, skip_local: bool = False) -> Routed:
        self.calls.append((task_class, system, user))
        if not self._replies:
            raise AssertionError("router called more often than the script allows")
        return Routed(reply=self._replies.pop(0), engine="local")


class FailingRouter:
    """Fake router whose provider is down: every call raises ProviderError."""

    def __init__(self) -> None:
        self.calls = 0

    def route(self, task_class: str, system: str, user: str, *, skip_local: bool = False) -> Routed:
        self.calls += 1
        raise ProviderError("provider down")


class LocalBadThenDownRouter:
    """Fake router: the first reply comes from the local model and is unreadable; then the provider is down."""

    def __init__(self, own_attempts: tuple[ProviderAttempt, ...]) -> None:
        self._own_attempts = own_attempts
        self.calls = 0

    def route(self, task_class: str, system: str, user: str, *, skip_local: bool = False) -> Routed:
        self.calls += 1
        if self.calls == 1:
            return Routed(reply="broken", engine=LOCAL_TARGET)
        raise ProviderError("provider down", attempts=self._own_attempts)


def parse_topic(data: Any) -> str:
    if not isinstance(data, dict) or "topic" not in data:
        raise ValueError("reply has no topic")
    return str(data["topic"])


def first_half_of_blocks(payload: str) -> str:
    blocks = payload.split("\n")
    return "\n".join(blocks[: max(1, len(blocks) // 2)])


@pytest.fixture
def config_example(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    monkeypatch.setenv("KATA_CONFIG", str(EXAMPLE_CONFIG))
    monkeypatch.delenv(ATTEMPTS_ENV, raising=False)
    worker_config.cache_clear()
    yield
    worker_config.cache_clear()


def test_valid_reply_on_first_attempt_makes_one_call(config_example: None) -> None:
    router = ScriptedRouter([VALID_REPLY])

    result = ask_json(router, "tag", "SYSTEM", "payload", parse_topic)

    assert result.value == "pasta"
    assert (result.engine, result.repaired, result.attempts) == ("local", False, 1)
    assert len(router.calls) == 1


def test_missing_closers_are_repaired_and_reported(config_example: None) -> None:
    router = ScriptedRouter(['{"topic": "pasta", "items": [1, 2]'])

    result = ask_json(router, "tag", "SYSTEM", "payload", parse_topic)

    assert result.value == "pasta"
    assert (result.repaired, result.attempts) == (True, 1)


def test_repaired_is_reported_when_a_failed_attempt_needed_closers(config_example: None) -> None:
    # The first reply is repaired, then its shape fails; the second reply is valid and clean.
    router = ScriptedRouter(['{"items": [1, 2]', VALID_REPLY])

    result = ask_json(router, "tag", "SYSTEM", "payload", parse_topic)

    assert (result.value, result.repaired, result.attempts) == ("pasta", True, 2)


def test_second_attempt_sends_a_different_system_prompt(config_example: None) -> None:
    router = ScriptedRouter(["not json at all", VALID_REPLY])

    result = ask_json(router, "tag", "SYSTEM", "payload", parse_topic)

    first_system, second_system = router.calls[0][1], router.calls[1][1]
    assert first_system == "SYSTEM"
    assert second_system == f"SYSTEM\n\n{RETRY_HINT}"
    assert result.attempts == 2


def test_second_attempt_sends_a_shrunk_payload_when_shrink_is_given(config_example: None) -> None:
    router = ScriptedRouter(["broken", VALID_REPLY])

    ask_json(
        router,
        "scan.extract",
        "SYSTEM",
        "block-a\nblock-b",
        parse_topic,
        shrink=first_half_of_blocks,
    )

    assert [call[2] for call in router.calls] == ["block-a\nblock-b", "block-a"]


def test_empty_reply_is_retried(config_example: None) -> None:
    router = ScriptedRouter(["", VALID_REPLY])

    result = ask_json(router, "tag", "SYSTEM", "payload", parse_topic)

    assert (result.value, result.attempts) == ("pasta", 2)


def test_blank_reply_is_retried(config_example: None) -> None:
    router = ScriptedRouter(["   \n  ", VALID_REPLY])

    result = ask_json(router, "tag", "SYSTEM", "payload", parse_topic)

    assert result.attempts == 2


def test_wrong_shape_is_retried(config_example: None) -> None:
    router = ScriptedRouter(['{"other": 1}', VALID_REPLY])

    result = ask_json(router, "tag", "SYSTEM", "payload", parse_topic)

    assert result.attempts == 2


def test_attempts_stop_at_the_configured_default_of_two(config_example: None) -> None:
    router = ScriptedRouter(["broken", "still broken", "third reply never sent"])

    with pytest.raises(ReplyParseError) as raised:
        ask_json(router, "tag", "SYSTEM", "payload", parse_topic)

    assert len(router.calls) == 2
    assert raised.value.code == "parse_error"
    assert "broken" not in str(raised.value)
    assert "still broken" not in str(raised.value)


def test_attempts_follow_the_configured_count(
    config_example: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv(ATTEMPTS_ENV, "3")
    worker_config.cache_clear()
    router = ScriptedRouter(["broken", "broken", "broken", "never sent"])

    with pytest.raises(ReplyParseError):
        ask_json(router, "tag", "SYSTEM", "payload", parse_topic)

    assert len(router.calls) == 3


def test_provider_error_is_raised_at_once_without_retry(config_example: None) -> None:
    router = FailingRouter()

    with pytest.raises(ProviderError, match="provider down"):
        ask_json(router, "tag", "SYSTEM", "payload", parse_topic)

    assert router.calls == 1


def test_provider_error_after_a_local_parse_failure_lists_the_local_attempt_first(
    config_example: None,
) -> None:
    own = (ProviderAttempt("cloud-a", "unreachable"),)
    router = LocalBadThenDownRouter(own)

    with pytest.raises(ProviderError) as raised:
        ask_json(router, "tag", "SYSTEM", "payload", parse_topic)

    assert raised.value.attempts == (ProviderAttempt(LOCAL_TARGET, "parse_error"), *own)
    assert router.calls == 2


def test_parser_message_with_reply_text_is_replaced_by_the_wrong_shape_message(
    config_example: None,
) -> None:
    marker = "REPLY-TEXT-MARKER-4c1e"

    def parse_with_reply_text(data: Any) -> Any:
        raise ValueError(f"item {marker} is not a list")

    router = ScriptedRouter(['{"other": 1}', '{"other": 2}'])

    with pytest.raises(ReplyParseError) as raised:
        ask_json(router, "tag", "SYSTEM", "payload", parse_with_reply_text)

    assert marker not in str(raised.value)
    assert str(raised.value) == WRONG_SHAPE_MESSAGE


def parse_tag_line(text: str) -> str:
    if not text.startswith("TAG:"):
        raise ValueError("reply has no TAG line")
    return text[len("TAG:") :].strip()


def test_line_reply_is_parsed_from_the_text_on_first_attempt(config_example: None) -> None:
    router = ScriptedRouter(["TAG: pasta"])

    result = ask_lines(router, "tag", "SYSTEM", "payload", parse_tag_line)

    assert (result.value, result.engine, result.repaired, result.attempts) == (
        "pasta",
        "local",
        False,
        1,
    )
    assert len(router.calls) == 1


def test_line_reply_is_never_repaired(config_example: None) -> None:
    router = ScriptedRouter(['TAG: pasta {"items": [1'])

    result = ask_lines(router, "tag", "SYSTEM", "payload", parse_tag_line)

    assert (result.value, result.repaired) == ('pasta {"items": [1', False)


def test_blank_line_reply_is_retried(config_example: None) -> None:
    router = ScriptedRouter(["   \n  ", "TAG: pasta"])

    # The parser accepts any text, so only the loop's own blank check can force the retry.
    result = ask_lines(router, "tag", "SYSTEM", "payload", lambda text: text)

    assert (result.value, result.attempts) == ("TAG: pasta", 2)


def test_wrong_line_reply_is_retried_with_the_line_hint(config_example: None) -> None:
    router = ScriptedRouter(["no tag here", "TAG: pasta"])

    result = ask_lines(router, "tag", "SYSTEM", "payload", parse_tag_line)

    assert result.attempts == 2
    assert router.calls[0][1] == "SYSTEM"
    assert router.calls[1][1] == f"SYSTEM\n\n{LINE_RETRY_HINT}"


def test_line_retry_sends_a_shrunk_payload_when_shrink_is_given(config_example: None) -> None:
    router = ScriptedRouter(["broken", "TAG: pasta"])

    ask_lines(
        router,
        "scan.extract",
        "SYSTEM",
        "block-a\nblock-b",
        parse_tag_line,
        shrink=first_half_of_blocks,
    )

    assert [call[2] for call in router.calls] == ["block-a\nblock-b", "block-a"]


def test_line_reply_failing_every_attempt_raises_wrong_shape(config_example: None) -> None:
    router = ScriptedRouter(["broken", "still broken"])

    with pytest.raises(ReplyParseError) as raised:
        ask_lines(router, "tag", "SYSTEM", "payload", parse_tag_line)

    assert str(raised.value) == WRONG_SHAPE_MESSAGE


def test_line_provider_error_is_raised_at_once(config_example: None) -> None:
    router = FailingRouter()

    with pytest.raises(ProviderError):
        ask_lines(router, "tag", "SYSTEM", "payload", parse_tag_line)

    assert router.calls == 1
