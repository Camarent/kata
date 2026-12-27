"""The page.summary handler: routed summary prompt, raw reply as output, failures fail the job."""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any, cast

import pytest
from fakes.fake_provider import FakeProvider, fake_router
from kata_core.config import EXAMPLE_PATH, load_config
from kata_core.summary.service import TEXT_BEGIN, TEXT_END, summary_payload
from kata_worker.core_client import CoreClient, CoreError, Job
from kata_worker.handlers import load_handlers
from kata_worker.handlers import summary as summary_handler
from kata_worker.providers.base import ProviderError
from kata_worker.providers.router import Router

PROMPT = "Summarise the page. <<<PAGE_TEXT_BEGIN>>>\nPython is a language.\n<<<PAGE_TEXT_END>>>\n"
PAYLOAD = json.dumps({"url": "https://example.com/a", "text_sha256": "f" * 64, "prompt": PROMPT})
REPLY = "Python is a language."


@dataclass
class FakeClient:
    """Records the calls a handler makes on the core client."""

    outputs: list[tuple[int, dict[str, Any]]] = field(default_factory=list)
    failed: list[int] = field(default_factory=list)
    errors: list[str | None] = field(default_factory=list)
    renewed: list[int] = field(default_factory=list)

    def output(self, job_id: int, obj: dict[str, Any]) -> None:
        self.outputs.append((job_id, obj))

    def renew_job_lease(self, job_id: int) -> None:
        self.renewed.append(job_id)

    def fail(
        self, job_id: int, error: str | None = None, detail: list[dict[str, str]] | None = None
    ) -> None:
        self.failed.append(job_id)
        self.errors.append(error)


@dataclass
class CoreErrorRouter:
    """A router whose ledger call fails: route raises CoreError."""

    def route(self, task_class: str, system: str, user: str) -> None:
        raise CoreError("ledger down")


def _router(providers: dict[str, FakeProvider]) -> Router:
    return fake_router(providers)


def _job(payload: str = PAYLOAD) -> Job:
    return Job(id=5, payload=payload, kind=summary_handler.KIND)


def test_registry_discovers_summary_handler() -> None:
    assert load_handlers()["page.summary"] is summary_handler.handle


def test_success_posts_raw_reply_and_sends_marked_prompt() -> None:
    local = FakeProvider(name="local", script=[REPLY])
    client = FakeClient()

    summary_handler.handle(_job(), _router({"local": local}), cast(CoreClient, client))

    assert client.outputs == [(5, {"raw": REPLY})]
    assert client.failed == []
    assert local.calls == [(summary_handler.SUMMARY_SYSTEM_PROMPT, PROMPT)]


def test_model_error_fails_job_and_posts_no_output() -> None:
    local = FakeProvider(name="local", script=[ProviderError("model down")])
    client = FakeClient()

    summary_handler.handle(_job(), _router({"local": local}), cast(CoreClient, client))

    assert client.failed == [5]
    assert client.outputs == []


@pytest.mark.parametrize(
    "payload",
    [
        json.dumps({"url": "https://example.com/a", "text_sha256": "f" * 64}),
        json.dumps({"url": "https://example.com/a", "text_sha256": "f" * 64, "prompt": 7}),
        json.dumps(["prompt"]),
        "not json",
    ],
)
def test_payload_without_prompt_fails_job_and_never_routes(payload: str) -> None:
    local = FakeProvider(name="local", script=[REPLY])
    client = FakeClient()

    summary_handler.handle(_job(payload), _router({"local": local}), cast(CoreClient, client))

    assert client.failed == [5]
    assert client.outputs == []
    assert local.calls == []


def test_core_error_propagates_and_does_not_fail_job() -> None:
    client = FakeClient()

    with pytest.raises(CoreError):
        summary_handler.handle(_job(), cast(Router, CoreErrorRouter()), cast(CoreClient, client))

    assert client.failed == []
    assert client.outputs == []


CAP = int(load_config(EXAMPLE_PATH, env={}).get("relay", "max_chunk_bytes"))
LONG_TEXT = "ж" * 9000


def _long_payload() -> str:
    """Build the long-page payload inside each test, so a regression fails only that test."""
    return summary_payload("https://example.com/long", "f" * 64, LONG_TEXT, CAP)


def _part_count(payload: str) -> int:
    return len(json.loads(payload)["prompts"])


def _json_size(text: str) -> int:
    return len(json.dumps(text, ensure_ascii=False).encode())


def test_long_page_sends_each_part_then_one_merge_prompt() -> None:
    long_payload = _long_payload()
    part_count = _part_count(long_payload)
    local = FakeProvider(name="local", script=[f"part {n}" for n in range(part_count)] + ["merged"])
    client = FakeClient()

    summary_handler.handle(_job(long_payload), _router({"local": local}), cast(CoreClient, client))

    assert len(local.calls) == part_count + 1
    assert [user for _, user in local.calls[:part_count]] == json.loads(long_payload)["prompts"]
    assert client.outputs == [(5, {"raw": "merged"})]


def test_long_page_renews_lease_before_each_later_part_and_the_merge() -> None:
    long_payload = _long_payload()
    part_count = _part_count(long_payload)
    local = FakeProvider(name="local", script=[f"part {n}" for n in range(part_count)] + ["merged"])
    client = FakeClient()

    summary_handler.handle(_job(long_payload), _router({"local": local}), cast(CoreClient, client))

    assert client.renewed == [5] * part_count


def test_single_prompt_does_not_renew_lease() -> None:
    local = FakeProvider(name="local", script=[REPLY])
    client = FakeClient()

    summary_handler.handle(_job(), _router({"local": local}), cast(CoreClient, client))

    assert client.renewed == []


def test_every_call_of_a_long_page_fits_the_relay_cap() -> None:
    long_payload = _long_payload()
    part_count = _part_count(long_payload)
    local = FakeProvider(name="local", script=[f"part {n}" for n in range(part_count)] + ["merged"])
    client = FakeClient()

    summary_handler.handle(_job(long_payload), _router({"local": local}), cast(CoreClient, client))

    for _, user in local.calls:
        assert _json_size(user) <= CAP
    assert len(local.calls) == part_count + 1


def test_marker_in_a_part_reply_is_removed_before_the_merge() -> None:
    long_payload = _long_payload()
    part_count = _part_count(long_payload)
    replies = [f"{TEXT_BEGIN} part {n} {TEXT_END}" for n in range(part_count)]
    local = FakeProvider(name="local", script=[*replies, "merged"])
    client = FakeClient()

    summary_handler.handle(_job(long_payload), _router({"local": local}), cast(CoreClient, client))

    merge_user = local.calls[-1][1]
    assert merge_user.count(TEXT_BEGIN) == 1
    assert merge_user.count(TEXT_END) == 1


def test_failed_part_fails_job_with_no_merge_call() -> None:
    local = FakeProvider(name="local", script=["part 0", ProviderError("model down")])
    client = FakeClient()

    summary_handler.handle(
        _job(_long_payload()), _router({"local": local}), cast(CoreClient, client)
    )

    assert client.failed == [5]
    assert client.errors == [ProviderError("model down").code]
    assert client.outputs == []
    assert len(local.calls) == 2
