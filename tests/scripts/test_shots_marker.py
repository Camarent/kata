"""The shots marker: registered in tests/conftest.py, set on the screenshot files of tests/browser.

Collection runs in a child pytest process with HOME in a temp dir, so the check reads what pytest
collects with the -m expression a gate uses, and nothing reaches the real home directory.
"""

from __future__ import annotations

import os
import subprocess
import sys
import tempfile
from collections.abc import Iterator
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
BROWSER_DIR = REPO / "tests" / "browser"
SHOTS_FILE_PREFIX = "test_shots_"
EXCLUDED_FILES = frozenset({"test_shots_helper.py", "test_shots_plan_union.py"})
PANEL_SCAN_FILE = "test_shots_panel_scan.py"
PANEL_FLOW_FILE = "test_panel_flow.py"
COLLECT_TIMEOUT_SECONDS = 300


BLOCKED_SELENIUM_INIT = 'raise ModuleNotFoundError("selenium is blocked for this test", name="selenium")\n'


def _run_pytest(args: list[str], home: Path, extra_path: Path | None = None) -> str:
    """Run pytest in a child process with HOME set to home; return its stdout.

    extra_path, when given, goes first on the child's PYTHONPATH; the parent's environment is not changed.
    """
    env = {**os.environ, "HOME": str(home)}
    if extra_path is not None:
        env["PYTHONPATH"] = os.pathsep.join(
            part for part in (str(extra_path), os.environ.get("PYTHONPATH", "")) if part
        )
    result = subprocess.run(
        [sys.executable, "-m", "pytest", "-p", "no:cacheprovider", *args],
        cwd=REPO,
        env=env,
        capture_output=True,
        text=True,
        check=False,
        timeout=COLLECT_TIMEOUT_SECONDS,
    )
    assert result.returncode == 0, result.stderr[-2000:]
    return result.stdout


def _collected_files(expression: str, home: Path, extra_path: Path | None = None) -> set[str]:
    """File names of the browser tests pytest collects under the -m expression."""
    stdout = _run_pytest(
        ["--collect-only", "-q", "-m", expression, "tests/browser"], home, extra_path
    )
    nodeids = [line for line in stdout.splitlines() if "::" in line]
    return {Path(nodeid.split("::", 1)[0]).name for nodeid in nodeids}


@pytest.fixture(scope="module")
def home() -> Iterator[Path]:
    with tempfile.TemporaryDirectory(prefix="kata-shots-home-") as tmp:
        yield Path(tmp)


@pytest.fixture(scope="module")
def no_selenium_path() -> Iterator[Path]:
    """A directory whose selenium package fails to import, as in a CI python job without the browser extra."""
    with tempfile.TemporaryDirectory(prefix="kata-shots-no-selenium-") as tmp:
        package = Path(tmp) / "selenium"
        package.mkdir()
        (package / "__init__.py").write_text(BLOCKED_SELENIUM_INIT, encoding="utf-8")
        yield Path(tmp)


@pytest.fixture(scope="module")
def shots_files(home: Path) -> set[str]:
    return _collected_files("browser and shots", home)


@pytest.fixture(scope="module")
def not_shots_files(home: Path) -> set[str]:
    return _collected_files("browser and not shots", home)


@pytest.fixture(scope="module")
def shots_files_without_selenium(home: Path, no_selenium_path: Path) -> set[str]:
    return _collected_files("browser and shots", home, no_selenium_path)


@pytest.fixture(scope="module")
def not_shots_files_without_selenium(home: Path, no_selenium_path: Path) -> set[str]:
    return _collected_files("browser and not shots", home, no_selenium_path)


def _shots_file_names() -> set[str]:
    return {path.name for path in BROWSER_DIR.glob(f"{SHOTS_FILE_PREFIX}*.py")}


def test_shots_marker_selects_panel_scan_file(shots_files: set[str]) -> None:
    assert PANEL_SCAN_FILE in shots_files


def test_shots_marker_selects_every_screenshot_file_but_the_excluded_ones(
    shots_files: set[str],
) -> None:
    expected = _shots_file_names() - EXCLUDED_FILES
    assert expected <= shots_files


def test_shots_marker_skips_excluded_files(shots_files: set[str]) -> None:
    assert not (EXCLUDED_FILES & shots_files)


def test_not_shots_selects_panel_flow_and_helper_checks(not_shots_files: set[str]) -> None:
    assert PANEL_FLOW_FILE in not_shots_files
    assert "test_shots_helper.py" in not_shots_files


def test_not_shots_selects_no_screenshot_case(not_shots_files: set[str]) -> None:
    assert (_shots_file_names() - EXCLUDED_FILES) & not_shots_files == set()


def test_without_selenium_shots_marker_selects_every_screenshot_file_but_the_excluded_ones(
    shots_files_without_selenium: set[str],
) -> None:
    assert PANEL_SCAN_FILE in shots_files_without_selenium
    assert _shots_file_names() - EXCLUDED_FILES <= shots_files_without_selenium
    assert not (EXCLUDED_FILES & shots_files_without_selenium)


def test_without_selenium_not_shots_selects_panel_flow_and_helper_checks(
    not_shots_files_without_selenium: set[str],
) -> None:
    assert PANEL_FLOW_FILE in not_shots_files_without_selenium
    assert "test_shots_helper.py" in not_shots_files_without_selenium


def test_shots_marker_is_registered(home: Path) -> None:
    stdout = _run_pytest(["--markers"], home)
    assert any(line.startswith("@pytest.mark.shots:") for line in stdout.splitlines())
