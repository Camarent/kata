"""Extension settings route: public issuer and client id, 503 when either is unset, no other keys."""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import pytest
from fastapi.testclient import TestClient
from kata_core.api.app import create_app
from kata_core.config import Config

ISSUER = "https://id.example.test"
CLIENT_ID = "extension-client-test"
ROUTE = "/v1/oidc/extension-settings"


def _client_with_oidc(cfg: Config, **oidc: Any) -> Iterator[TestClient]:
    sections = {key: dict(value) for key, value in cfg.sections.items()}
    sections["oidc"].update(oidc)
    with TestClient(create_app(Config(sections=sections))) as http:
        yield http


@pytest.fixture
def configured_client(cfg: Config) -> Iterator[TestClient]:
    yield from _client_with_oidc(cfg, issuer=ISSUER, extension_client_id=CLIENT_ID)


@pytest.fixture
def no_issuer_client(cfg: Config) -> Iterator[TestClient]:
    yield from _client_with_oidc(cfg, issuer="", extension_client_id=CLIENT_ID)


@pytest.fixture
def no_client_id_client(cfg: Config) -> Iterator[TestClient]:
    yield from _client_with_oidc(cfg, issuer=ISSUER, extension_client_id="")


def test_settings_returned_without_auth(configured_client: TestClient) -> None:
    resp = configured_client.get(ROUTE)

    assert resp.status_code == 200
    assert resp.json() == {"issuer": ISSUER, "client_id": CLIENT_ID}


def test_body_has_exactly_issuer_and_client_id(configured_client: TestClient) -> None:
    body = configured_client.get(ROUTE).json()

    assert set(body) == {"issuer", "client_id"}


def test_empty_issuer_gives_503(no_issuer_client: TestClient) -> None:
    resp = no_issuer_client.get(ROUTE)

    assert resp.status_code == 503
    assert resp.json() == {"detail": "extension sign-in is not configured"}


def test_empty_client_id_gives_503(no_client_id_client: TestClient) -> None:
    resp = no_client_id_client.get(ROUTE)

    assert resp.status_code == 503
    assert resp.json() == {"detail": "extension sign-in is not configured"}
