"""tests/browser/timing.py and its records: set, unset, two records, a raising step, a failed write, reset steps and the report hook.

No browser runs: the reset cases use a small Firefox-shaped fake driver, and the hook case uses a stub report.
"""

from __future__ import annotations

import importlib.util
import json
import sys
from contextlib import ExitStack
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest

TESTS_DIR = Path(__file__).parents[1]
CONFTEST_PATH = TESTS_DIR / "browser" / "conftest.py"
CASE = "tests/browser/test_x.py::test_y[chrome]"
RESET_CASE = "tests/browser/test_x.py::test_reset"
HOOK_CASE = "tests/browser/test_x.py::test_hook[chrome]"


class StubItem:
    """The pytest item fields the hook reads: nodeid and funcargs."""

    def __init__(self, nodeid: str) -> None:
        self.nodeid = nodeid
        self.funcargs: dict[str, Any] = {}


class StubCall:
    """The pytest CallInfo field the hook reads: when."""

    def __init__(self, when: str) -> None:
        self.when = when


class StubReport:
    """The pytest TestReport fields the hook reads: when, duration and failed."""

    def __init__(self, when: str, duration: float) -> None:
        self.when = when
        self.duration = duration
        self.failed = False


def _set_worker_env(
    monkeypatch: pytest.MonkeyPatch, timing_dir: Path | None, current_test: str
) -> None:
    """Pin the three env variables the timing module reads, so a run's own values never leak in."""
    if timing_dir is None:
        monkeypatch.delenv("KATA_BROWSER_TIMING_DIR", raising=False)
    else:
        monkeypatch.setenv("KATA_BROWSER_TIMING_DIR", str(timing_dir))
    monkeypatch.setenv("PYTEST_XDIST_WORKER", "gw0")
    monkeypatch.setenv("PYTEST_CURRENT_TEST", current_test)


def _read_records(timing_dir: Path) -> list[dict[str, Any]]:
    lines = (timing_dir / "timings-gw0.jsonl").read_text(encoding="utf-8").splitlines()
    return [json.loads(line) for line in lines]


def test_unset_env_writes_no_file(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from browser.timing import timed

    _set_worker_env(monkeypatch, None, CASE + " (call)")
    monkeypatch.chdir(tmp_path)

    with timed("launch"):
        pass

    assert list(tmp_path.iterdir()) == []


def test_set_env_records_each_step_with_case_and_seconds(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from browser.timing import timed

    timing_dir = tmp_path / "timings"
    _set_worker_env(monkeypatch, timing_dir, CASE + " (call)")

    with timed("launch"):
        pass
    with timed("quit"):
        pass

    records = _read_records(timing_dir)
    assert [(record["case"], record["step"]) for record in records] == [
        (CASE, "launch"),
        (CASE, "quit"),
    ]
    assert all(
        isinstance(record["seconds"], float) and record["seconds"] >= 0 for record in records
    )


def test_raising_step_is_recorded_and_the_error_propagates(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from browser.timing import timed

    timing_dir = tmp_path / "timings"
    _set_worker_env(monkeypatch, timing_dir, CASE + " (call)")

    with pytest.raises(ValueError, match="driver went away"):
        with timed("quit"):
            raise ValueError("driver went away")

    assert [record["step"] for record in _read_records(timing_dir)] == ["quit"]


def test_failed_write_surfaces_the_error(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from browser.timing import timed

    blocker = tmp_path / "blocker"
    blocker.write_text("a file, not a directory", encoding="utf-8")
    _set_worker_env(monkeypatch, blocker / "timings", CASE + " (call)")

    with pytest.raises(OSError):
        with timed("launch"):
            pass


class FakeSwitchTo:
    """The switch_to part of a fake driver: opens a tab and moves the current handle."""

    def __init__(self, driver: FakeFirefoxDriver) -> None:
        self._driver = driver
        self._opened = 1

    def new_window(self, window_type: str) -> None:
        assert window_type == "tab"
        self._opened += 1
        handle = f"tab-{self._opened}"
        self._driver.window_handles.append(handle)
        self._driver.current_window_handle = handle

    def window(self, handle: str) -> None:
        self._driver.current_window_handle = handle


class FakeFirefoxDriver:
    """Just enough of a Firefox WebDriver for _reset_shared: tabs, one page with no history, storage cleared."""

    def __init__(self) -> None:
        self.window_handles: list[str] = ["tab-1"]
        self.current_window_handle = "tab-1"
        self.current_url = "about:blank"
        self.switch_to = FakeSwitchTo(self)

    def close(self) -> None:
        self.window_handles.remove(self.current_window_handle)

    def set_window_size(self, width: int, height: int) -> None:
        self.window_size = (width, height)

    def execute_script(self, script: str) -> int:
        assert script == "return history.length"
        return 1

    def get(self, url: str) -> None:
        self.current_url = url

    def execute_async_script(self, script: str) -> bool:
        return True

    def delete_all_cookies(self) -> None:
        return None


def test_reset_records_each_step_under_its_own_name(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _install_fake_selenium(monkeypatch)
    monkeypatch.syspath_prepend(str(TESTS_DIR))
    from browser.shared_browser import _reset_shared, _SharedBrowser

    timing_dir = tmp_path / "timings"
    _set_worker_env(monkeypatch, timing_dir, RESET_CASE + " (setup)")
    driver = FakeFirefoxDriver()
    shared = _SharedBrowser(ExitStack(), driver, (800, 600))

    _reset_shared(shared, "firefox")

    assert driver.window_handles == ["tab-3"]
    assert driver.current_window_handle == "tab-3"
    assert [record["step"] for record in _read_records(timing_dir)] == [
        "new_tab",
        "tab_origins",
        "close_tabs",
        "close_side_panel",
        "clear_page_origins",
        "clear_extension_storage",
        "new_tab",
        "close_tabs",
        "set_window_size",
    ]
    assert {record["case"] for record in _read_records(timing_dir)} == {RESET_CASE}


def _load_browser_conftest() -> ModuleType:
    spec = importlib.util.spec_from_file_location(
        "browser_conftest_timing_under_test", CONFTEST_PATH
    )
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class FakeLaunchedDriver:
    """The driver a launch returns: records whether it was quit."""

    def __init__(self) -> None:
        self.quit_count = 0

    def install_web_extension(self, path: str, permanent: bool) -> None:
        return None

    def quit(self) -> None:
        self.quit_count += 1


class FakeWebDriverException(Exception):
    """The selenium base error that the browser harness catches around a dead driver."""


class FakeFirefoxOptions:
    """The firefox Options fields _open_firefox sets: binary_location, arguments and preferences."""

    def __init__(self) -> None:
        self.binary_location = ""
        self.arguments: list[str] = []
        self.preferences: dict[str, Any] = {}

    def add_argument(self, argument: str) -> None:
        self.arguments.append(argument)

    def set_preference(self, name: str, value: Any) -> None:
        self.preferences[name] = value


class FakeFirefoxService:
    """The firefox Service that _open_firefox builds from the geckodriver path."""

    def __init__(self, executable_path: str, port: int) -> None:
        self.executable_path = executable_path
        self.port = port


def _fake_module(name: str, **attributes: Any) -> ModuleType:
    module = ModuleType(name)
    vars(module).update(attributes)
    return module


def _install_fake_selenium(monkeypatch: pytest.MonkeyPatch) -> ModuleType:
    """Put a minimal selenium package in sys.modules: the gate tier installs no selenium.

    monkeypatch removes each entry when the test ends. Returns the fake webdriver module,
    whose Firefox is a placeholder the test patches.
    """
    exceptions = _fake_module(
        "selenium.common.exceptions", WebDriverException=FakeWebDriverException
    )
    common = _fake_module("selenium.common", exceptions=exceptions)
    firefox_options = _fake_module("selenium.webdriver.firefox.options", Options=FakeFirefoxOptions)
    firefox_service = _fake_module("selenium.webdriver.firefox.service", Service=FakeFirefoxService)
    firefox = _fake_module(
        "selenium.webdriver.firefox", options=firefox_options, service=firefox_service
    )
    webdriver = _fake_module("selenium.webdriver", Firefox=None, firefox=firefox)
    selenium = _fake_module("selenium", webdriver=webdriver, common=common)
    modules = (selenium, webdriver, firefox, firefox_options, firefox_service, common, exceptions)
    for module in modules:
        monkeypatch.setitem(sys.modules, module.__name__, module)
    return webdriver


def _fake_firefox_launch(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> tuple[ModuleType, FakeLaunchedDriver]:
    """The browser conftest with the binaries, the built extension and webdriver.Firefox faked."""
    webdriver = _install_fake_selenium(monkeypatch)

    monkeypatch.syspath_prepend(str(TESTS_DIR))
    conftest = _load_browser_conftest()
    driver = FakeLaunchedDriver()
    monkeypatch.setattr(conftest, "_firefox_binaries", lambda: (tmp_path, tmp_path))
    monkeypatch.setattr(conftest, "_require_extension", lambda browser: tmp_path)
    monkeypatch.setattr(webdriver, "Firefox", lambda **kwargs: driver)
    return conftest, driver


def test_launch_and_quit_are_recorded(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    conftest, driver = _fake_firefox_launch(monkeypatch, tmp_path)
    timing_dir = tmp_path / "timings"
    _set_worker_env(monkeypatch, timing_dir, CASE + " (setup)")

    with conftest._open_firefox("light", tmp_path):
        pass

    assert [record["step"] for record in _read_records(timing_dir)] == ["launch", "quit"]
    assert driver.quit_count == 1


def test_failed_launch_record_still_quits_the_driver(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    conftest, driver = _fake_firefox_launch(monkeypatch, tmp_path)
    blocker = tmp_path / "blocker"
    blocker.write_text("a file, not a directory", encoding="utf-8")
    _set_worker_env(monkeypatch, blocker / "timings", CASE + " (setup)")

    with pytest.raises(OSError):
        with conftest._open_firefox("light", tmp_path):
            pass

    assert driver.quit_count == 1


def test_timing_only_hook_records_and_returns_the_report(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.syspath_prepend(str(TESTS_DIR))
    from browser.timing import record_phase_seconds

    timing_dir = tmp_path / "timings"
    _set_worker_env(monkeypatch, timing_dir, HOOK_CASE + " (call)")
    report = StubReport(when="call", duration=0.25)
    hook = record_phase_seconds(StubItem(HOOK_CASE), StubCall("call"))

    next(hook)
    with pytest.raises(StopIteration) as stop:
        hook.send(report)

    assert stop.value.value is report
    assert _read_records(timing_dir) == [{"case": HOOK_CASE, "step": "call", "seconds": 0.25}]


def test_makereport_hook_records_each_phase_duration(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.syspath_prepend(str(TESTS_DIR))
    timing_dir = tmp_path / "timings"
    _set_worker_env(monkeypatch, timing_dir, HOOK_CASE + " (call)")
    conftest = _load_browser_conftest()
    item = StubItem(HOOK_CASE)

    for when, duration in (("setup", 0.1), ("call", 0.25), ("teardown", 0.05)):
        report = StubReport(when=when, duration=duration)
        hook = conftest.pytest_runtest_makereport(item, StubCall(when))

        next(hook)
        with pytest.raises(StopIteration) as stop:
            hook.send(report)

        assert stop.value.value is report

    assert _read_records(timing_dir) == [
        {"case": HOOK_CASE, "step": "setup", "seconds": 0.1},
        {"case": HOOK_CASE, "step": "call", "seconds": 0.25},
        {"case": HOOK_CASE, "step": "teardown", "seconds": 0.05},
    ]
