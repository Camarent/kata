"""The real embedder defaults and the model wrapper, checked with a stub model (no download)."""

from __future__ import annotations

import sys
import types
from typing import Any

import pytest
from kata_core.config import EXAMPLE_PATH, Config, ConfigError, load_config
from kata_core.retrieval.embedder import _ModelEmbedder, load_embedder, load_match_embedder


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


def _install_stub_sentence_transformers(
    monkeypatch: pytest.MonkeyPatch,
) -> list[tuple[str, dict[str, str]]]:
    calls: list[tuple[str, dict[str, str]]] = []

    def sentence_transformer(model_id: str, **kwargs: str) -> StubModel:
        calls.append((model_id, kwargs))
        return StubModel(3)

    stub = types.ModuleType("sentence_transformers")
    setattr(stub, "SentenceTransformer", sentence_transformer)
    monkeypatch.setitem(sys.modules, "sentence_transformers", stub)
    return calls


def test_load_embedder_passes_the_pinned_revision_only_when_set(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls = _install_stub_sentence_transformers(monkeypatch)

    embedder = load_embedder(_model_config("abc123"))

    assert calls == [("stub-model", {"revision": "abc123"})]
    assert embedder.name == "model:stub-model"


@pytest.mark.parametrize(
    "revision",
    [
        pytest.param("", id="empty-revision-is-rejected"),
        pytest.param(None, id="missing-revision-is-rejected"),
    ],
)
def test_load_embedder_rejects_model_without_pinned_revision(
    monkeypatch: pytest.MonkeyPatch, revision: str | None
) -> None:
    calls = _install_stub_sentence_transformers(monkeypatch)

    with pytest.raises(ConfigError, match="retrieval.revision"):
        load_embedder(_model_config(revision))

    assert calls == []


def test_load_embedder_fake_embedder_loads_with_empty_revision() -> None:
    cfg = Config(sections={"retrieval": {"embedder": "fake", "dimensions": 8, "revision": ""}})

    embedder = load_embedder(cfg)

    assert embedder.name == "fake:8"
    assert embedder.dimensions == 8


def _match_config(
    *, revision: str = "rev-1", prefix: str = "query: ", dimensions: int = 3
) -> Config:
    return Config(
        sections={
            "retrieval": {"dimensions": dimensions},
            "scan": {
                "match_embedder": "model",
                "match_embedder_model": "stub-model",
                "match_embedder_revision": revision,
                "match_embedder_prefix": prefix,
            },
        }
    )


def test_match_embedder_reads_the_scan_keys(monkeypatch: pytest.MonkeyPatch) -> None:
    calls = _install_stub_sentence_transformers(monkeypatch)

    embedder = load_match_embedder(_match_config())

    assert calls == [("stub-model", {"revision": "rev-1"})]
    assert embedder.name == "model:stub-model"
    assert embedder.dimensions == 3


def test_match_embedder_puts_the_prefix_before_each_text(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: list[list[str]] = []

    class RecordingModel(StubModel):
        def encode(self, texts: list[str]) -> list[list[float]]:
            seen.append(list(texts))
            return super().encode(texts)

    stub = types.ModuleType("sentence_transformers")
    setattr(stub, "SentenceTransformer", lambda model_id, **kwargs: RecordingModel(3))
    monkeypatch.setitem(sys.modules, "sentence_transformers", stub)

    load_match_embedder(_match_config(prefix="query: ")).embed(["ab", "cd"])

    assert seen == [["query: ab", "query: cd"]]


def test_match_embedder_refuses_an_empty_revision(monkeypatch: pytest.MonkeyPatch) -> None:
    calls = _install_stub_sentence_transformers(monkeypatch)

    with pytest.raises(ConfigError, match="scan.match_embedder_revision"):
        load_match_embedder(_match_config(revision=""))

    assert calls == []


def test_match_embedder_refuses_a_model_of_another_width(monkeypatch: pytest.MonkeyPatch) -> None:
    _install_stub_sentence_transformers(monkeypatch)

    with pytest.raises(ConfigError, match="retrieval.dimensions is 4"):
        load_match_embedder(_match_config(dimensions=4))
