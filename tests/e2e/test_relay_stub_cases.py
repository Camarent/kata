"""Stub-model failure cases: a relay answer the worker cannot use fails the job (no fallback chain).

Four cases on the dev stub Ollama (scripts/dev/stub_ollama.py), each started in its own mode:
garbage (a body that is not JSON), slow (the reply is held until the test releases it), reasoning
(only reasoning text when max_tokens is small) and an empty stub model list (the chat call gets the
stub's 400, the add-on posts model_rejected). Live core, the worker's real loop and the built add-on.

Waits are on observable state only: the stub's request log, the job status and the fake model's
request log. The run asserts no timeout: no case waits for a relay or job timer to fire, and the
slow case releases the held reply by an event, so the outcome never depends on how long a step takes.
"""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import pytest
from browser.fake_local_model import CHAT_PATH
from kata_core.config import Config
from support.oidc import FAKE_PREFIX

from e2e.relay_stub_support import (
    STUB_TOPIC,
    TERMINAL_STATUSES,
    enqueue_tag_job,
    job_status,
    open_add_on_on_stub,
    relay_call_record,
    run_tag_job,
    stub_chat_posts,
    stub_ollama,
    wait_for_job,
    wait_for_stub_chat_post,
)

WORKER_USER = "worker"
USER = "learner"
ADD_ON_LABEL = "e2e-add-on"
LESSON_TEXT = "A ratio compares two quantities by dividing one by the other."
RELAY_MAX_TOKENS_ENV = "KATA_RELAY_MAX_TOKENS"
# Below the stub's REASONING_MAX_TOKENS, so the reasoning mode answers with reasoning text only.
SMALL_MAX_TOKENS = "16"
GARBAGE_MODE = "garbage"
SLOW_MODE = "slow"
REASONING_MODE = "reasoning"
NO_MODELS: tuple[str, ...] = ()


@pytest.fixture
def small_max_tokens(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """Give the relay a small max_tokens, so the stub's reasoning mode cuts the reply off.

    Set before running_worker loads its config.
    """
    monkeypatch.setenv(RELAY_MAX_TOKENS_ENV, SMALL_MAX_TOKENS)
    yield


@pytest.fixture
def enrolled(cfg: Config, enrolled: Any) -> Any:
    """The shared `enrolled`, except the worker is a machine caller: the relay routes accept only that."""
    machine_sub = f"{cfg.get('oidc', 'machine_sub_prefix')}{WORKER_USER}"

    def _enrolled(name: str, label: str) -> str:
        if name == WORKER_USER:
            return f"{FAKE_PREFIX}{machine_sub}"
        return str(enrolled(name, label))

    return _enrolled


def _failed(status: dict[str, Any]) -> None:
    """Assert the job failed: the worker has no fallback, so an unusable answer ends the job."""
    assert status["status"] == "failed", status


# Drives a real browser: browser-opt-in, needs the built extension, runs with -m browser only.
@pytest.mark.browser
def test_garbage_relay_answer_fails_the_job(
    browser_name: str,
    driver: Any,
    live_core: str,
    enrolled: Any,
    running_worker: Any,
) -> None:
    token = enrolled(USER, ADD_ON_LABEL)
    with stub_ollama(mode=GARBAGE_MODE) as stub:
        open_add_on_on_stub(driver, browser_name, live_core, token, stub)
        status = run_tag_job(live_core, token, LESSON_TEXT)
        # The relay did call the stub; its body was not JSON, so the job failed.
        assert stub_chat_posts(stub, CHAT_PATH), stub.requests
    _failed(status)


# Drives a real browser: browser-opt-in, needs the built extension, runs with -m browser only.
@pytest.mark.browser
def test_slow_relay_answer_held_until_released(
    browser_name: str,
    driver: Any,
    live_core: str,
    enrolled: Any,
    running_worker: Any,
) -> None:
    token = enrolled(USER, ADD_ON_LABEL)
    with stub_ollama(mode=SLOW_MODE) as stub:
        open_add_on_on_stub(driver, browser_name, live_core, token, stub)
        job_id = enqueue_tag_job(live_core, token, LESSON_TEXT)
        # The call reached the stub, and the stub holds its reply on the gate event.
        wait_for_stub_chat_post(stub, CHAT_PATH)
        pending = job_status(live_core, token, job_id)
        # The stub is still holding: the gate is unset and the held flag is still set.
        assert not stub.slow_gate.is_set(), "gate released before the pending check"
        assert stub.slow_held.is_set(), "stub did not hold the reply at the pending check"
        assert pending["status"] not in TERMINAL_STATUSES, pending
        stub.slow_gate.set()
        status = wait_for_job(live_core, token, job_id)
    assert status["status"] == "done", status
    assert status["topic"]["label"] == STUB_TOPIC, status


# Drives a real browser: browser-opt-in, needs the built extension, runs with -m browser only.
@pytest.mark.browser
def test_reasoning_only_relay_answer_fails_the_job(
    browser_name: str,
    driver: Any,
    live_core: str,
    enrolled: Any,
    small_max_tokens: None,
    running_worker: Any,
) -> None:
    token = enrolled(USER, ADD_ON_LABEL)
    with stub_ollama(mode=REASONING_MODE) as stub:
        open_add_on_on_stub(driver, browser_name, live_core, token, stub)
        job_id = enqueue_tag_job(live_core, token, LESSON_TEXT)
        status = wait_for_job(live_core, token, job_id)
        assert stub_chat_posts(stub, CHAT_PATH), stub.requests
    _failed(status)
    # The add-on read the reasoning-only reply as unusable and reported it: the relay call is failed with model_error.
    call = relay_call_record(live_core, token, job_id)
    assert call["status"] == "failed", call
    assert call["output"] == {"reason": "model_error"}, call


# Drives a real browser: browser-opt-in, needs the built extension, runs with -m browser only.
@pytest.mark.browser
def test_empty_stub_model_list_fails_the_job(
    browser_name: str,
    driver: Any,
    live_core: str,
    enrolled: Any,
    running_worker: Any,
) -> None:
    token = enrolled(USER, ADD_ON_LABEL)
    with stub_ollama(models=NO_MODELS) as stub:
        open_add_on_on_stub(driver, browser_name, live_core, token, stub)
        job_id = enqueue_tag_job(live_core, token, LESSON_TEXT)
        status = wait_for_job(live_core, token, job_id)
        # The stub answers a call without a model with 400 and records nothing, so no chat POST is logged.
        assert stub_chat_posts(stub, CHAT_PATH) == [], stub.requests
    _failed(status)
    # The add-on reported the 400 to the core: the relay call it answered is failed with model_rejected.
    call = relay_call_record(live_core, token, job_id)
    assert call["status"] == "failed", call
    assert call["output"] == {"reason": "model_rejected"}, call
