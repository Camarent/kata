"""Stub-model failure cases: a relay answer the worker cannot use falls to the local fake model.

Four cases on the dev stub Ollama (scripts/dev/stub_ollama.py), each started in its own mode:
garbage (a body that is not JSON), slow (the reply is held until the test releases it), reasoning
(only reasoning text when max_tokens is small) and an empty stub model list (the chat call gets the
stub's 400, the add-on posts model_rejected). Live core, the worker's real loop and the built add-on.

Waits are on observable state only: the stub's request log, the job status and the fake model's
request log. The run asserts no timeout: no case waits for a relay or job timer to fire, and the
slow case releases the held reply by an event, so the outcome never depends on how long a step takes.
"""

from __future__ import annotations

import json
import logging
from collections.abc import Iterator
from typing import Any

import pytest
from browser.fake_local_model import CHAT_PATH
from fakes.fake_model import FakeModel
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
# The worker reads [routing] tag and [relay] max_tokens from these env overrides (KATA_<SECTION>_<FIELD>).
ROUTING_TAG_ENV = "KATA_ROUTING_TAG"
RELAY_MAX_TOKENS_ENV = "KATA_RELAY_MAX_TOKENS"
RELAY_THEN_LOCAL = "relay,local"
# Below the stub's REASONING_MAX_TOKENS, so the reasoning mode answers with reasoning text only.
SMALL_MAX_TOKENS = "16"
GARBAGE_MODE = "garbage"
SLOW_MODE = "slow"
REASONING_MODE = "reasoning"
NO_MODELS: tuple[str, ...] = ()
# The local fake model's answer: the fallback topic the job must be saved with.
FALLBACK_TOPIC = {"category": "Maths", "topic": "Percentages"}


@pytest.fixture
def relay_then_local(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """Route the tag class to the relay first and the local fake model second.

    Set before running_worker loads its config, so the worker's router builds the relay provider.
    """
    monkeypatch.setenv(ROUTING_TAG_ENV, RELAY_THEN_LOCAL)
    yield


@pytest.fixture
def small_max_tokens(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """Give the relay a small max_tokens, so the stub's reasoning mode cuts the reply off.

    Set before running_worker loads its config, like relay_then_local.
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


def _fallen_to_local(status: dict[str, Any], fake_model: FakeModel) -> None:
    """Assert the job is done with the local fake model's topic, and that the model answered it once."""
    assert status["status"] == "done", status
    assert status["topic"]["label"] == FALLBACK_TOPIC["topic"], status
    assert len(fake_model.requests) == 1


# Drives a real browser: browser-opt-in, needs the built extension, runs with -m browser only.
@pytest.mark.browser
def test_garbage_relay_answer_falls_to_local_model(
    browser_name: str,
    driver: Any,
    live_core: str,
    enrolled: Any,
    relay_then_local: None,
    fake_model: FakeModel,
    running_worker: Any,
) -> None:
    token = enrolled(USER, ADD_ON_LABEL)
    fake_model.add_reply(json.dumps(FALLBACK_TOPIC))
    with stub_ollama(mode=GARBAGE_MODE) as stub:
        open_add_on_on_stub(driver, browser_name, live_core, token, stub)
        status = run_tag_job(live_core, token, LESSON_TEXT)
        # The relay did call the stub; its body was not JSON, so the job left the relay.
        assert stub_chat_posts(stub, CHAT_PATH), stub.requests
    _fallen_to_local(status, fake_model)


# Drives a real browser: browser-opt-in, needs the built extension, runs with -m browser only.
@pytest.mark.browser
def test_slow_relay_answer_held_until_released(
    browser_name: str,
    driver: Any,
    live_core: str,
    enrolled: Any,
    relay_then_local: None,
    fake_model: FakeModel,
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
    assert fake_model.requests == []


# Drives a real browser: browser-opt-in, needs the built extension, runs with -m browser only.
@pytest.mark.browser
def test_reasoning_only_relay_answer_falls_to_local_model(
    browser_name: str,
    driver: Any,
    live_core: str,
    enrolled: Any,
    relay_then_local: None,
    small_max_tokens: None,
    fake_model: FakeModel,
    running_worker: Any,
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.INFO)
    token = enrolled(USER, ADD_ON_LABEL)
    fake_model.add_reply(json.dumps(FALLBACK_TOPIC))
    with stub_ollama(mode=REASONING_MODE) as stub:
        open_add_on_on_stub(driver, browser_name, live_core, token, stub)
        job_id = enqueue_tag_job(live_core, token, LESSON_TEXT)
        status = wait_for_job(live_core, token, job_id)
        assert stub_chat_posts(stub, CHAT_PATH), stub.requests
    _fallen_to_local(status, fake_model)
    # The relay call the worker queued carries the stub's reasoning-only answer; that is the reply
    # RelayProvider's result_text rejects with code model_error before the job falls through.
    call = relay_call_record(live_core, token, job_id)
    assert call["status"] == "done", call
    message = json.loads(call["output"]["answer"])["choices"][0]["message"]
    assert message["content"] in (None, "") and "reasoning" in message, call
    # The worker's router logged the relay provider's failure with its reason code before it fell
    # through to local: the reasoning-only reply is the model_error case of RelayProvider's neutral_result.
    assert any(
        "provider relay failed" in record.getMessage() and "model_error" in record.getMessage()
        for record in caplog.records
    ), [record.getMessage() for record in caplog.records]


# Drives a real browser: browser-opt-in, needs the built extension, runs with -m browser only.
@pytest.mark.browser
def test_empty_stub_model_list_falls_to_local_model(
    browser_name: str,
    driver: Any,
    live_core: str,
    enrolled: Any,
    relay_then_local: None,
    fake_model: FakeModel,
    running_worker: Any,
) -> None:
    token = enrolled(USER, ADD_ON_LABEL)
    fake_model.add_reply(json.dumps(FALLBACK_TOPIC))
    with stub_ollama(models=NO_MODELS) as stub:
        open_add_on_on_stub(driver, browser_name, live_core, token, stub)
        job_id = enqueue_tag_job(live_core, token, LESSON_TEXT)
        status = wait_for_job(live_core, token, job_id)
        # The stub answers a call without a model with 400 and records nothing, so no chat POST is logged.
        assert stub_chat_posts(stub, CHAT_PATH) == [], stub.requests
    _fallen_to_local(status, fake_model)
    # The add-on reported the 400 to the core: the relay call it answered is failed with model_rejected.
    call = relay_call_record(live_core, token, job_id)
    assert call["status"] == "failed", call
    assert call["output"] == {"reason": "model_rejected"}, call
