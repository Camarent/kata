"""Sampling temperature per task class: config check, request body per provider, router pass-through. No network."""

from __future__ import annotations

import json
from pathlib import Path

import httpx
import pytest
from kata_core.config import EXAMPLE_PATH, Config, ConfigError, load_config
from kata_worker.providers.anthropic import AnthropicProvider
from kata_worker.providers.base import Completion
from kata_worker.providers.local import LocalProvider
from kata_worker.providers.openai import OpenAIProvider
from kata_worker.providers.policy import Policy
from kata_worker.providers.router import Router

SYSTEM = "you are terse"
USER = "classify this"
OPENAI_BASE_URL = "https://cloud.example.test"
OPENAI_MODEL = "gpt-test-model"
OPENAI_KEY_ENV = "KATA_OPENAI_API_KEY"
ANTHROPIC_KEY_ENV = "KATA_ANTHROPIC_API_KEY"
TOKEN = "test-token"
TEMPERATURE_LINE = "tag = 0.0"


def _example() -> Config:
    return load_config(EXAMPLE_PATH, env={})


def _recording_transport(
    bodies: list[dict[str, object]], reply: dict[str, object]
) -> httpx.MockTransport:
    def handler(request: httpx.Request) -> httpx.Response:
        bodies.append(json.loads(request.content))
        return httpx.Response(200, json=reply)

    return httpx.MockTransport(handler)


def _chat_reply(text: str = "label") -> dict[str, object]:
    return {"choices": [{"message": {"content": text}, "finish_reason": "stop"}]}


def _messages_reply(text: str = "label") -> dict[str, object]:
    return {"content": [{"type": "text", "text": text}]}


def test_local_sends_temperature_in_request_body() -> None:
    bodies: list[dict[str, object]] = []
    provider = LocalProvider(_example(), transport=_recording_transport(bodies, _chat_reply()))

    provider.complete(SYSTEM, USER, temperature=0.0)

    assert bodies[0]["temperature"] == 0.0


def test_local_sends_no_temperature_field_when_unset() -> None:
    bodies: list[dict[str, object]] = []
    provider = LocalProvider(_example(), transport=_recording_transport(bodies, _chat_reply()))

    provider.complete(SYSTEM, USER)

    assert "temperature" not in bodies[0]


def test_openai_sends_temperature_in_request_body() -> None:
    bodies: list[dict[str, object]] = []
    base = _example()
    section = {
        **base.sections["provider_openai"],
        "base_url": OPENAI_BASE_URL,
        "model_name": OPENAI_MODEL,
    }
    config = Config(sections={**base.sections, "provider_openai": section})
    provider = OpenAIProvider(
        config,
        {OPENAI_KEY_ENV: TOKEN},
        transport=_recording_transport(bodies, _chat_reply()),
    )

    provider.complete(SYSTEM, USER, temperature=0.0)

    assert bodies[0]["temperature"] == 0.0


def test_anthropic_sends_temperature_in_request_body() -> None:
    bodies: list[dict[str, object]] = []
    provider = AnthropicProvider(
        _example(),
        {ANTHROPIC_KEY_ENV: TOKEN},
        transport=_recording_transport(bodies, _messages_reply()),
    )

    provider.complete(SYSTEM, USER, temperature=0.0)

    assert bodies[0]["temperature"] == 0.0


class _RecordingProvider:
    """A provider that records the temperature each complete() call received."""

    name = "local"
    is_cloud = False
    vision = False
    model_name = "kata-l"

    def __init__(self) -> None:
        self.temperatures: list[object] = []

    def complete(self, system: str, user: str, temperature: float | None = None) -> str:
        self.temperatures.append(temperature)
        return "label"


def _router(provider: _RecordingProvider) -> Router:
    policy = Policy.from_config(_example(), {})
    chains = {"scan_classify": ("local",), "explain": ("local",)}
    return Router(
        chains, {"local": provider}, policy, [].append, temperatures={"scan_classify": 0.0}
    )


def test_router_passes_class_temperature_and_omits_it_for_unset_class() -> None:
    provider = _RecordingProvider()
    router = _router(provider)

    router.route("scan_classify", SYSTEM, USER)
    router.route("explain", SYSTEM, USER)

    assert provider.temperatures == [0.0, None]


def test_example_sets_zero_for_classification_and_extraction() -> None:
    temperature = _example().sections["temperature"]

    assert temperature["scan_classify"] == 0.0
    assert temperature["scan_extract"] == 0.0
    assert temperature["tag"] == 0.0
    assert temperature["explain"] == ""


@pytest.mark.parametrize("literal", ["0", "2", "1.5"], ids=["lower_bound", "upper_bound", "middle"])
def test_config_accepts_numbers_in_range(tmp_path: Path, literal: str) -> None:
    path = _write_config(tmp_path, literal)

    value = load_config(path, env={}).sections["temperature"]["tag"]

    assert value == float(literal)


@pytest.mark.parametrize(
    "literal",
    ["3.0", "-0.5", "true", '"hot"'],
    ids=["above_max", "below_min", "boolean", "string"],
)
def test_config_rejects_temperature_outside_range_or_not_a_number(
    tmp_path: Path, literal: str
) -> None:
    path = _write_config(tmp_path, literal)

    with pytest.raises(ConfigError, match=r"temperature\.tag"):
        load_config(path, env={})


def test_env_override_casts_temperature_to_number_for_blank_default_class() -> None:
    # explain defaults to "" in the example; the env value must still arrive as a number.
    env = {"KATA_TEMPERATURE_EXPLAIN": "0.7"}

    assert load_config(EXAMPLE_PATH, env=env).sections["temperature"]["explain"] == 0.7


def test_env_override_blank_keeps_temperature_unset() -> None:
    # tag defaults to 0.0; a blank env value means "send no temperature", not a cast error.
    env = {"KATA_TEMPERATURE_TAG": ""}

    assert load_config(EXAMPLE_PATH, env=env).sections["temperature"]["tag"] == ""


@pytest.mark.parametrize("raw", ["hot", "3.0"], ids=["not_a_number", "above_max"])
def test_env_override_rejects_bad_temperature(raw: str) -> None:
    with pytest.raises(ConfigError, match=r"temperature\.explain|KATA_TEMPERATURE_EXPLAIN"):
        load_config(EXAMPLE_PATH, env={"KATA_TEMPERATURE_EXPLAIN": raw})


class _RecordingVisionProvider(_RecordingProvider):
    """A vision provider that records the temperature each complete_vision() call received."""

    vision = True

    def __init__(self) -> None:
        super().__init__()
        self.vision_temperatures: list[object] = []

    def complete_vision(
        self,
        system: str,
        user: str,
        images: object,
        temperature: float | None = None,
    ) -> Completion:
        self.vision_temperatures.append(temperature)
        return Completion(text="label", usage=None)


def test_router_vision_passes_class_temperature() -> None:
    provider = _RecordingVisionProvider()
    policy = Policy.from_config(_example(), {})
    router = Router(
        {"scan_classify": ("local",)},
        {"local": provider},
        policy,
        [].append,
        temperatures={"scan_classify": 0.5},
    )

    routed = router.route_vision("scan_classify", SYSTEM, USER, [("image/png", b"x")])
    assert routed.reply == "label"
    assert provider.vision_temperatures == [0.5]


def _write_config(tmp_path: Path, literal: str) -> Path:
    """The example config with the tag temperature replaced by `literal` (a TOML value)."""
    text = EXAMPLE_PATH.read_text(encoding="utf-8")
    assert text.count(TEMPERATURE_LINE) == 1
    path = tmp_path / "kata.toml"
    path.write_text(text.replace(TEMPERATURE_LINE, f"tag = {literal}", 1), encoding="utf-8")
    return path
