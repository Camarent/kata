"""Proof for the click helpers of panel_page: deep_click finds and clicks in one page call.

A fake page stands in for the driver. Its live node is the one the page shows. A separate find call (the
_DEEP_FIND_ALL_JS script) returns the live node and then redraws the page, which replaces that node; a click on
a node that is no longer live does not reach the page. The one-call deep_click never makes a separate find, so
the click lands on the live node. No browser is started: the fake page stands in for the driver.
"""

from __future__ import annotations

import sys
import types
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field
from typing import Any

import pytest

from browser.panel_page import (
    _DEEP_COLLECT_JS,
    _DEEP_FIND_ALL_JS,
    OVERLAY_HOST_SELECTOR,
    PANEL_INPUT_SELECTOR,
    PANEL_STATE_HTML_CHARS,
    deep_click,
    open_panel,
)

PANEL_BUTTON_SELECTOR = ".pinbtn"


class _StaleElementReferenceException(Exception):
    """Stand-in for selenium's stale-element error; the gate tier has no selenium installed."""


class _TimeoutException(Exception):
    """Stand-in for selenium's TimeoutException, raised by the fake WebDriverWait on timeout."""


class _WebDriverException(Exception):
    """Stand-in for selenium's WebDriverException, the base of the driver's read errors."""


_WAIT_ATTEMPTS = 5


class _WebDriverWait:
    """Stand-in for selenium's WebDriverWait: retries the condition past the ignored exceptions, no sleep."""

    def __init__(
        self, driver: Any, timeout: float, ignored_exceptions: tuple[type, ...] = ()
    ) -> None:
        self.driver = driver
        self.ignored = ignored_exceptions

    def until(self, method: Callable[[Any], Any]) -> Any:
        for _ in range(_WAIT_ATTEMPTS):
            try:
                value = method(self.driver)
            except self.ignored:
                continue
            if value:
                return value
        raise _TimeoutException("fake WebDriverWait: condition not met")


@pytest.fixture(autouse=True)
def _fake_selenium(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """Install a minimal selenium stub so the lazy imports resolve in the gate tier.

    monkeypatch reverts the sys.modules entries when the test ends, so nothing leaks to other files.
    """
    selenium = types.ModuleType("selenium")
    common = types.ModuleType("selenium.common")
    exceptions = types.ModuleType("selenium.common.exceptions")
    webdriver = types.ModuleType("selenium.webdriver")
    support = types.ModuleType("selenium.webdriver.support")
    ui = types.ModuleType("selenium.webdriver.support.ui")
    setattr(exceptions, "StaleElementReferenceException", _StaleElementReferenceException)
    setattr(exceptions, "TimeoutException", _TimeoutException)
    setattr(exceptions, "WebDriverException", _WebDriverException)
    setattr(ui, "WebDriverWait", _WebDriverWait)
    setattr(selenium, "common", common)
    setattr(common, "exceptions", exceptions)
    setattr(selenium, "webdriver", webdriver)
    setattr(webdriver, "support", support)
    setattr(support, "ui", ui)
    stubs = {
        "selenium": selenium,
        "selenium.common": common,
        "selenium.common.exceptions": exceptions,
        "selenium.webdriver": webdriver,
        "selenium.webdriver.support": support,
        "selenium.webdriver.support.ui": ui,
    }
    for name, module in stubs.items():
        monkeypatch.setitem(sys.modules, name, module)
    yield


@dataclass(eq=False)
class _Node:
    """A panel element that counts the clicks it gets. A stale node raises once, and its redraw replaces it."""

    root: _ShadowRoot | None = None
    stale: bool = False
    clicks: int = 0

    def click(self) -> None:
        from selenium.common.exceptions import StaleElementReferenceException

        if self.stale:
            assert self.root is not None
            self.root.node = _Node(root=self.root)
            raise StaleElementReferenceException("element is stale")
        self.clicks += 1


@dataclass(eq=False)
class _ShadowRoot:
    """The overlay host's shadow root, seen only through WebDriver: it holds one node."""

    node: _Node

    def find_elements(self, by: str, css: str) -> list[_Node]:
        return [self.node]


@dataclass(eq=False)
class _Host:
    shadow_root: _ShadowRoot


@dataclass(eq=False)
class _Page:
    """Driver stand-in. live is the node the page shows; a separate find returns it, then redraws it."""

    live: _Node = field(default_factory=_Node)
    page_has_match: bool = True
    stale_page_call: bool = False
    hosts: list[_Host] = field(default_factory=list)

    def execute_script(self, script: str, *args: Any) -> Any:
        from selenium.common.exceptions import StaleElementReferenceException

        if script == _DEEP_FIND_ALL_JS:
            # A separate find: returns the live node, then the page redraws.
            found = [self.live] if self.page_has_match else []
            self.live = _Node()
            return found
        if script.startswith(_DEEP_COLLECT_JS):
            if self.stale_page_call:
                # A redraw staled the match during the page call, once.
                self.stale_page_call = False
                raise StaleElementReferenceException("element is stale")
            # One page call: the page finds the live node and clicks it.
            if not self.page_has_match:
                return None
            self.live.clicks += 1
            return True
        if script == "arguments[0].click()":
            args[0].click()
            return None
        raise AssertionError(f"unexpected page script: {script[:40]}")

    def find_elements(self, by: str, css: str) -> list[_Host]:
        return self.hosts if css == OVERLAY_HOST_SELECTOR else []


def test_deep_click_clicks_the_live_node_when_a_find_would_redraw() -> None:
    page = _Page()

    clicked = deep_click(page, PANEL_BUTTON_SELECTOR)

    assert clicked is True
    assert page.live.clicks == 1


def test_deep_click_falls_back_to_webdriver_when_the_page_sees_no_match() -> None:
    node = _Node()
    page = _Page(page_has_match=False, hosts=[_Host(_ShadowRoot(node))])

    clicked = deep_click(page, PANEL_BUTTON_SELECTOR)

    assert clicked is True
    assert node.clicks == 1


def test_deep_click_finds_again_when_the_webdriver_match_goes_stale() -> None:
    root = _ShadowRoot(_Node(stale=True))
    root.node.root = root
    page = _Page(page_has_match=False, hosts=[_Host(root)])

    clicked = deep_click(page, PANEL_BUTTON_SELECTOR)

    assert clicked is True
    assert root.node.clicks == 1


def test_deep_click_does_not_raise_when_the_page_call_goes_stale() -> None:
    root = _ShadowRoot(_Node())
    page = _Page(hosts=[_Host(root)], stale_page_call=True)

    clicked = deep_click(page, PANEL_BUTTON_SELECTOR)

    assert clicked is True
    assert page.live.clicks == 0
    assert root.node.clicks == 1


def test_deep_click_fallback_skips_a_match_that_keep_rejects() -> None:
    rejected, wanted = _Node(), _Node()
    page = _Page(
        page_has_match=False,
        hosts=[_Host(_ShadowRoot(rejected)), _Host(_ShadowRoot(wanted))],
    )

    clicked = deep_click(page, PANEL_BUTTON_SELECTOR, "false", lambda node: node is wanted)

    assert clicked is True
    assert (rejected.clicks, wanted.clicks) == (0, 1)


def test_deep_click_returns_false_when_nothing_matches() -> None:
    page = _Page(page_has_match=False)

    clicked = deep_click(page, PANEL_BUTTON_SELECTOR)

    assert clicked is False


@dataclass(eq=False)
class _PanelDriver:
    """Driver stand-in for open_panel: the sign-in input never appears, and the page-state reads return canned values.

    state_error, when set, is raised by every page-state read.
    """

    body_html: str = "<body>loading</body>"
    state_error: Exception | None = None
    current_url: str = "moz-extension://test-uuid/sidepanel.html"

    def get(self, url: str) -> None:
        self.opened = url

    def execute_script(self, script: str, *args: Any) -> Any:
        if script.startswith("return !!document.querySelector"):
            return False
        if self.state_error is not None:
            raise self.state_error
        if "readyState" in script:
            return "complete"
        return self.body_html


def test_open_panel_timeout_names_the_selector_and_what_the_page_showed() -> None:
    from selenium.common.exceptions import TimeoutException

    long_body = "a" * (PANEL_STATE_HTML_CHARS * 2)
    driver = _PanelDriver(body_html=long_body)

    with pytest.raises(TimeoutException) as raised:
        open_panel(driver, "firefox")

    message = str(raised.value)
    assert PANEL_INPUT_SELECTOR in message
    assert driver.current_url in message
    assert "complete" in message
    assert "a" * PANEL_STATE_HTML_CHARS in message
    assert "a" * (PANEL_STATE_HTML_CHARS + 1) not in message
    assert isinstance(raised.value.__cause__, TimeoutException)


def test_open_panel_timeout_says_the_page_state_could_not_be_read() -> None:
    from selenium.common.exceptions import TimeoutException, WebDriverException

    driver = _PanelDriver(state_error=WebDriverException("no such window"))

    with pytest.raises(TimeoutException) as raised:
        open_panel(driver, "firefox")

    assert "page state could not be read" in str(raised.value)
    assert "no such window" in str(raised.value)
