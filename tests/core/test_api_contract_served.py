"""End to end: a real uvicorn server, in a thread of this process, serves the app over HTTP.

The served openapi document must equal the committed docs/openapi.json, and a typed route must
answer with the configured oidc values. Proves the openapi_meta override reaches a client.
"""

from __future__ import annotations

import json
import socket
import threading
import time
import urllib.request
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pytest
import uvicorn
from kata_core.api.app import create_app
from kata_core.config import Config

REPO_ROOT = Path(__file__).resolve().parents[2]
COMMITTED_SCHEMA = REPO_ROOT / "docs" / "openapi.json"
ISSUER = "https://id.example.test"
CLIENT_ID = "extension-client-served"
STARTUP_DEADLINE_SECONDS = 15.0
STOP_DEADLINE_SECONDS = 15.0
POLL_SECONDS = 0.02
LOOPBACK = "127.0.0.1"


@dataclass(frozen=True)
class Served:
    base_url: str


def _free_loopback_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.bind((LOOPBACK, 0))
        return int(probe.getsockname()[1])


def _get_json(url: str) -> Any:
    with urllib.request.urlopen(url, timeout=STARTUP_DEADLINE_SECONDS) as resp:
        return json.loads(resp.read().decode("utf-8"))


@pytest.fixture
def served(cfg: Config) -> Iterator[Served]:
    sections = {key: dict(value) for key, value in cfg.sections.items()}
    sections["oidc"].update(issuer=ISSUER, extension_client_id=CLIENT_ID)
    port = _free_loopback_port()
    server = uvicorn.Server(
        uvicorn.Config(
            create_app(Config(sections=sections)),
            host=LOOPBACK,
            port=port,
            log_level="warning",
        )
    )
    thread = threading.Thread(target=server.run, name="served-test-uvicorn", daemon=True)
    thread.start()
    try:
        deadline = time.monotonic() + STARTUP_DEADLINE_SECONDS
        while not server.started:
            if not thread.is_alive():
                raise AssertionError("uvicorn thread exited before startup")
            if time.monotonic() > deadline:
                raise AssertionError(f"uvicorn not started within {STARTUP_DEADLINE_SECONDS} s")
            time.sleep(POLL_SECONDS)
        yield Served(base_url=f"http://{LOOPBACK}:{port}")
    finally:
        server.should_exit = True
        thread.join(timeout=STOP_DEADLINE_SECONDS)
        assert not thread.is_alive(), "uvicorn thread did not stop"


def test_served_openapi_equals_committed_schema(served: Served) -> None:
    served_schema = _get_json(f"{served.base_url}/openapi.json")

    committed = json.loads(COMMITTED_SCHEMA.read_text(encoding="utf-8"))
    assert served_schema == committed


def test_served_extension_settings_return_configured_values(served: Served) -> None:
    body = _get_json(f"{served.base_url}/v1/oidc/extension-settings")

    assert body == {"issuer": ISSUER, "client_id": CLIENT_ID}
