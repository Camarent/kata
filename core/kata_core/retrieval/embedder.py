"""Embedders: text in, fixed-size vectors out.

FakeEmbedder is the offline default: deterministic, no network, no model. The "model" choice
loads sentence_transformers lazily, so the package is needed only when that choice is made.
"""

from __future__ import annotations

import hashlib
import importlib
import math
import re
from typing import Any, Protocol

from kata_core.config import Config, ConfigError

_TOKEN = re.compile(r"\w+")


class Embedder(Protocol):
    """Maps each text to a vector of `dimensions` floats. `name` identifies the model: vectors
    from embedders with different names are never compared."""

    name: str
    dimensions: int

    def embed(self, texts: list[str]) -> list[list[float]]: ...


class FakeEmbedder:
    """Deterministic vectors from hashed word buckets, L2-normalised; equal texts give equal vectors."""

    def __init__(self, dimensions: int) -> None:
        if dimensions < 1:
            raise ValueError(f"dimensions must be at least 1, got {dimensions}")
        self.dimensions = dimensions
        self.name = f"fake:{dimensions}"

    def embed(self, texts: list[str]) -> list[list[float]]:
        return [self._vector(text) for text in texts]

    def _vector(self, text: str) -> list[float]:
        vec = [0.0] * self.dimensions
        for token in _TOKEN.findall(text.lower()):
            digest = hashlib.sha256(token.encode("utf-8")).digest()
            bucket = int.from_bytes(digest[:8], "big") % self.dimensions
            vec[bucket] += 1.0 if digest[8] & 1 else -1.0
        norm = math.sqrt(sum(x * x for x in vec))
        if norm == 0.0:
            return vec
        return [x / norm for x in vec]


class _ModelEmbedder:
    """Wraps a sentence_transformers model; built only by load_embedder and load_match_embedder.

    `prefix` is put before each text before it is encoded.
    """

    def __init__(self, model: Any, model_id: str, prefix: str = "") -> None:
        self._model = model
        self._prefix = prefix
        self.name = f"model:{model_id}"
        self.dimensions = int(model.get_sentence_embedding_dimension())

    def embed(self, texts: list[str]) -> list[list[float]]:
        vectors = self._model.encode([self._prefix + text for text in texts])
        return [[float(x) for x in vector] for vector in vectors]


def cosine(a: list[float], b: list[float]) -> float:
    """Cosine similarity of two equal-length vectors; 0.0 when either is the zero vector."""
    if len(a) != len(b):
        raise ValueError(f"vectors differ in length: {len(a)} and {len(b)}")
    dot = sum(x * y for x, y in zip(a, b, strict=True))
    norm_a = math.sqrt(sum(x * x for x in a))
    norm_b = math.sqrt(sum(y * y for y in b))
    if norm_a == 0.0 or norm_b == 0.0:
        return 0.0
    return dot / (norm_a * norm_b)


def revision_setting(cfg: Config) -> str:
    """Return retrieval.revision, or "" when empty or missing (the model's default revision)."""
    try:
        return str(cfg.get("retrieval", "revision"))
    except ConfigError:
        return ""


def _require_revision(revision: str, kind_key: str, revision_key: str) -> None:
    """Raise ConfigError unless `revision` is set: an empty value would load an unpinned model.

    The key names are for the message only.
    """
    if not revision:
        raise ConfigError(
            f"{revision_key} must be set to a pinned model revision when "
            f"{kind_key} = 'model'; an empty or missing value would load an unpinned model"
        )


def _sentence_transformers(kind_key: str) -> Any:
    """Return the sentence_transformers module; RuntimeError when it is not installed. `kind_key` is for the message."""
    try:
        return importlib.import_module("sentence_transformers")
    except ImportError as exc:
        raise RuntimeError(
            f"{kind_key} = 'model' needs the sentence_transformers package, which is not installed"
        ) from exc


def load_embedder(cfg: Config) -> Embedder:
    """Build the embedder named by retrieval.embedder: 'fake' or 'model'."""
    kind = cfg.get("retrieval", "embedder")
    if kind == "fake":
        return FakeEmbedder(int(cfg.get("retrieval", "dimensions")))
    if kind == "model":
        revision = revision_setting(cfg)
        _require_revision(revision, "retrieval.embedder", "retrieval.revision")
        st = _sentence_transformers("retrieval.embedder")
        model_id = str(cfg.get("retrieval", "model_name"))
        return _ModelEmbedder(st.SentenceTransformer(model_id, revision=revision), model_id)
    raise ValueError(f"retrieval.embedder must be 'fake' or 'model', got {kind!r}")


def load_match_embedder(cfg: Config) -> Embedder:
    """Build the scan.match embedder from the [scan] match_embedder keys: 'fake' or 'model'.

    'fake' is a FakeEmbedder at retrieval.dimensions. 'model' loads scan.match_embedder_model at the
    pinned scan.match_embedder_revision, puts scan.match_embedder_prefix before each text, and raises
    ConfigError when the model's width is not retrieval.dimensions.
    """
    kind = cfg.get("scan", "match_embedder")
    dimensions = int(cfg.get("retrieval", "dimensions"))
    if kind == "fake":
        return FakeEmbedder(dimensions)
    if kind == "model":
        revision = str(cfg.get("scan", "match_embedder_revision"))
        _require_revision(revision, "scan.match_embedder", "scan.match_embedder_revision")
        st = _sentence_transformers("scan.match_embedder")
        model_id = str(cfg.get("scan", "match_embedder_model"))
        prefix = str(cfg.get("scan", "match_embedder_prefix"))
        embedder = _ModelEmbedder(
            st.SentenceTransformer(model_id, revision=revision), model_id, prefix
        )
        if embedder.dimensions != dimensions:
            raise ConfigError(
                f"scan.match_embedder_model {model_id!r} has {embedder.dimensions} dimensions, "
                f"but retrieval.dimensions is {dimensions}"
            )
        return embedder
    raise ValueError(f"scan.match_embedder must be 'fake' or 'model', got {kind!r}")
