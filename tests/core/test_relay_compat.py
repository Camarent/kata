"""Compat for old add-ons: the bodies a contract v2 request renders to, the raw answers they post back,
and a route round trip of an old poll and raw answer against a real migrated Postgres."""

from __future__ import annotations

import json
from typing import Any

import pytest
from fastapi.testclient import TestClient
from kata_core.config import Config
from kata_core.relay.compat import (
    COMPAT_CLOUD_MODEL,
    normalise_answer,
    render_chat_body,
    render_messages_body,
)
from kata_core.relay.contract import (
    NeutralImage,
    NeutralRequest,
    NeutralResult,
    NeutralUsage,
)
from support.oidc import FAKE_PREFIX, bearer_and_user
from support.scratch_db import ScratchDatabase


def _request(**overrides: Any) -> NeutralRequest:
    fields: dict[str, Any] = {
        "v": 2,
        "target": "local",
        "task_class": "tag",
        "system": "be brief",
        "user": "hello",
        "max_tokens": 64,
    }
    fields.update(overrides)
    return NeutralRequest(**fields)


def _worker(cfg: Config) -> dict[str, str]:
    prefix = cfg.get("oidc", "machine_sub_prefix")
    return {"Authorization": f"Bearer {FAKE_PREFIX}{prefix}worker"}


def test_chat_body_matches_the_old_worker_shape() -> None:
    body = json.loads(render_chat_body(_request(temperature=0.2)))

    assert body == {
        "messages": [
            {"role": "system", "content": "be brief"},
            {"role": "user", "content": "hello"},
        ],
        "max_tokens": 64,
        "temperature": 0.2,
    }


def test_chat_body_has_no_temperature_when_unset() -> None:
    body = json.loads(render_chat_body(_request()))

    assert "temperature" not in body
    assert "model" not in body


def test_messages_body_puts_images_before_the_text() -> None:
    image = NeutralImage(media_type="image/png", data="aGk=")
    body = json.loads(render_messages_body(_request(target="cloud", images=[image])))

    assert body == {
        "model": COMPAT_CLOUD_MODEL,
        "max_tokens": 64,
        "system": "be brief",
        "messages": [
            {
                "role": "user",
                "content": [
                    {
                        "type": "image",
                        "source": {"type": "base64", "media_type": "image/png", "data": "aGk="},
                    },
                    {"type": "text", "text": "hello"},
                ],
            }
        ],
    }


def test_messages_body_without_images_sends_the_text_as_content() -> None:
    body = json.loads(render_messages_body(_request(target="cloud", temperature=0.0)))

    assert body["messages"] == [{"role": "user", "content": "hello"}]
    assert body["temperature"] == 0.0


def test_old_openai_answer_becomes_local_text() -> None:
    raw = json.dumps({"choices": [{"message": {"role": "assistant", "content": "hi there"}}]})

    assert normalise_answer("relay.chat", raw) == NeutralResult(
        v=2, engine="local", text="hi there"
    )


def test_old_openai_empty_content_gives_empty_text() -> None:
    raw = json.dumps({"choices": [{"message": {"role": "assistant", "content": ""}}]})

    assert normalise_answer("relay.chat", raw).text == ""


def test_old_anthropic_answer_becomes_cloud_text_with_usage() -> None:
    raw = json.dumps(
        {
            "model": "claude-haiku-5-5",
            "content": [
                {"type": "text", "text": "Hel"},
                {"type": "image", "source": {}},
                {"type": "text", "text": "lo"},
            ],
            "usage": {"input_tokens": 12, "output_tokens": 3},
        }
    )

    assert normalise_answer("relay.cloud", raw) == NeutralResult(
        v=2,
        engine="cloud",
        text="Hello",
        usage=NeutralUsage(input_tokens=12, output_tokens=3, model="claude-haiku-5-5"),
    )


@pytest.mark.parametrize(
    ("kind", "engine"),
    [("relay.chat", "local"), ("relay.cloud", "cloud")],
    ids=["chat", "cloud"],
)
def test_raw_non_json_answer_is_the_text_without_usage(kind: str, engine: str) -> None:
    assert normalise_answer(kind, "plain words") == NeutralResult(
        v=2, engine=engine, text="plain words", usage=None
    )


def test_old_poll_and_raw_answer_round_trip_to_neutral_output(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    request = _request()
    queued = client.post(
        "/relay/calls",
        json={"user_id": ana_id, "request": request.model_dump(mode="json"), "target": "local"},
        headers=_worker(cfg),
    )
    job_id = queued.json()["id"]

    polled = client.get("/relay/next", headers=ana).json()
    raw = json.dumps({"choices": [{"message": {"role": "assistant", "content": "reply"}}]})
    answered = client.post(
        f"/relay/{job_id}/result",
        json={"answer": raw},
        headers=ana,
        params={"lease_expires_at": polled["lease_expires_at"]},
    )
    status = client.get(f"/relay/calls/{job_id}", params={"user_id": ana_id}, headers=_worker(cfg))

    assert json.loads(polled["request"]) == json.loads(render_chat_body(request))
    assert answered.status_code == 204
    assert status.json()["output"]["text"] == "reply"
    assert status.json()["output"]["engine"] == "local"


def test_old_anthropic_answer_on_a_cloud_call_records_one_usage_row(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    ana_id, ana = bearer_and_user(db, "ana")
    queued = client.post(
        "/relay/calls",
        json={"user_id": ana_id, "request": "hello", "kind": "relay.cloud"},
        headers=_worker(cfg),
    )
    job_id = queued.json()["id"]

    polled = client.get("/relay/next", params={"kind": "relay.cloud"}, headers=ana).json()
    raw = json.dumps(
        {
            "model": "claude-haiku-5-5",
            "content": [{"type": "text", "text": "reply"}],
            "usage": {"input_tokens": 12, "output_tokens": 3},
        }
    )
    answered = client.post(
        f"/relay/{job_id}/result",
        json={"answer": raw},
        headers=ana,
        params={"lease_expires_at": polled["lease_expires_at"]},
    )
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT model, input_tokens, output_tokens, calls FROM usage_addon_daily"
            " WHERE user_id = %s",
            (ana_id,),
        ).fetchall()

    assert answered.status_code == 204
    assert rows == [("claude-haiku-5-5", 12, 3, 1)]
