"""The image build never copies scripts/ or the stub Ollama server into the container."""

from __future__ import annotations

from pathlib import Path

REPO_ROOT = Path(__file__).parents[2]
DOCKERFILE = REPO_ROOT / "deploy" / "Dockerfile"
DOCKERIGNORE = REPO_ROOT / ".dockerignore"


def _copy_sources(dockerfile_text: str) -> list[str]:
    sources: list[str] = []
    for line in dockerfile_text.splitlines():
        words = line.split()
        if not words or words[0].upper() != "COPY":
            continue
        args = [word for word in words[1:] if not word.startswith("--")]
        sources.extend(args[:-1])
    return sources


def _ignored_paths(dockerignore_text: str) -> set[str]:
    return {
        line.strip().rstrip("/")
        for line in dockerignore_text.splitlines()
        if line.strip() and not line.lstrip().startswith("#")
    }


def _ships_scripts(dockerfile_text: str, dockerignore_text: str) -> bool:
    """True when the build context would put scripts/dev (and so the stub) into the image."""
    ignored = _ignored_paths(dockerignore_text)
    if "scripts" in ignored or "scripts/dev" in ignored:
        return False
    for source in _copy_sources(dockerfile_text):
        path = source.rstrip("/")
        if path in (".", "scripts") or path.startswith("scripts/") or "stub_ollama" in path:
            return True
    return False


def test_deploy_dockerfile_copies_no_scripts_and_no_stub() -> None:
    dockerfile = DOCKERFILE.read_text(encoding="utf-8")
    dockerignore = DOCKERIGNORE.read_text(encoding="utf-8")

    assert "stub_ollama" not in dockerfile
    assert _ships_scripts(dockerfile, dockerignore) is False


def test_deploy_dockerfile_copies_no_dev_client() -> None:
    dockerfile = DOCKERFILE.read_text(encoding="utf-8")
    dockerignore = DOCKERIGNORE.read_text(encoding="utf-8")

    assert "dev_client" not in dockerfile
    assert not any("dev_client" in source for source in _copy_sources(dockerfile))
    assert _ships_scripts(dockerfile, dockerignore) is False


def test_rule_flags_a_copy_of_scripts() -> None:
    assert _ships_scripts("COPY scripts/ /app/scripts/\n", "") is True


def test_rule_flags_a_whole_context_copy_without_an_ignore() -> None:
    assert _ships_scripts("COPY . /app\n", "") is True


def test_rule_passes_a_whole_context_copy_when_scripts_is_ignored() -> None:
    assert _ships_scripts("COPY . /app\n", "scripts/dev\n") is False


def test_rule_ignores_copy_from_another_stage() -> None:
    assert _ships_scripts("COPY --from=deps /opt/venv /opt/venv\n", "") is False
