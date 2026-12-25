"""tests/browser/failure_artifacts.py: artifacts of a failed browser case, with a stub driver (no browser)."""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest

MODULE_PATH = Path(__file__).parents[1] / "browser" / "failure_artifacts.py"
PNG_BYTES = b"\x89PNG\r\n\x1a\nfake"
PAGE_SOURCE = "<html><body>page</body></html>"
CONSOLE_ENTRIES = [{"level": "SEVERE", "message": "boom", "source": "console-api"}]


def _load_module() -> ModuleType:
    spec = importlib.util.spec_from_file_location("failure_artifacts", MODULE_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


failure_artifacts = _load_module()


class StubDriver:
    """A driver that answers the three queries the artifacts need."""

    def get_screenshot_as_png(self) -> bytes:
        return PNG_BYTES

    @property
    def page_source(self) -> str:
        return PAGE_SOURCE

    def get_log(self, log_type: str) -> list[dict[str, str]]:
        assert log_type == "browser"
        return CONSOLE_ENTRIES


class DeadDriver:
    """A browser that died: every query raises, as a closed selenium session does."""

    def get_screenshot_as_png(self) -> bytes:
        raise ConnectionRefusedError("browser gone")

    @property
    def page_source(self) -> str:
        raise ConnectionRefusedError("browser gone")

    def get_log(self, log_type: str) -> list[dict[str, str]]:
        raise ConnectionRefusedError("browser gone")


class NoLogDriver(StubDriver):
    """A Firefox-like driver: it has no get_log, so only the console log save fails."""

    get_log: Any = None


def test_writes_screenshot_page_source_and_console_log(tmp_path: Path) -> None:
    folder = failure_artifacts.save_failure_artifacts(
        StubDriver(), "tests/browser/test_x.py::test_y[chrome]", tmp_path
    )

    assert folder == tmp_path / "tests_browser_test_x_py_test_y_chrome"
    assert (folder / "screenshot.png").read_bytes() == PNG_BYTES
    assert (folder / "page-source.html").read_text(encoding="utf-8") == PAGE_SOURCE
    assert json.loads((folder / "console-log.json").read_text(encoding="utf-8")) == CONSOLE_ENTRIES


def test_dead_browser_raises_nothing_and_writes_no_file(tmp_path: Path) -> None:
    failure_artifacts.save_failure_artifacts(DeadDriver(), "test_dead", tmp_path)

    assert not any(path.is_file() for path in tmp_path.rglob("*"))


def test_driver_without_get_log_keeps_the_other_two_files(tmp_path: Path) -> None:
    folder = failure_artifacts.save_failure_artifacts(NoLogDriver(), "test_nolog", tmp_path)

    assert (folder / "screenshot.png").read_bytes() == PNG_BYTES
    assert (folder / "page-source.html").read_text(encoding="utf-8") == PAGE_SOURCE
    assert not (folder / "console-log.json").exists()


@pytest.mark.parametrize(
    "hostile_id",
    ["../../escape", "/abs/path", "..", "a/../../b", "x\\..\\y"],
    ids=["parent", "absolute", "bare-parent", "nested-parent", "backslash"],
)
def test_hostile_test_id_stays_inside_root(tmp_path: Path, hostile_id: str) -> None:
    root = tmp_path / "root"
    root.mkdir()

    folder = failure_artifacts.save_failure_artifacts(StubDriver(), hostile_id, root)

    assert folder.parent == root
    assert folder.resolve().is_relative_to(root.resolve())
    assert not (tmp_path / "escape").exists()


CONFTEST_PATH = Path(__file__).parents[1] / "browser" / "conftest.py"
TESTS_DIR = Path(__file__).parents[1]


class StubItem:
    """The pytest item fields the hook reads: nodeid and funcargs."""

    def __init__(self, funcargs: dict[str, Any]) -> None:
        self.nodeid = "tests/browser/test_x.py::test_y[chrome]"
        self.funcargs = funcargs


class StubCall:
    """The pytest CallInfo field the hook reads: when."""

    def __init__(self, when: str) -> None:
        self.when = when


class StubReport:
    """The pytest TestReport fields the hook reads: failed, when and duration."""

    def __init__(self, failed: bool) -> None:
        self.failed = failed
        self.when = "call"
        self.duration = 0.0


def _load_browser_conftest() -> ModuleType:
    spec = importlib.util.spec_from_file_location("browser_conftest_under_test", CONFTEST_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_failed_call_with_driver_saves_the_artifacts(tmp_path: Path) -> None:
    item = StubItem({"driver": StubDriver()})
    report = StubReport(failed=True)

    returned = failure_artifacts.record_if_failed(item, StubCall("call"), report, tmp_path)

    folder = tmp_path / failure_artifacts.artifact_folder_name(item.nodeid)
    assert (folder / "screenshot.png").read_bytes() == PNG_BYTES
    assert returned is report


def test_passed_call_saves_nothing(tmp_path: Path) -> None:
    item = StubItem({"driver": StubDriver()})
    report = StubReport(failed=False)

    returned = failure_artifacts.record_if_failed(item, StubCall("call"), report, tmp_path)

    assert not any(path.is_file() for path in tmp_path.rglob("*"))
    assert returned is report


def test_failed_setup_saves_nothing(tmp_path: Path) -> None:
    item = StubItem({"driver": StubDriver()})
    report = StubReport(failed=True)

    returned = failure_artifacts.record_if_failed(item, StubCall("setup"), report, tmp_path)

    assert not any(path.is_file() for path in tmp_path.rglob("*"))
    assert returned is report


def test_failed_call_without_driver_saves_nothing(tmp_path: Path) -> None:
    item = StubItem({})
    report = StubReport(failed=True)

    returned = failure_artifacts.record_if_failed(item, StubCall("call"), report, tmp_path)

    assert not any(path.is_file() for path in tmp_path.rglob("*"))
    assert returned is report


def test_makereport_hook_saves_into_the_artifact_root_and_returns_the_report(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.syspath_prepend(str(TESTS_DIR))
    conftest = _load_browser_conftest()
    monkeypatch.setattr(conftest, "FAILURE_ARTIFACT_ROOT", tmp_path)
    item = StubItem({"driver": StubDriver()})
    report = StubReport(failed=True)
    hook = conftest.pytest_runtest_makereport(item, StubCall("call"))

    next(hook)
    with pytest.raises(StopIteration) as stop:
        hook.send(report)

    assert stop.value.value is report
    assert (
        tmp_path / failure_artifacts.artifact_folder_name(item.nodeid) / "screenshot.png"
    ).is_file()
