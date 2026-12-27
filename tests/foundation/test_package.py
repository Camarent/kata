import re
import tomllib
from pathlib import Path

import kata_core
from starlette import testclient

ROOT = Path(__file__).resolve().parents[2]
SEMVER = r"\d+\.\d+\.\d+"  # the version moves with every release; tests/scripts checks that the files agree
# A pinned dependency: name, optional extras, exact version. Dependabot bumps the version, so the
# test checks the form and the names, not the version numbers.
PINNED_DEP = re.compile(
    rf"(?P<name>[A-Za-z0-9_.-]+)(?P<extras>\[[A-Za-z0-9_,.-]+\])?==(?P<version>{SEMVER})"
)
DEP_NAMES = ["fastapi", "psycopg", "httpx", "uvicorn", "PyJWT", "sentence-transformers", "torch"]
DEP_EXTRAS = {"psycopg": "[binary]", "PyJWT": "[crypto]"}


def _pyproject() -> dict:
    with (ROOT / "pyproject.toml").open("rb") as fh:
        return tomllib.load(fh)


def test_project_metadata() -> None:
    project = _pyproject()["project"]
    assert project["name"] == "kata"
    assert re.fullmatch(SEMVER, project["version"])
    assert project["requires-python"] == ">=3.11"
    matches = []
    for dep in project["dependencies"]:
        match = PINNED_DEP.fullmatch(dep)
        assert match is not None, f"dependency must be pinned with ==: {dep}"
        matches.append(match)
    assert [m.group("name") for m in matches] == DEP_NAMES
    extras = {m.group("name"): m.group("extras") or "" for m in matches}
    assert extras == {name: DEP_EXTRAS.get(name, "") for name in DEP_NAMES}


def test_torch_resolves_from_the_cpu_index() -> None:
    uv = _pyproject()["tool"]["uv"]
    assert uv["sources"]["torch"] == {"index": "pytorch-cpu"}
    indexes = {i["name"]: i for i in uv["index"]}
    assert indexes["pytorch-cpu"]["url"].endswith("/whl/cpu")


def test_tool_sections_present() -> None:
    tool = _pyproject()["tool"]
    assert "ruff" in tool
    assert tool["mypy"]["strict"] is True
    pytest_cfg = tool["pytest"]["ini_options"]
    assert pytest_cfg["testpaths"] == ["tests"]
    # The repo root comes first so tests.* imports resolve (pyproject pythonpath, see git log acfaa0f3).
    assert pytest_cfg["pythonpath"] == [".", "core", "reader"]


def test_version_exposed() -> None:
    assert re.fullmatch(SEMVER, kata_core.__version__)


def test_test_client_uses_httpx2() -> None:
    # Starlette's test client warns (StarletteDeprecationWarning) when it runs on plain httpx.
    assert testclient.httpx.__name__ == "httpx2"


def test_dev_group_pins_httpx2() -> None:
    dev = _pyproject()["dependency-groups"]["dev"]
    assert [dep for dep in dev if dep.startswith("httpx2")] == ["httpx2==2.18.1"]


def test_real_dojo_marker_removed() -> None:
    markers = _pyproject()["tool"]["pytest"]["ini_options"]["markers"]
    assert not any(marker.startswith("real_dojo:") for marker in markers)
