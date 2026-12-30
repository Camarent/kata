"""The image carries the pinned embedding model; files only, nothing is built or downloaded."""

from __future__ import annotations

import re
import tomllib
from pathlib import Path

REPO_ROOT = Path(__file__).parents[2]
VERSIONS = REPO_ROOT / "deploy" / "versions.env"
DOCKERFILE = REPO_ROOT / "deploy" / "Dockerfile"
LARGE_ENV = REPO_ROOT / "deploy" / "env" / "large.env"
EXAMPLE_TOML = REPO_ROOT / "config" / "kata.example.toml"
HOST_TOML = REPO_ROOT / "deploy" / "kata.host.toml"


def _env_values(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        if line.strip() and not line.lstrip().startswith("#") and "=" in line:
            key, _, value = line.partition("=")
            values[key.strip()] = value.strip()
    return values


def _toml(path: Path) -> dict:
    return tomllib.loads(path.read_text(encoding="utf-8"))


def _runtime_stage() -> str:
    text = DOCKERFILE.read_text(encoding="utf-8")
    start = text.index("FROM base AS runtime")
    return text[start:]


def test_versions_env_and_config_name_the_same_model_and_revision():
    versions = _env_values(VERSIONS)
    model_id = versions["EMBED_MODEL_ID"]
    revision = versions["EMBED_MODEL_REVISION"]

    assert model_id == "intfloat/multilingual-e5-small"
    assert re.fullmatch(r"[0-9a-f]{40}", revision), revision
    for path in (EXAMPLE_TOML, HOST_TOML):
        scan = _toml(path)["scan"]
        assert scan["match_embedder_model"] == model_id, path
        assert scan["match_embedder_revision"] == revision, path


def test_runtime_stage_is_offline_and_has_the_model():
    model_stage = DOCKERFILE.read_text(encoding="utf-8").split("FROM base AS runtime")[0]
    runtime = _runtime_stage()

    assert "FROM base AS model" in model_stage
    assert "snapshot_download(" in model_stage
    assert "'*.safetensors'" in model_stage
    for forbidden in ("*.bin", "*.pt", "*.pkl", "*.onnx", "*.xml"):
        assert forbidden not in model_stage, forbidden
    assert "COPY --from=model /opt/hf /opt/hf" in runtime
    assert "chmod -R a=rX /opt/hf" in runtime
    assert "HF_HOME=/opt/hf" in runtime
    assert "HF_HUB_OFFLINE=1" in runtime


def test_host_config_keeps_the_fake_embedder():
    host = _toml(HOST_TOML)

    assert host["retrieval"]["embedder"] == "fake"
    assert host["scan"]["match_embedder"] == "fake"


def test_large_profile_comment_matches_its_sum():
    lines = LARGE_ENV.read_text(encoding="utf-8").splitlines()
    memory_comment = next(line for line in lines if line.startswith("# Memory:"))
    values = _env_values(LARGE_ENV)
    limits = [int(v.removesuffix("m")) for k, v in values.items() if k.startswith("KATA_MEM_")]

    assert values["KATA_MEM_WORKER"] == "1536m"
    match = re.search(r"= (\d+)m", memory_comment)
    assert match is not None, memory_comment
    assert int(match.group(1)) == sum(limits)
