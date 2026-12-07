import re
import tomllib
from pathlib import Path

import pytest

import kata_core

ROOT = Path(__file__).resolve().parents[2]
UV_VENV_PYTHON = re.compile(r"uv venv[^\n]*--python (\d+\.\d+)")
IMAGE_MINOR = re.compile(r"^PY_BASE_IMAGE=python:(\d+\.\d+)-", re.MULTILINE)
GATE_FILES = ["scripts/dev/check-all.sh", ".github/workflows/ci.yml"]


def _image_minor() -> str:
    text = (ROOT / "deploy" / "versions.env").read_text(encoding="utf-8")
    match = IMAGE_MINOR.search(text)
    assert match, "deploy/versions.env has no PY_BASE_IMAGE=python:<minor>- line"
    return match.group(1)


@pytest.mark.parametrize("rel_path", GATE_FILES, ids=GATE_FILES)
def test_gate_venv_python_matches_image_minor(rel_path: str) -> None:
    text = (ROOT / rel_path).read_text(encoding="utf-8")
    match = UV_VENV_PYTHON.search(text)
    assert match, f"{rel_path} has no 'uv venv ... --python <minor>' call"
    assert match.group(1) == _image_minor()


def test_pyproject_still_parses() -> None:
    # Keeps the import of tomllib and kata_core in use alongside the pin checks.
    with (ROOT / "pyproject.toml").open("rb") as fh:
        assert "project" in tomllib.load(fh)
    assert kata_core.__version__
