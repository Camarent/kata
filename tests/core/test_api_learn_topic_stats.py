"""GET /v1/learn/courses/{course}/topic-stats: mapped statuses for the signed-in user, upstream
errors mapped to HTTP, feature off when learn_api.base_url is empty. Fake upstream: httpx.request
is patched, the token source is patched to a fixed token; the database is the real test Postgres."""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from kata_core.config import Config
from kata_core.learn.client import TokenSource
from kata_core.storage.users import get_sub
from support.oidc import bearer_and_user
from support.scratch_db import ScratchDatabase

BASE = "https://learn.test"
PATH = "/v1/learn/courses/algebra/topic-stats"


def _learn_config(cfg: Config, base_url: str) -> Config:
    learn: dict[str, Any] = {
        "base_url": base_url,
        "token_endpoint": BASE + "/token" if base_url else "",
        "client_id": "kata-client",
        "client_secret_env": "KATA_TEST_LEARN_SECRET",
        "client_secret_file": "",
        "resource": "",
        "audience": "",
        "topic_stats_scope": "topic-stats:read",
        "publish_scope": "courses:write",
        "publish_client_id": "",
        "token_leeway_seconds": 60,
        "http_timeout_seconds": 2,
        "course_prefix": "pre-",
        "open_url_template": "https://learn.invalid/courses/{learn_course_id}/",
        "poll_delay_seconds": 2,
        "poll_max_attempts": 30,
        "topic_stats_path": "/api/v1/courses/{course}/topic-stats",
        "source_path": "/api/v1/courses/{course}/source",
        "build_path": "/api/v1/courses/{course}/build",
        "course_path": "/api/v1/courses/{course}",
    }
    return Config(sections={**cfg.sections, "learn_api": learn})


@pytest.fixture
def upstream(monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    """Patch the learn platform: `reply` is the httpx answer, `seen` the request made."""
    state: dict[str, Any] = {"reply": None, "seen": []}
    monkeypatch.setattr(TokenSource, "get", lambda _self: "tok-123")

    def fake_request(method: str, url: str, **kwargs: Any) -> httpx.Response:
        state["seen"].append({"method": method, "url": url, **kwargs})
        reply = state["reply"]
        if isinstance(reply, Exception):
            raise reply
        return reply

    monkeypatch.setattr(
        httpx,
        "Client",
        lambda *args, **kwargs: SimpleNamespace(request=fake_request, close=lambda: None),
    )
    return state


def _ok(payload: Any) -> httpx.Response:
    return httpx.Response(200, json=payload)


def _groups(*rows: tuple[str, int, int, int, int]) -> dict[str, Any]:
    return {
        "groups": {
            name: {"items": {"total": t, "unseen": u, "learning": lr, "mature": m}}
            for name, t, u, lr, m in rows
        }
    }


@pytest.fixture
def learn_client(client: TestClient, cfg: Config) -> TestClient:
    client.app.state.cfg = _learn_config(cfg, BASE)
    return client


def test_statuses_mapped_per_group_for_signed_in_user(
    learn_client: TestClient, db: ScratchDatabase, upstream: dict[str, Any]
) -> None:
    user_id, headers = bearer_and_user(db, "stats-learner")
    upstream["reply"] = _ok(
        _groups(("fresh", 3, 3, 0, 0), ("mixed", 2, 0, 1, 1), ("done", 2, 0, 0, 2))
    )

    resp = learn_client.get(PATH, headers=headers)

    assert resp.status_code == 200, resp.text
    assert resp.json() == {"groups": {"fresh": "new", "mixed": "learning", "done": "known"}}
    call = upstream["seen"][0]
    assert call["method"] == "GET"
    assert call["url"] == BASE + "/api/v1/courses/pre-algebra/topic-stats"
    with db.connect() as conn:
        assert call["params"] == {"user": get_sub(conn, user_id)}


def test_no_token_is_401(learn_client: TestClient, upstream: dict[str, Any]) -> None:
    assert learn_client.get(PATH).status_code == 401
    assert upstream["seen"] == []


@pytest.mark.parametrize(
    ("reply", "status"),
    [
        (httpx.Response(404, json={}), 404),
        (httpx.Response(401, json={}), 502),
        (httpx.Response(500, json={}), 502),
        (httpx.Response(502, json={}), 502),
        (httpx.Response(504, json={}), 504),
        (httpx.ConnectError("refused"), 504),
        (httpx.ReadTimeout("slow"), 504),
    ],
)
def test_upstream_failures_map_to_status(
    learn_client: TestClient,
    db: ScratchDatabase,
    upstream: dict[str, Any],
    reply: Any,
    status: int,
) -> None:
    _, headers = bearer_and_user(db, "stats-failing")
    upstream["reply"] = reply

    resp = learn_client.get(PATH, headers=headers)

    assert resp.status_code == status, resp.text


def test_upstream_without_groups_is_502(
    learn_client: TestClient, db: ScratchDatabase, upstream: dict[str, Any]
) -> None:
    _, headers = bearer_and_user(db, "stats-shape")
    upstream["reply"] = _ok({"unexpected": True})

    assert learn_client.get(PATH, headers=headers).status_code == 502


def test_group_without_counts_is_502(
    learn_client: TestClient, db: ScratchDatabase, upstream: dict[str, Any]
) -> None:
    _, headers = bearer_and_user(db, "stats-counts")
    upstream["reply"] = _ok({"groups": {"fresh": {"items": {"total": 3}}}})

    assert learn_client.get(PATH, headers=headers).status_code == 502


def test_feature_off_when_base_url_empty(
    client: TestClient, cfg: Config, db: ScratchDatabase, upstream: dict[str, Any]
) -> None:
    client.app.state.cfg = _learn_config(cfg, "")
    _, headers = bearer_and_user(db, "stats-off")

    resp = client.get(PATH, headers=headers)

    assert resp.status_code == 404
    assert resp.json()["detail"] == "feature disabled: learn_api"
    assert upstream["seen"] == []
