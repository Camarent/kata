"""The real embedder defaults and the model wrapper, checked with a stub model (no download)."""

from __future__ import annotations

import sys
import types
from typing import Any

import pytest
from kata_core.config import EXAMPLE_PATH, Config, load_config
from kata_core.retrieval.embedder import _ModelEmbedder, load_embedder


class StubModel:
    """Stands in for a sentence_transformers model: fixed width, no network."""

    def __init__(self, width: int) -> None:
        self._width = width

    def get_sentence_embedding_dimension(self) -> int:
        return self._width

    def encode(self, texts: list[str]) -> list[list[float]]:
        return [[float(len(text))] * self._width for text in texts]


def test_example_config_defaults_to_multilingual_model_at_384_dimensions() -> None:
    cfg = load_config(EXAMPLE_PATH, env={})
    assert cfg.get("retrieval", "model_name") == "intfloat/multilingual-e5-small"
    assert int(cfg.get("retrieval", "dimensions")) == 384


def test_model_embedder_name_carries_the_model_id() -> None:
    dims = int(load_config(EXAMPLE_PATH, env={}).get("retrieval", "dimensions"))
    embedder: Any = _ModelEmbedder(StubModel(dims), "stub-model")
    assert embedder.name == "model:stub-model"
    assert embedder.dimensions == dims


def test_model_embedder_returns_one_float_vector_per_text() -> None:
    embedder = _ModelEmbedder(StubModel(3), "stub-model")
    vectors = embedder.embed(["ab", "abcd"])
    assert vectors == [[2.0, 2.0, 2.0], [4.0, 4.0, 4.0]]


def _model_config(revision: str | None) -> Config:
    retrieval: dict[str, Any] = {"embedder": "model", "model_name": "stub-model", "dimensions": 3}
    if revision is not None:
        retrieval["revision"] = revision
    return Config(sections={"retrieval": retrieval})


@pytest.mark.parametrize(
    ("revision", "expected_kwargs"),
    [
        pytest.param("abc123", {"revision": "abc123"}, id="pinned-revision-is-passed"),
        pytest.param("", {}, id="empty-revision-is-omitted"),
        pytest.param(None, {}, id="missing-revision-is-omitted"),
    ],
)
def test_load_embedder_passes_the_pinned_revision_only_when_set(
    monkeypatch: pytest.MonkeyPatch, revision: str | None, expected_kwargs: dict[str, str]
) -> None:
    calls: list[tuple[str, dict[str, str]]] = []

    def sentence_transformer(model_id: str, **kwargs: str) -> StubModel:
        calls.append((model_id, kwargs))
        return StubModel(3)

    stub = types.ModuleType("sentence_transformers")
    setattr(stub, "SentenceTransformer", sentence_transformer)
    monkeypatch.setitem(sys.modules, "sentence_transformers", stub)

    embedder = load_embedder(_model_config(revision))

    assert calls == [("stub-model", expected_kwargs)]
    assert embedder.name == "model:stub-model"
