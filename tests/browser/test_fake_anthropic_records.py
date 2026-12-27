"""Proof that fake_anthropic keeps each overlapping request's body and headers in its own record."""

from __future__ import annotations

import json
import threading
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor

from browser.fake_anthropic import MESSAGES_PATH, OK, RecordedRequest, fake_anthropic

TAG_HEADER = "x-tag"
REQUEST_TAGS = ("first", "second")
FAILING_TAG = "failing"
ANSWERED_TAG = "answered"
BAD_REQUEST = 400
CLIENT_TIMEOUT_SECONDS = 10


def _post_tagged(base: str, tag: str, start: threading.Barrier) -> None:
    """POST one Messages body whose model and tag are `tag`, starting only when every sender is ready."""
    body = json.dumps({"model": tag, "tag": tag}).encode("utf-8")
    request = urllib.request.Request(
        base + MESSAGES_PATH,
        data=body,
        method="POST",
        headers={"Content-Type": "application/json", TAG_HEADER: tag},
    )
    start.wait(timeout=CLIENT_TIMEOUT_SECONDS)
    with urllib.request.urlopen(request, timeout=CLIENT_TIMEOUT_SECONDS) as response:
        response.read()


def _reply_of(base: str, tag: str) -> tuple[int, str]:
    """The status and the body text of one Messages POST whose model and tag are `tag`."""
    body = json.dumps({"model": tag, "tag": tag}).encode("utf-8")
    request = urllib.request.Request(
        base + MESSAGES_PATH,
        data=body,
        method="POST",
        headers={"Content-Type": "application/json", TAG_HEADER: tag},
    )
    try:
        with urllib.request.urlopen(request, timeout=CLIENT_TIMEOUT_SECONDS) as response:
            return response.status, response.read().decode("utf-8")
    except urllib.error.HTTPError as error:
        return error.code, error.read().decode("utf-8")


def test_failure_for_fails_only_the_requests_it_names() -> None:
    failing_body = {"type": "error", "error": {"type": "invalid_request_error", "message": "no credit"}}

    def failure_for(body: dict[str, object]) -> tuple[int, dict[str, object]] | None:
        return (BAD_REQUEST, failing_body) if body["tag"] == FAILING_TAG else None

    requests: list[RecordedRequest] = []
    with fake_anthropic(requests, failure_for=failure_for) as base:
        failing = _reply_of(base, FAILING_TAG)
        answered = _reply_of(base, ANSWERED_TAG)

    assert failing == (BAD_REQUEST, json.dumps(failing_body)), failing
    assert answered[0] == OK, answered
    assert len(requests) == 2, requests


def test_overlapping_requests_keep_their_own_body_and_headers() -> None:
    requests: list[RecordedRequest] = []
    start = threading.Barrier(len(REQUEST_TAGS))
    with fake_anthropic(requests) as base, ThreadPoolExecutor(len(REQUEST_TAGS)) as pool:
        futures = [pool.submit(_post_tagged, base, tag, start) for tag in REQUEST_TAGS]
        for future in futures:
            future.result()

    assert len(requests) == len(REQUEST_TAGS)
    by_tag = {record.headers[TAG_HEADER]: record for record in requests}
    assert sorted(by_tag) == sorted(REQUEST_TAGS)
    for tag in REQUEST_TAGS:
        assert json.loads(by_tag[tag].body)["tag"] == tag, by_tag[tag].body
