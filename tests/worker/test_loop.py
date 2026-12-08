"""Worker pull loop against the fake core and fake model: tag and report, fail on model error, idle, stop."""

from __future__ import annotations

import json
import logging
import signal
import threading
from collections.abc import Iterator
from pathlib import Path
from urllib.parse import parse_qsl, urlsplit

import pytest
from fakes.fake_core import FakeCore
from fakes.fake_model import FakeModel
from fakes.fake_provider import FakeProvider
from fakes.fake_token import StaticToken
from kata_core.config import Config, load_config
from kata_worker import __main__ as worker_main
from kata_worker import config as worker_config_module
from kata_worker import core_client
from kata_worker import loop as loop_module
from kata_worker.core_client import CoreClient, CoreError, ExamAnalysisItem, Job
from kata_worker.handlers import course as course_handler
from kata_worker.handlers import exam_mode_analyse
from kata_worker.handlers import (
    load_handlers,
    modelhost_measure,
    modelhost_status,
    modelhost_up,
    modelhost_use,
)
from kata_worker.handlers import quiz as quiz_handler
from kata_worker.handlers import reader_extract as reader_extract_handler
from kata_worker.handlers import scan_classify as scan_classify_handler
from kata_worker.handlers import scan_extract as scan_extract_handler
from kata_worker.handlers import summary as summary_handler
from kata_worker.handlers import syllabus as syllabus_handler
from kata_worker.handlers import tag as tag_handler
from kata_worker.handlers.exam_mode_analyse import EXAM_ANALYSE_CLASS
from kata_worker.handlers.tag import TAG_CLASS
from kata_worker.loop import run_forever, run_once
from kata_worker.model import SYSTEM_PROMPT
from kata_worker.providers.base import ProviderError
from kata_worker.providers.local import LocalProvider
from kata_worker.providers.policy import Policy
from kata_worker.providers.router import Router

EXAMPLE_CONFIG = Path(__file__).resolve().parents[2] / "config" / "kata.example.toml"
POLL_ENV = "KATA_WORKER_POLL_INTERVAL_SECONDS"
# Ceiling for every wait in the run_forever tests. A passing test returns as soon as the event or
# thread finishes; this only bounds a hung loop so the test fails instead of blocking the run.
WAIT_CEILING_S = 5.0


@pytest.fixture
def core_token(monkeypatch: pytest.MonkeyPatch, fake_core: FakeCore) -> str:
    """The worker's default token source hands out the fake core's token (no OAuth server here)."""
    monkeypatch.setattr(
        core_client, "worker_token_source", lambda _cfg: StaticToken(fake_core.token)
    )
    return fake_core.token


def _config(core_url: str, model_url: str, poll_seconds: float = 1) -> Config:
    """The example config with core, model and poll settings pointed at the fakes via env."""
    env = {
        "KATA_WORKER_CORE_URL": core_url,
        "KATA_MODEL_BASE_URL": model_url,
        POLL_ENV: str(poll_seconds),
    }
    return load_config(path=EXAMPLE_CONFIG, env=env)


def _tag_reply(category: str, topic: str) -> str:
    return json.dumps({"category": category, "topic": topic})


def _local_router(cfg: Config) -> Router:
    """A router whose only provider is the local one, which calls the fake model over HTTP."""
    return Router(
        {TAG_CLASS: ("local",)},
        {"local": LocalProvider(cfg)},
        Policy.from_config(cfg, {}),
        [].append,
    )


def _cloud_tag_policy(cfg: Config) -> Policy:
    """Policy with the cloud token set and the anthropic provider allowed to run tag."""
    sections = dict(cfg.sections)
    sections["provider_anthropic"] = {
        **cfg.sections["provider_anthropic"],
        "task_classes": TAG_CLASS,
    }
    key_env = str(cfg.get("provider_anthropic", "api_key_env"))
    return Policy.from_config(Config(sections=sections), {key_env: "test-key"})


def test_run_once_tags_job_and_reports_scripted_topic(
    fake_core: FakeCore, fake_model: FakeModel, core_token: str
) -> None:
    cfg = _config(fake_core.url, fake_model.url)
    fake_core.enqueue({"id": 7, "payload": "pasta recipe text"})
    fake_model.add_reply(_tag_reply("food", "pasta"))
    client = CoreClient(cfg, token_source=StaticToken(core_token))
    router = _local_router(cfg)

    assert run_once(client, router) is True

    assert fake_model.requests[0].body["messages"][1]["content"] == "pasta recipe text"
    report = [r for r in fake_core.requests if r.method == "POST"]
    assert [(r.path, json.loads(r.body)) for r in report] == [
        ("/jobs/7/result", {"category": "food", "topic": "pasta"})
    ]


def test_model_error_fails_job_and_loop_continues(
    fake_core: FakeCore, fake_model: FakeModel, core_token: str
) -> None:
    cfg = _config(fake_core.url, fake_model.url)
    fake_core.enqueue({"id": 1, "payload": "broken"})
    fake_core.enqueue({"id": 2, "payload": "fine"})
    fake_model.add_reply(500)
    fake_model.add_reply(_tag_reply("news", "election"))
    client = CoreClient(cfg, token_source=StaticToken(core_token))
    router = _local_router(cfg)

    assert run_once(client, router) is True
    assert run_once(client, router) is True

    posts = [(r.path, r.body) for r in fake_core.requests if r.method == "POST"]
    assert posts == [
        (
            "/jobs/1/fail",
            json.dumps(
                {
                    "error": "provider_unavailable",
                    "detail": [{"provider": "local", "outcome": "model_error"}],
                }
            ).encode(),
        ),
        ("/jobs/2/result", json.dumps({"category": "news", "topic": "election"}).encode()),
    ]


def test_handler_runs_with_its_job_bound_and_binding_ends_after(
    fake_core: FakeCore, fake_model: FakeModel, core_token: str
) -> None:
    cfg = _config(fake_core.url, fake_model.url)
    fake_core.enqueue({"id": 7, "payload": "x", "lease_expires_at": "lease-a"})
    fake_core.add_job_usage(7, 42)
    seen: list[int] = []

    def handler(job: Job, router: Router, client: CoreClient) -> None:
        seen.append(client.usage_today())

    client = CoreClient(cfg, token_source=StaticToken(core_token))

    assert run_once(client, _local_router(cfg), {"tag": handler}) is True

    assert seen == [42]
    with pytest.raises(CoreError, match="no job bound"):
        client.usage_today()


def test_run_once_returns_false_when_idle_and_does_not_report(
    fake_core: FakeCore, fake_model: FakeModel, core_token: str
) -> None:
    cfg = _config(fake_core.url, fake_model.url)
    client = CoreClient(cfg, token_source=StaticToken(core_token))
    router = _local_router(cfg)

    assert run_once(client, router) is False

    # an idle pass polls one route only, so it costs one HTTP request
    assert [(r.method, urlsplit(r.path).path) for r in fake_core.requests] == [
        ("GET", "/jobs/next")
    ]
    assert fake_model.requests == []


def test_lane_pass_when_idle_makes_one_request(
    fake_core: FakeCore, fake_model: FakeModel, core_token: str
) -> None:
    cfg = _config(fake_core.url, fake_model.url)
    client = CoreClient(cfg, token_source=StaticToken(core_token))
    router = _local_router(cfg)

    assert run_once(client, router, poll_lane=True) is False

    # the lane route is absent on the fake core (404 counts as empty), and the job route is not polled
    assert [(r.method, urlsplit(r.path).path) for r in fake_core.requests] == [
        ("GET", "/exam-mode/analysis/next")
    ]
    assert fake_model.requests == []


def test_failing_first_provider_falls_to_second_and_reports_its_tag(
    fake_core: FakeCore, core_token: str
) -> None:
    cfg = _config(
        fake_core.url, "http://127.0.0.1:9"
    )  # unused: both providers are in-process fakes
    cloud = FakeProvider(name="anthropic", is_cloud=True, script=[ProviderError("cloud down")])
    local = FakeProvider(name="local", script=[_tag_reply("food", "pasta")])
    router = Router(
        {TAG_CLASS: ("anthropic", "local")},
        {"anthropic": cloud, "local": local},
        _cloud_tag_policy(cfg),
        [].append,
    )
    fake_core.enqueue({"id": 3, "payload": "pasta recipe text"})
    client = CoreClient(cfg, token_source=StaticToken(core_token))

    assert run_once(client, router) is True

    assert local.calls == [(SYSTEM_PROMPT, "pasta recipe text")]
    posts = [(r.path, json.loads(r.body)) for r in fake_core.requests if r.method == "POST"]
    assert posts == [("/jobs/3/result", {"category": "food", "topic": "pasta"})]


def test_unparseable_first_provider_reply_falls_to_second_and_reports_its_tag(
    fake_core: FakeCore, core_token: str
) -> None:
    cfg = _config(
        fake_core.url, "http://127.0.0.1:9"
    )  # unused: both providers are in-process fakes
    cloud = FakeProvider(name="anthropic", is_cloud=True, script=["not json at all"])
    local = FakeProvider(name="local", script=[_tag_reply("food", "pasta")])
    router = Router(
        {TAG_CLASS: ("anthropic", "local")},
        {"anthropic": cloud, "local": local},
        _cloud_tag_policy(cfg),
        [].append,
    )
    fake_core.enqueue({"id": 8, "payload": "pasta recipe text"})
    client = CoreClient(cfg, token_source=StaticToken(core_token))

    assert run_once(client, router) is True

    assert local.calls == [(SYSTEM_PROMPT, "pasta recipe text")]
    posts = [(r.path, json.loads(r.body)) for r in fake_core.requests if r.method == "POST"]
    assert posts == [("/jobs/8/result", {"category": "food", "topic": "pasta"})]


def test_route_exhausted_fails_job(fake_core: FakeCore, core_token: str) -> None:
    cfg = _config(fake_core.url, "http://127.0.0.1:9")  # unused: the only provider is a fake
    local = FakeProvider(name="local", script=[ProviderError("local down")])
    router = Router(
        {TAG_CLASS: ("local",)}, {"local": local}, Policy.from_config(cfg, {}), [].append
    )
    fake_core.enqueue({"id": 4, "payload": "text"})
    client = CoreClient(cfg, token_source=StaticToken(core_token))

    assert run_once(client, router) is True

    posts = [(r.path, r.body) for r in fake_core.requests if r.method == "POST"]
    detail = [{"provider": "local", "outcome": "model_error"}]
    assert posts == [
        ("/jobs/4/fail", json.dumps({"error": "provider_unavailable", "detail": detail}).encode())
    ]


def test_run_once_claims_only_handled_kinds_and_leaves_other_jobs_queued(
    fake_core: FakeCore, fake_model: FakeModel, core_token: str
) -> None:
    cfg = _config(fake_core.url, fake_model.url)
    fake_core.enqueue({"id": 5, "kind": "course.build", "payload": "not ours"})
    fake_core.enqueue({"id": 6, "payload": "pasta recipe text"})
    fake_model.add_reply(_tag_reply("food", "pasta"))
    client = CoreClient(cfg, token_source=StaticToken(core_token))

    assert run_once(client, _local_router(cfg)) is True

    gets = [r.path for r in fake_core.requests if r.method == "GET" and r.path.startswith("/jobs/")]
    assert len(gets) == 1
    claim = urlsplit(gets[0])
    assert claim.path == "/jobs/next"
    # the kinds come in handler-discovery order, so compare them as a set
    assert sorted(value for _, value in parse_qsl(claim.query)) == sorted(load_handlers())
    assert [job["id"] for job in fake_core.queue] == [5]
    posts = [(r.path, json.loads(r.body)) for r in fake_core.requests if r.method == "POST"]
    assert posts == [("/jobs/6/result", {"category": "food", "topic": "pasta"})]


def test_job_of_kind_without_handler_is_failed_not_run(
    fake_core: FakeCore, fake_model: FakeModel, core_token: str
) -> None:
    cfg = _config(fake_core.url, fake_model.url)
    fake_core.enqueue({"id": 8, "payload": "text"})
    client = CoreClient(cfg, token_source=StaticToken(core_token))

    assert run_once(client, _local_router(cfg), handlers={}) is True

    posts = [(r.path, r.body) for r in fake_core.requests if r.method == "POST"]
    assert posts == [("/jobs/8/fail", b"")]
    assert fake_model.requests == []


def test_handler_registry_discovers_every_kind() -> None:
    assert load_handlers() == {
        tag_handler.KIND: tag_handler.handle,
        course_handler.KIND: course_handler.handle,
        syllabus_handler.KIND: syllabus_handler.handle,
        quiz_handler.KIND: quiz_handler.handle,
        summary_handler.KIND: summary_handler.handle,
        reader_extract_handler.KIND: reader_extract_handler.handle,
        scan_classify_handler.KIND: scan_classify_handler.handle,
        scan_extract_handler.KIND: scan_extract_handler.handle,
        modelhost_up.KIND: modelhost_up.handle,
        modelhost_use.KIND: modelhost_use.handle,
        modelhost_measure.KIND: modelhost_measure.handle,
        modelhost_status.KIND: modelhost_status.handle,
    }
    assert tag_handler.KIND == "tag"


@pytest.mark.usefixtures("core_token")
def test_run_forever_stops_on_event_while_idle(
    fake_core: FakeCore, fake_model: FakeModel, monkeypatch: pytest.MonkeyPatch
) -> None:
    entered = threading.Event()
    real_run_once = loop_module.run_once

    def first_pass(
        client: CoreClient, router: Router, handlers: object = None, poll_lane: bool = False
    ) -> bool:
        entered.set()
        return real_run_once(client, router, handlers, poll_lane=poll_lane)

    monkeypatch.setattr(loop_module, "run_once", first_pass)
    # poll 10 s: a loop that sleeps through its poll instead of waiting on the event cannot stop in time
    cfg = _config(fake_core.url, fake_model.url, poll_seconds=10)
    stop = threading.Event()
    worker = threading.Thread(target=run_forever, args=(cfg, stop), daemon=True)
    worker.start()
    try:
        assert entered.wait(timeout=WAIT_CEILING_S)
        stop.set()
        worker.join(timeout=WAIT_CEILING_S)
        assert not worker.is_alive()
    finally:
        stop.set()
        worker.join(timeout=WAIT_CEILING_S)


@pytest.mark.usefixtures("core_token")
def test_run_forever_retries_after_core_error(
    fake_core: FakeCore, fake_model: FakeModel, monkeypatch: pytest.MonkeyPatch
) -> None:
    attempts: list[int] = []
    second_attempt = threading.Event()

    def failing_run_once(
        client: CoreClient, router: Router, handlers: object = None, poll_lane: bool = False
    ) -> bool:
        attempts.append(1)
        if len(attempts) >= 2:
            second_attempt.set()
        raise CoreError("core down")

    monkeypatch.setattr(loop_module, "run_once", failing_run_once)
    # The poll setting is an int; the retry waits one poll on the stop event, not a time.sleep.
    cfg = _config(fake_core.url, fake_model.url, poll_seconds=1)
    stop = threading.Event()
    worker = threading.Thread(target=run_forever, args=(cfg, stop), daemon=True)
    worker.start()
    try:
        assert second_attempt.wait(timeout=WAIT_CEILING_S)
        assert len(attempts) >= 2
    finally:
        stop.set()
        worker.join(timeout=WAIT_CEILING_S)
    assert not worker.is_alive()


@pytest.mark.usefixtures("core_token")
def test_run_forever_polls_the_lane_only_after_an_empty_job_route(
    fake_core: FakeCore, fake_model: FakeModel, monkeypatch: pytest.MonkeyPatch
) -> None:
    passes: list[bool] = []
    third_pass = threading.Event()

    def idle_run_once(
        client: CoreClient, router: Router, handlers: object = None, poll_lane: bool = False
    ) -> bool:
        passes.append(poll_lane)
        if len(passes) >= 3:
            third_pass.set()
        return False

    monkeypatch.setattr(loop_module, "run_once", idle_run_once)
    cfg = _config(fake_core.url, fake_model.url, poll_seconds=1)
    stop = threading.Event()
    worker = threading.Thread(target=run_forever, args=(cfg, stop), daemon=True)
    worker.start()
    try:
        assert third_pass.wait(timeout=WAIT_CEILING_S)
    finally:
        stop.set()
        worker.join(timeout=WAIT_CEILING_S)
    # job pass idle -> lane pass -> job pass: each idle pass polls one route
    assert passes == [False, True, False]


def test_run_once_handles_lane_item_on_a_lane_pass(
    fake_core: FakeCore,
    fake_model: FakeModel,
    core_token: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cfg = _config(fake_core.url, fake_model.url)
    item = ExamAnalysisItem(
        ticket=5, session_id=2, position=3, question="q?", choices=("a", "b"), picked=0
    )
    reported: list[tuple[int, str | None, list[str], str]] = []
    monkeypatch.setattr(CoreClient, "next_exam_analysis", lambda self: item)
    monkeypatch.setattr(
        CoreClient,
        "report_exam_analysis",
        lambda self, ticket, topic, concepts, outcome: reported.append(
            (ticket, topic, list(concepts), outcome)
        ),
    )
    fake_model.add_reply(json.dumps({"topic": "T", "concepts": ["c"], "outcome": "unsure"}))
    lane_router = Router(
        {EXAM_ANALYSE_CLASS: ("local",)},
        {"local": LocalProvider(cfg)},
        Policy.from_config(cfg, {}),
        [].append,
    )
    client = CoreClient(cfg, token_source=StaticToken(core_token))

    assert run_once(client, lane_router, poll_lane=True) is True

    assert reported == [(5, "T", ["c"], "unsure")]
    assert not [r for r in fake_core.requests if r.path.startswith("/jobs/")]


def test_run_once_polls_the_lane_only_when_the_job_route_is_empty(
    fake_core: FakeCore,
    fake_model: FakeModel,
    core_token: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cfg = _config(fake_core.url, fake_model.url)
    fake_core.enqueue({"id": 7, "payload": "pasta recipe text"})
    lane_polls: list[int] = []

    def lane_item(self: CoreClient) -> ExamAnalysisItem:
        lane_polls.append(1)
        return ExamAnalysisItem(
            ticket=5, session_id=2, position=3, question="q?", choices=("a", "b"), picked=0
        )

    monkeypatch.setattr(CoreClient, "next_exam_analysis", lane_item)
    fake_model.add_reply(_tag_reply("food", "pasta"))
    client = CoreClient(cfg, token_source=StaticToken(core_token))

    assert run_once(client, _local_router(cfg)) is True

    # the job was handled, so the lane was not polled: one request for the whole pass
    assert lane_polls == []
    assert [urlsplit(r.path).path for r in fake_core.requests if r.method == "GET"] == [
        "/jobs/next"
    ]
    posts = [(r.path, json.loads(r.body)) for r in fake_core.requests if r.method == "POST"]
    assert posts == [("/jobs/7/result", {"category": "food", "topic": "pasta"})]


def test_lane_item_spend_is_recorded_on_its_ticket(
    fake_core: FakeCore,
    fake_model: FakeModel,
    core_token: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cfg = _config(fake_core.url, fake_model.url)
    item = ExamAnalysisItem(
        ticket=5, session_id=2, position=3, question="q?", choices=("a", "b"), picked=0
    )
    monkeypatch.setattr(CoreClient, "next_exam_analysis", lambda self: item)
    seen: list[int] = []

    def analyse(lane_item: ExamAnalysisItem, router: Router, client: CoreClient) -> None:
        client.record_usage(42)
        seen.append(client.usage_today())

    monkeypatch.setattr(exam_mode_analyse, "handle_item", analyse)
    client = CoreClient(cfg, token_source=StaticToken(core_token))

    assert run_once(client, _local_router(cfg), poll_lane=True) is True

    assert seen == [42]
    assert fake_core.exam_usage_total(5) == 42
    with pytest.raises(CoreError, match="no job bound"):
        client.usage_today()


def test_broken_lane_poll_does_not_starve_the_job_path(
    fake_core: FakeCore,
    fake_model: FakeModel,
    core_token: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cfg = _config(fake_core.url, fake_model.url)
    fake_core.enqueue({"id": 7, "payload": "pasta recipe text"})

    def lane_500(self: CoreClient) -> None:
        raise CoreError("core answered 500 on /exam-mode/analysis/next")

    monkeypatch.setattr(CoreClient, "next_exam_analysis", lane_500)
    fake_model.add_reply(_tag_reply("food", "pasta"))
    client = CoreClient(cfg, token_source=StaticToken(core_token))

    # the broken lane pass reports idle; the next (job) pass still handles the queued job
    assert run_once(client, _local_router(cfg), poll_lane=True) is False
    assert run_once(client, _local_router(cfg)) is True

    posts = [(r.path, json.loads(r.body)) for r in fake_core.requests if r.method == "POST"]
    assert posts == [("/jobs/7/result", {"category": "food", "topic": "pasta"})]


@pytest.fixture
def fresh_worker_config() -> Iterator[None]:
    worker_config_module.worker_config.cache_clear()
    yield
    worker_config_module.worker_config.cache_clear()


@pytest.fixture
def restored_signals() -> Iterator[None]:
    saved = {sig: signal.getsignal(sig) for sig in (signal.SIGINT, signal.SIGTERM)}
    yield
    for sig, handler in saved.items():
        signal.signal(sig, handler)


def test_worker_config_parses_toml_once(
    monkeypatch: pytest.MonkeyPatch, fresh_worker_config: None
) -> None:
    parses: list[None] = []

    def counting_load_config(path: object = None, env: object = None) -> Config:
        parses.append(None)
        return load_config(path=EXAMPLE_CONFIG, env={})

    monkeypatch.setattr(worker_config_module, "load_config", counting_load_config)

    first = worker_config_module.worker_config()
    second = worker_config_module.worker_config()

    assert len(parses) == 1
    assert first is second


def test_main_missing_worker_secret_exits_1_without_traceback(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    fresh_worker_config: None,
    restored_signals: None,
) -> None:
    monkeypatch.setenv("KATA_CONFIG", str(EXAMPLE_CONFIG))
    monkeypatch.delenv("KATA_WORKER_CLIENT_SECRET", raising=False)
    caplog.set_level(logging.INFO)

    code = worker_main.main()

    assert code == 1
    assert "worker credentials" in caplog.text
    assert "Traceback" not in caplog.text
    assert all(record.exc_info is None for record in caplog.records)
