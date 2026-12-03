"""The job user: run_once sets it for the handler's call and clears it after, even when the handler raises."""

from __future__ import annotations

from pathlib import Path

import pytest
from fakes.fake_core import FakeCore
from fakes.fake_model import FakeModel
from fakes.fake_token import StaticToken
from kata_core.config import Config, load_config
from kata_worker import core_client
from kata_worker.core_client import CoreClient, ExamAnalysisItem, Job
from kata_worker.handlers import exam_mode_analyse
from kata_worker.loop import run_once
from kata_worker.providers.guard import AuditEvent
from kata_worker.providers.router import Router, build_router
from kata_worker.user_context import current_job_user, get_job_user

EXAMPLE_CONFIG = Path(__file__).resolve().parents[2] / "config" / "kata.example.toml"
JOB_USER_ID = 7
JOB_KIND = "user_probe"


@pytest.fixture
def core_token(monkeypatch: pytest.MonkeyPatch, fake_core: FakeCore) -> str:
    monkeypatch.setattr(
        core_client, "worker_token_source", lambda _cfg: StaticToken(fake_core.token)
    )
    return fake_core.token


def _config(core_url: str, model_url: str) -> Config:
    env = {"KATA_WORKER_CORE_URL": core_url, "KATA_MODEL_BASE_URL": model_url}
    return load_config(path=EXAMPLE_CONFIG, env=env)


def _drop_audit(_event: AuditEvent) -> None:
    """The router's audit sink for these tests: nothing is blocked, so nothing is recorded."""


def _drop_info(_message: str) -> None:
    """The router's info sink for these tests: the messages are not checked."""


def test_job_user_is_none_outside_a_job() -> None:
    assert get_job_user() is None


def test_current_job_user_sets_and_restores_the_value() -> None:
    with current_job_user(JOB_USER_ID):
        assert get_job_user() == JOB_USER_ID
    assert get_job_user() is None


def test_run_once_exposes_the_job_user_inside_the_handler_only(
    fake_core: FakeCore, fake_model: FakeModel, core_token: str
) -> None:
    cfg = _config(fake_core.url, fake_model.url)
    fake_core.enqueue({"id": 3, "payload": "x", "kind": JOB_KIND, "user_id": JOB_USER_ID})
    client = CoreClient(cfg, token_source=StaticToken(core_token))
    router: Router = build_router(cfg, client, {}, _drop_audit, _drop_info)
    seen: list[int | None] = []

    def handler(_job: Job, _router: Router, _client: CoreClient) -> None:
        seen.append(get_job_user())

    assert run_once(client, router, {JOB_KIND: handler}) is True

    assert seen == [JOB_USER_ID]
    assert get_job_user() is None


def test_job_user_is_cleared_after_a_handler_raises(
    fake_core: FakeCore, fake_model: FakeModel, core_token: str
) -> None:
    cfg = _config(fake_core.url, fake_model.url)
    fake_core.enqueue({"id": 4, "payload": "x", "kind": JOB_KIND, "user_id": JOB_USER_ID})
    client = CoreClient(cfg, token_source=StaticToken(core_token))
    router: Router = build_router(cfg, client, {}, _drop_audit, _drop_info)

    def handler(_job: Job, _router: Router, _client: CoreClient) -> None:
        assert get_job_user() == JOB_USER_ID
        raise RuntimeError("boom")

    with pytest.raises(RuntimeError, match="boom"):
        run_once(client, router, {JOB_KIND: handler})

    assert get_job_user() is None


def test_exam_lane_item_exposes_its_user_inside_the_analysis_only(
    monkeypatch: pytest.MonkeyPatch,
    fake_core: FakeCore,
    fake_model: FakeModel,
    core_token: str,
) -> None:
    cfg = _config(fake_core.url, fake_model.url)
    client = CoreClient(cfg, token_source=StaticToken(core_token))
    router: Router = build_router(cfg, client, {}, _drop_audit, _drop_info)
    item = ExamAnalysisItem(
        ticket=11,
        session_id=12,
        position=1,
        question="q",
        choices=("a", "b"),
        picked=0,
        user_id=JOB_USER_ID,
    )
    monkeypatch.setattr(client, "next_exam_analysis", lambda: item)
    seen: list[int | None] = []

    def fake_handle_item(_item: ExamAnalysisItem, _router: Router, _client: CoreClient) -> None:
        seen.append(get_job_user())

    monkeypatch.setattr(exam_mode_analyse, "handle_item", fake_handle_item)

    assert run_once(client, router, {}, poll_lane=True) is True

    assert seen == [JOB_USER_ID]
    assert get_job_user() is None
