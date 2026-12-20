"""The real embedder defaults and the model wrapper, checked with a stub model (no download)."""

from __future__ import annotations

from typing import Any

from kata_core.config import EXAMPLE_PATH, load_config
from kata_core.retrieval.embedder import _ModelEmbedder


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
