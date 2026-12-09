"""Relay contract v2: the neutral request an add-on or worker sends, and the neutral result it returns.

Neutral models name no provider, model or URL: the engine that answers (`local` or `cloud`) picks
its own model and endpoint. `NeutralRequest` forbids extra keys, so a `model` or `url` key is refused.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

Target = Literal["local", "cloud"]


class NeutralImage(BaseModel):
    """One image attached to a request: its media type and its base64 data."""

    model_config = ConfigDict(extra="forbid")

    media_type: str
    data: str


class NeutralRequest(BaseModel):
    """A chat request for one engine. Contains no model, provider or URL field."""

    model_config = ConfigDict(extra="forbid")

    v: Literal[2]
    target: Target
    task_class: str
    system: str
    user: str
    images: list[NeutralImage] = Field(default_factory=list)
    temperature: float | None = None
    max_tokens: int = Field(gt=0)


class NeutralUsage(BaseModel):
    """Token counts the engine reported for a result. Advisory only."""

    model_config = ConfigDict(extra="forbid")

    input_tokens: int = Field(ge=0)
    output_tokens: int = Field(ge=0)
    model: str = Field(max_length=100)


class NeutralResult(BaseModel):
    """The answer to a `NeutralRequest`: the engine that answered, its text and optional usage."""

    model_config = ConfigDict(extra="forbid")

    v: Literal[2]
    engine: Target
    text: str
    usage: NeutralUsage | None = None
