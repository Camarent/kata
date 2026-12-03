"""Worker core client against the fake core: claim, none, report, fail, usage, loopback-only URLs, token."""

from __future__ import annotations

import json

import pytest
from fakes.fake_core import FakeCore
from fakes.fake_token import StaticToken
from kata_core.config import Config
from kata_worker.core_client import (
    CoreClient,
    CoreError,
    DocumentUnavailable,
    ExamAnalysisItem,
    Job,
)
from kata_worker.providers.cost import Ledger


def _cfg(core_url: str, core_hosts: list[str] | None = None) -> Config:
    worker = {
        "core_url": core_url,
        "core_hosts": core_hosts or [],
        "request_timeout_seconds": 5,
        "poll_interval_seconds": 1,
    }
    return Config(sections={"worker": worker})


def test_next_job_returns_queued_job_with_bearer_header(fake_core: FakeCore) -> None:
    fake_core.enqueue({"id": 7, "payload": "hello"})
    client = CoreClient(_cfg(fake_core.url), token_source=StaticToken(fake_core.token))

    job = client.next_job()

    assert job == Job(id=7, payload="hello")
    assert [(r.method, r.path, r.authorization) for r in fake_core.requests] == [
        ("GET", "/jobs/next", f"Bearer {fake_core.token}")
    ]


def test_next_job_returns_none_on_204(fake_core: FakeCore) -> None:
    client = CoreClient(_cfg(fake_core.url), token_source=StaticToken(fake_core.token))

    assert client.next_job() is None


def test_next_job_sends_one_kind_param_per_kind_and_returns_its_kind(fake_core: FakeCore) -> None:
    fake_core.enqueue({"id": 9, "kind": "course.generate", "payload": "outline"})
    client = CoreClient(_cfg(fake_core.url), token_source=StaticToken(fake_core.token))

    job = client.next_job(("tag", "course.generate"))

    assert job == Job(id=9, payload="outline", kind="course.generate")
    assert [r.path for r in fake_core.requests] == ["/jobs/next?kind=tag&kind=course.generate"]


def test_next_job_kind_defaults_to_tag_when_core_omits_it(fake_core: FakeCore) -> None:
    fake_core.enqueue({"id": 9, "payload": "text"})
    client = CoreClient(_cfg(fake_core.url), token_source=StaticToken(fake_core.token))

    assert client.next_job() == Job(id=9, payload="text", kind="tag")


def test_output_posts_object_under_output_key_with_bearer_header(fake_core: FakeCore) -> None:
    client = CoreClient(_cfg(fake_core.url), token_source=StaticToken(fake_core.token))

    client.output(7, {"syllabus": ["intro"]})

    [req] = fake_core.requests
    assert (req.method, req.path) == ("POST", "/jobs/7/output")
    assert req.authorization == f"Bearer {fake_core.token}"
    assert json.loads(req.body) == {"output": {"syllabus": ["intro"]}}


def test_output_with_wrong_token_raises(fake_core: FakeCore) -> None:
    client = CoreClient(_cfg(fake_core.url), token_source=StaticToken("wrong"))

    with pytest.raises(CoreError, match="output -> 401"):
        client.output(7, {"x": 1})


def test_report_posts_category_and_topic_with_bearer_header(fake_core: FakeCore) -> None:
    client = CoreClient(_cfg(fake_core.url), token_source=StaticToken(fake_core.token))

    client.report(7, "food", "pasta")

    [req] = fake_core.requests
    assert (req.method, req.path) == ("POST", "/jobs/7/result")
    assert req.authorization == f"Bearer {fake_core.token}"
    assert json.loads(req.body) == {"category": "food", "topic": "pasta"}


def test_fail_posts_to_fail_route_with_bearer_header(fake_core: FakeCore) -> None:
    client = CoreClient(_cfg(fake_core.url), token_source=StaticToken(fake_core.token))

    client.fail(7)

    [req] = fake_core.requests
    assert (req.method, req.path) == ("POST", "/jobs/7/fail")
    assert req.authorization == f"Bearer {fake_core.token}"


@pytest.mark.parametrize("finish", ["report", "output", "fail"])
def test_finishing_a_leased_job_releases_its_lease(fake_core: FakeCore, finish: str) -> None:
    fake_core.enqueue({"id": 7, "payload": "hello", "lease_expires_at": "2030-01-01T00:00:00Z"})
    client = CoreClient(_cfg(fake_core.url), token_source=StaticToken(fake_core.token))
    assert client.next_job() is not None
    assert client._leases == {7: "2030-01-01T00:00:00Z"}

    if finish == "report":
        client.report(7, "food", "pasta")
    elif finish == "output":
        client.output(7, {"x": 1})
    else:
        client.fail(7)

    assert client._leases == {}


def test_wrong_token_raises_core_error(fake_core: FakeCore) -> None:
    client = CoreClient(_cfg(fake_core.url), token_source=StaticToken("not-the-token"))

    with pytest.raises(CoreError, match="401"):
        client.next_job()


@pytest.mark.parametrize(
    "core_url",
    [
        "http://example.com:8080",
        "http://10.0.0.5:8080",
        "http://127.0.0.1.evil.example:8080",
        "http://localhost.evil.example:8080",
        "http://127.0.0.1@evil.example:8080",
        "ftp://127.0.0.1:8080",
    ],
)
def test_non_loopback_url_is_rejected(core_url: str) -> None:
    with pytest.raises(ValueError, match="core_url"):
        CoreClient(_cfg(core_url), token_source=StaticToken("t"))


@pytest.mark.parametrize(
    ("core_url", "host"),
    [
        ("http://127.0.0.1:8080", "127.0.0.1"),
        ("http://localhost:8080", "localhost"),
        ("http://[::1]:8080", "::1"),
    ],
)
def test_loopback_url_is_accepted(core_url: str, host: str) -> None:
    client = CoreClient(_cfg(core_url), token_source=StaticToken("t"))
    assert client._parts.hostname == host


def test_in_network_core_host_is_accepted_when_listed() -> None:
    client = CoreClient(_cfg("http://core:8080", ["core"]), token_source=StaticToken("t"))
    assert client._parts.hostname == "core"


def test_in_network_core_host_is_rejected_when_not_listed() -> None:
    with pytest.raises(ValueError, match="core_url"):
        CoreClient(_cfg("http://core:8080"), token_source=StaticToken("t"))


@pytest.mark.parametrize(
    "core_url",
    ["http://core.evil.example:8080", "http://cor:8080", "http://core@evil.example:8080"],
)
def test_listed_core_host_must_match_whole_name(core_url: str) -> None:
    with pytest.raises(ValueError, match="core_url"):
        CoreClient(_cfg(core_url, ["core"]), token_source=StaticToken("t"))


def test_record_then_read_usage_on_bound_job_route(fake_core: FakeCore) -> None:
    client = CoreClient(_cfg(fake_core.url), token_source=StaticToken(fake_core.token))

    with client.serving(7, "lease-a"):
        client.record_usage(1_500)
        client.record_usage(250)
        assert client.usage_today() == 1_750

    assert [(r.method, r.path) for r in fake_core.requests] == [
        ("POST", "/jobs/7/usage?lease_expires_at=lease-a"),
        ("POST", "/jobs/7/usage?lease_expires_at=lease-a"),
        ("GET", "/jobs/7/usage?lease_expires_at=lease-a"),
    ]
    assert json.loads(fake_core.requests[0].body) == {"micro_usd": 1_500}


def test_usage_route_has_no_lease_query_when_core_sent_none(fake_core: FakeCore) -> None:
    client = CoreClient(_cfg(fake_core.url), token_source=StaticToken(fake_core.token))

    with client.serving(7, None):
        client.record_usage(1)

    assert [r.path for r in fake_core.requests] == ["/jobs/7/usage"]


def test_usage_without_bound_job_raises_before_any_request(fake_core: FakeCore) -> None:
    client = CoreClient(_cfg(fake_core.url), token_source=StaticToken(fake_core.token))

    with pytest.raises(CoreError, match="no job bound"):
        client.record_usage(1)
    with pytest.raises(CoreError, match="no job bound"):
        client.usage_today()
    assert fake_core.requests == []


def test_serving_unbinds_job_on_exit_even_when_block_raises(fake_core: FakeCore) -> None:
    client = CoreClient(_cfg(fake_core.url), token_source=StaticToken(fake_core.token))

    with pytest.raises(RuntimeError):
        with client.serving(7, "lease-a"):
            raise RuntimeError("handler failed")
    with pytest.raises(CoreError, match="no job bound"):
        client.usage_today()


def test_nested_serving_restores_outer_job_on_inner_exit(fake_core: FakeCore) -> None:
    client = CoreClient(_cfg(fake_core.url), token_source=StaticToken(fake_core.token))

    with client.serving(7, "lease-a"):
        with client.serving(8, "lease-b"):
            pass
        client.record_usage(5)
    assert fake_core.job_usage_total(7) == 5
    assert fake_core.job_usage_total(8) == 0
    with pytest.raises(CoreError, match="no job bound"):
        client.record_usage(1)


def test_serving_exam_charges_the_ticket_and_restores_the_outer_job(fake_core: FakeCore) -> None:
    client = CoreClient(_cfg(fake_core.url), token_source=StaticToken(fake_core.token))

    with client.serving(7, None):
        with client.serving_exam(3):
            client.record_usage(4)
        client.record_usage(6)

    assert fake_core.exam_usage_total(3) == 4
    assert fake_core.job_usage_total(7) == 6


def test_record_usage_bad_token_raises_and_records_nothing(fake_core: FakeCore) -> None:
    client = CoreClient(_cfg(fake_core.url), token_source=StaticToken("not-the-token"))

    with client.serving(7, "lease-a"), pytest.raises(CoreError, match="401"):
        client.record_usage(1)
    assert fake_core.job_usage_total(7) == 0


def test_record_usage_accepts_only_204(fake_core: FakeCore) -> None:
    fake_core.job_usage_status = 200
    client = CoreClient(_cfg(fake_core.url), token_source=StaticToken(fake_core.token))

    with client.serving(7, "lease-a"), pytest.raises(CoreError, match="200"):
        client.record_usage(1)


def test_usage_today_refused_status_raises(fake_core: FakeCore) -> None:
    fake_core.job_usage_status = 403
    client = CoreClient(_cfg(fake_core.url), token_source=StaticToken(fake_core.token))

    with client.serving(7, "lease-a"), pytest.raises(CoreError, match="403"):
        client.usage_today()


@pytest.mark.parametrize(
    "raw", [b"not json", b'{"calls": 1}', b'{"micro_usd": null}', b'{"micro_usd": "x"}']
)
def test_usage_today_unreadable_body_raises(fake_core: FakeCore, raw: bytes) -> None:
    fake_core.job_usage_body = raw
    client = CoreClient(_cfg(fake_core.url), token_source=StaticToken(fake_core.token))

    with client.serving(7, "lease-a"), pytest.raises(CoreError, match="unreadable usage body"):
        client.usage_today()


def test_core_client_satisfies_ledger_protocol(fake_core: FakeCore) -> None:
    client = CoreClient(_cfg(fake_core.url), token_source=StaticToken(fake_core.token))

    ledger: Ledger = client  # mypy checks the structural match with the Protocol
    assert isinstance(ledger, Ledger)


def _cfg_with_reader(core_url: str, max_file_bytes: int = 1024) -> Config:
    cfg = _cfg(core_url)
    return Config(sections={**cfg.sections, "reader": {"max_file_bytes": max_file_bytes}})


def test_document_file_returns_media_type_and_bytes(fake_core: FakeCore) -> None:
    fake_core.documents[7] = ("application/pdf; charset=binary", b"%PDF-1.4 body")
    fake_core.job_documents[3] = 7
    client = CoreClient(_cfg_with_reader(fake_core.url), token_source=StaticToken(fake_core.token))
    with client.serving(3, None):
        assert client.document_file() == ("application/pdf", b"%PDF-1.4 body")
    assert fake_core.requests[-1].path == "/jobs/3/document/file"


def test_document_file_without_bound_job_is_core_error(fake_core: FakeCore) -> None:
    client = CoreClient(_cfg_with_reader(fake_core.url), token_source=StaticToken(fake_core.token))
    with pytest.raises(CoreError):
        client.document_file()
    assert fake_core.requests == []


def test_document_file_unknown_job_is_core_error(fake_core: FakeCore) -> None:
    client = CoreClient(_cfg_with_reader(fake_core.url), token_source=StaticToken(fake_core.token))
    with client.serving(99, None), pytest.raises(CoreError):
        client.document_file()


def test_document_file_over_max_file_bytes_is_document_unavailable(fake_core: FakeCore) -> None:
    fake_core.documents[8] = ("image/png", b"x" * 11)
    fake_core.job_documents[4] = 8
    client = CoreClient(
        _cfg_with_reader(fake_core.url, max_file_bytes=10),
        token_source=StaticToken(fake_core.token),
    )
    with client.serving(4, None), pytest.raises(DocumentUnavailable, match="max_file_bytes"):
        client.document_file()


def test_document_file_missing_document_is_document_unavailable(fake_core: FakeCore) -> None:
    fake_core.job_documents[5] = 999  # no document 999 on the core: GET answers 404
    client = CoreClient(_cfg_with_reader(fake_core.url), token_source=StaticToken(fake_core.token))
    with client.serving(5, None), pytest.raises(DocumentUnavailable, match="404"):
        client.document_file()


def test_document_file_without_content_type_is_document_unavailable(fake_core: FakeCore) -> None:
    fake_core.documents[10] = ("", b"%PDF-1.4 body")
    fake_core.job_documents[6] = 10
    client = CoreClient(_cfg_with_reader(fake_core.url), token_source=StaticToken(fake_core.token))
    with client.serving(6, None), pytest.raises(DocumentUnavailable, match="Content-Type"):
        client.document_file()


def test_document_file_server_error_is_plain_core_error(fake_core: FakeCore) -> None:
    fake_core.documents[11] = ("application/pdf", b"%PDF-1.4 body")
    fake_core.job_documents[7] = 11
    fake_core.document_status = 500
    client = CoreClient(_cfg_with_reader(fake_core.url), token_source=StaticToken(fake_core.token))
    with client.serving(7, None), pytest.raises(CoreError, match="500") as raised:
        client.document_file()
    assert not isinstance(raised.value, DocumentUnavailable)


def test_document_file_unreachable_core_is_plain_core_error(fake_core: FakeCore) -> None:
    """A refused connection is retryable: CoreError, never DocumentUnavailable."""
    client = CoreClient(
        _cfg_with_reader("http://127.0.0.1:1"), token_source=StaticToken(fake_core.token)
    )
    with client.serving(9, None), pytest.raises(CoreError, match="unreachable") as raised:
        client.document_file()
    assert not isinstance(raised.value, DocumentUnavailable)
    assert fake_core.requests == []


LANE_QUESTION = "SENTINEL-LANE-Q-41"


def _lane_client(
    monkeypatch: pytest.MonkeyPatch, status: int, raw: bytes = b""
) -> tuple[CoreClient, list[tuple[str, str, object]]]:
    """A client whose _call answers `status` and `raw`; the calls it receives are returned as a list."""
    calls: list[tuple[str, str, object]] = []

    def fake_call(
        self: CoreClient, method: str, path: str, body: object = None
    ) -> tuple[int, bytes]:
        calls.append((method, path, body))
        return status, raw

    monkeypatch.setattr(CoreClient, "_call", fake_call)
    return CoreClient(_cfg("http://127.0.0.1:1"), token_source=StaticToken("t")), calls


LANE_BODY = json.dumps(
    {
        "ticket": 5,
        "session_id": 2,
        "position": 3,
        "question": LANE_QUESTION,
        "choices": ["UDP", "TCP"],
        "picked": None,
    }
).encode()


def test_next_exam_analysis_returns_leased_item(monkeypatch: pytest.MonkeyPatch) -> None:
    client, calls = _lane_client(monkeypatch, 200, LANE_BODY)
    item = client.next_exam_analysis()
    assert item == ExamAnalysisItem(
        ticket=5,
        session_id=2,
        position=3,
        question=LANE_QUESTION,
        choices=("UDP", "TCP"),
        picked=None,
    )
    assert calls == [("GET", "/exam-mode/analysis/next", None)]


@pytest.mark.parametrize("status", [204, 404])
def test_next_exam_analysis_is_none_when_lane_empty_or_absent(
    monkeypatch: pytest.MonkeyPatch, status: int
) -> None:
    client, _ = _lane_client(monkeypatch, status)
    assert client.next_exam_analysis() is None


def test_next_exam_analysis_other_status_raises(monkeypatch: pytest.MonkeyPatch) -> None:
    client, _ = _lane_client(monkeypatch, 500)
    with pytest.raises(CoreError):
        client.next_exam_analysis()


@pytest.mark.parametrize(
    "raw",
    [
        b"not json",
        b'{"ticket": 1}',
        b'{"ticket": 1, "session_id": 1, "position": 1, "question": "q", "choices": "UD", "picked": null}',
    ],
)
def test_unreadable_exam_analysis_body_raises_without_echoing_it(
    monkeypatch: pytest.MonkeyPatch, raw: bytes
) -> None:
    client, _ = _lane_client(monkeypatch, 200, raw)
    with pytest.raises(CoreError) as info:
        client.next_exam_analysis()
    assert raw.decode() not in str(info.value)


def test_exam_analysis_item_repr_hides_question_and_choices() -> None:
    item = ExamAnalysisItem(
        ticket=5, session_id=2, position=3, question=LANE_QUESTION, choices=("UDP",), picked=0
    )
    assert LANE_QUESTION not in repr(item)
    assert "UDP" not in repr(item)


def test_report_exam_analysis_posts_body_to_ticket_output(monkeypatch: pytest.MonkeyPatch) -> None:
    client, calls = _lane_client(monkeypatch, 204)
    client.report_exam_analysis(5, "Networks", ["ordering"], "likely_right")
    assert calls == [
        (
            "POST",
            "/exam-mode/analysis/5/output",
            {"topic": "Networks", "concepts": ["ordering"], "outcome": "likely_right"},
        )
    ]


def test_report_exam_analysis_non_204_raises(monkeypatch: pytest.MonkeyPatch) -> None:
    client, _ = _lane_client(monkeypatch, 404)
    with pytest.raises(CoreError):
        client.report_exam_analysis(5, None, [], "unsure")


def test_fail_exam_analysis_posts_to_ticket_fail(monkeypatch: pytest.MonkeyPatch) -> None:
    client, calls = _lane_client(monkeypatch, 204)
    client.fail_exam_analysis(5)
    assert calls == [("POST", "/exam-mode/analysis/5/fail", None)]


def test_fail_exam_analysis_non_204_raises(monkeypatch: pytest.MonkeyPatch) -> None:
    client, _ = _lane_client(monkeypatch, 500)
    with pytest.raises(CoreError):
        client.fail_exam_analysis(5)
