"""[api] one latency log line per request, from the factory app, with the route template and no ids."""

from __future__ import annotations

import logging
import re

import pytest
from fastapi.testclient import TestClient
from kata_core.api.app import create_app
from kata_core.api.latency import NO_WAIT_MS, UNMATCHED_ROUTE
from kata_core.config import Config

LATENCY_LOGGER = "kata_core.api.latency"
PROBE_TEMPLATE = "/v1/probe/{user_id}"
DECOY_USER_ID = "424242"
LINE_PATTERN = re.compile(
    r"^request method=(?P<method>\S+) route=(?P<route>\S+) status=(?P<status>\d+) "
    r"server_ms=(?P<server_ms>\d+\.\d) wait_ms=(?P<wait_ms>\d+)$"
)


def _app_with_probe() -> TestClient:
    """The real factory app, plus one probe route that carries a user id in its path."""
    app = create_app(Config(sections={}))

    @app.get(PROBE_TEMPLATE)
    def probe(user_id: str) -> dict[str, str]:
        return {"user_id": user_id}

    return TestClient(app)


def _latency_records(caplog: pytest.LogCaptureFixture) -> list[logging.LogRecord]:
    return [record for record in caplog.records if record.name == LATENCY_LOGGER]


def test_one_request_logs_one_line_with_the_five_fields(caplog: pytest.LogCaptureFixture) -> None:
    client = _app_with_probe()
    with caplog.at_level(logging.INFO, logger=LATENCY_LOGGER):
        resp = client.get(f"/v1/probe/{DECOY_USER_ID}?token=secret-query")

    assert resp.status_code == 200
    records = _latency_records(caplog)
    assert len(records) == 1
    match = LINE_PATTERN.match(records[0].getMessage())
    assert match is not None, records[0].getMessage()
    assert match.group("method") == "GET"
    assert match.group("route") == PROBE_TEMPLATE
    assert match.group("status") == "200"
    assert int(match.group("wait_ms")) == NO_WAIT_MS


def test_raw_path_with_user_id_and_query_never_reaches_the_log(
    caplog: pytest.LogCaptureFixture,
) -> None:
    client = _app_with_probe()
    with caplog.at_level(logging.INFO, logger=LATENCY_LOGGER):
        client.get(f"/v1/probe/{DECOY_USER_ID}?token=secret-query")

    text = " ".join(record.getMessage() for record in _latency_records(caplog))
    assert DECOY_USER_ID not in text
    assert "secret-query" not in text


def test_unmatched_path_logs_the_unmatched_marker_not_the_raw_path(
    caplog: pytest.LogCaptureFixture,
) -> None:
    client = _app_with_probe()
    with caplog.at_level(logging.INFO, logger=LATENCY_LOGGER):
        resp = client.get(f"/no/such/{DECOY_USER_ID}")

    assert resp.status_code == 404
    records = _latency_records(caplog)
    assert len(records) == 1
    match = LINE_PATTERN.match(records[0].getMessage())
    assert match is not None
    assert match.group("route") == UNMATCHED_ROUTE
    assert DECOY_USER_ID not in records[0].getMessage()
