"""Failed handlers post the reason code and the per-provider detail to the core fail call."""

from __future__ import annotations

import json
from collections.abc import Callable
from dataclasses import dataclass, field
from types import ModuleType
from typing import cast

import pytest
from kata_worker.core_client import CoreClient, Job
from kata_worker.handlers import course, quiz, summary, syllabus, tag
from kata_worker.providers.base import ProviderAttempt
from kata_worker.providers.router import RouteExhausted, Router

PAYLOAD = json.dumps({"source_id": 4, "text": "JSON is a text format.", "prompt": "Write quiz."})
JOB_ID = 9
HANDLERS = [course, quiz, summary, syllabus, tag]

pytestmark = pytest.mark.usefixtures("config_example")


@dataclass
class RecordingClient:
    """Records each fail call with its reason code and detail."""

    failed: list[tuple[int, str | None, list[dict[str, str]]]] = field(default_factory=list)

    def fail(
        self,
        job_id: int,
        error: str | None = None,
        detail: list[dict[str, str]] | None = None,
    ) -> None:
        self.failed.append((job_id, error, detail or []))


@dataclass
class ExhaustedRouter:
    """A router whose every provider was tried and failed; route raises RouteExhausted."""

    def route(
        self,
        task_class: str,
        system: str,
        user: str,
        validate: Callable[[str], None] | None = None,
        *,
        skip_local: bool = False,
    ) -> None:
        raise RouteExhausted(
            "route exhausted",
            attempts=(ProviderAttempt("local", "unreachable"),),
        )


@dataclass
class BrokenRouter:
    """A router that fails with a plain error, not a provider error."""

    def route(
        self,
        task_class: str,
        system: str,
        user: str,
        validate: Callable[[str], None] | None = None,
        *,
        skip_local: bool = False,
    ) -> None:
        raise RuntimeError("boom")


def _job(module: ModuleType) -> Job:
    return Job(id=JOB_ID, payload=PAYLOAD, kind=module.KIND)


@pytest.mark.parametrize("module", HANDLERS, ids=lambda m: m.__name__.rsplit(".", 1)[-1])
def test_exhausted_route_fails_job_with_code_and_detail(module: ModuleType) -> None:
    client = RecordingClient()

    module.handle(_job(module), cast(Router, ExhaustedRouter()), cast(CoreClient, client))

    assert client.failed == [
        (JOB_ID, "provider_unavailable", [{"provider": "local", "outcome": "unreachable"}])
    ]


@pytest.mark.parametrize("module", HANDLERS, ids=lambda m: m.__name__.rsplit(".", 1)[-1])
def test_plain_error_fails_job_with_no_code_and_no_detail(module: ModuleType) -> None:
    client = RecordingClient()

    module.handle(_job(module), cast(Router, BrokenRouter()), cast(CoreClient, client))

    assert client.failed == [(JOB_ID, None, [])]
