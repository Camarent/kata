"""Browser proof that panel forms keep their typed text, focus, caret and scroll across a redraw.

A redraw is a write of the focus-end setting to extension storage: the panel reads it and draws the
current screen again. The test writes a new value (no real 60 second wait) and waits for the DOM to
change. Runs once per browser (browser_name param, see conftest.py). A missing browser, driver or
selenium skips that case; nothing here reaches beyond 127.0.0.1 (the stub core and the extension pages).
"""

from __future__ import annotations

from typing import Any

import pytest

from browser.panel_page import PANEL_WAIT_SECONDS, open_header_menu, open_panel, panel_url
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import stub_core

FOCUS_ENDS_KEY = "kata.focusEndsAt"
# Focus on: ends far in the future. Focus off: ends in the past. Alternating the two makes every
# redraw flip the header focus toggle's aria-pressed, a DOM signal that the redraw ran.
FOCUS_ON_MS = 4102444800000
FOCUS_OFF_MS = 0
CARET_POSITION = 2
TYPED_LINE = "line\n"
TYPED_LINES = 30
TABS_SELECTOR = "nav.tabs"
SERVER_INPUT = "wa-input[name=baseUrl]"
TRACK_NAME_INPUT = "form.track-create input[name=name]"
LIST_NAME_INPUT = "section.list-edit .name-input"
HOST_INPUT = ".local-model-host-input"
TRANSCRIPT_TEXT = "textarea.transcript-text"
TRACK_ID = 1
TRACK_NAME = "Alpha"
LIST_ID = 3
STUB_TRACKS = {
    "items": [
        {
            "id": TRACK_ID,
            "name": TRACK_NAME,
            "deadline": "2027-01-01",
            "priority": 0,
            "status": "active",
            "items": [],
            "created_at": "2026-01-01T00:00:00Z",
            "updated_at": "2026-01-01T00:00:00Z",
        }
    ],
    "next_before_id": None,
}
STUB_COURSES = {"items": [], "limit": 5, "total": 0}
STUB_LISTS = [{"id": LIST_ID, "name": "Week 1", "item_count": 2}]
WRITE_FOCUS_ENDS_SCRIPT = """
const done = arguments[arguments.length - 1];
const storage = chrome.storage.local;
// A kept redraw changes no DOM, so the write is followed by a read and two animation frames:
// the change event, the panel's read of it and its redraw all settle inside that.
storage.set({ [arguments[0]]: arguments[1] })
  .then(() => storage.get(arguments[0]))
  .then(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  .then(() => done(true), (err) => done(String(err)));
"""
# The header focus toggle's pressed state after a redraw: the DOM signal that the redraw ran.
FOCUS_TOGGLE_PRESSED_SCRIPT = """
const b = document.querySelector('wa-button.focus-toggle');
return b !== null && b.getAttribute('aria-pressed') === arguments[0];
"""
# The state the test compares: the value, whether the element holds focus, its caret and its scroll.
STATE_SCRIPT = """
const el = document.querySelector(arguments[0]);
const inner = el.shadowRoot?.querySelector("input") ?? el;
return {
  value: el.value,
  focused: document.activeElement === el,
  caretStart: inner.selectionStart,
  caretEnd: inner.selectionEnd,
  scrollTop: el.scrollTop,
};
"""


def _present(selector: str) -> Any:
    return lambda d: d.execute_script(f"return !!document.querySelector('{selector}')")


def _click(driver: Any, selector: str) -> None:
    driver.execute_script(f"document.querySelector('{selector}').click()")


def _type(driver: Any, selector: str, text: str) -> None:
    """Focus the element with script, then type with the browser's keyboard into the focused element."""
    from selenium.webdriver.common.action_chains import ActionChains

    driver.execute_script("document.querySelector(arguments[0]).focus()", selector)
    ActionChains(driver).send_keys(text).perform()


# Clicks the New list button of the Library tab when it is drawn, then reports whether the list form is open.
CLICK_NEW_LIST_SCRIPT = """
const b = [...document.querySelectorAll('section.lists-tab button')]
  .find((x) => x.textContent.trim() === 'New list');
if (b) b.click();
return !!document.querySelector('section.list-edit');
"""


def _new_list_form_opened(driver: Any) -> bool:
    return bool(driver.execute_script(CLICK_NEW_LIST_SCRIPT))


def _state(driver: Any, selector: str) -> dict[str, Any]:
    return driver.execute_script(STATE_SCRIPT, selector)


def _redraw(driver: Any, wait: Any, value: int, pressed: str | None) -> None:
    """Write a new focus-end value, so the panel draws its current screen again.

    On a signed-in screen the value flips the focus toggle's aria-pressed, so the wait ends on
    that DOM change: the redraw is known to have run. On the sign-in screen no DOM depends on the
    value, so the wait is the write's own settle (read plus two animation frames).
    """
    driver.execute_async_script(WRITE_FOCUS_ENDS_SCRIPT, FOCUS_ENDS_KEY, value)
    if pressed is not None:
        wait.until(lambda d: d.execute_script(FOCUS_TOGGLE_PRESSED_SCRIPT, pressed))


def _check_kept(
    driver: Any,
    wait: Any,
    selector: str,
    text: str,
    redraw_value: int,
    pressed: str | None,
    scroll: int | None = 0,
    caret: int | None = CARET_POSITION,
) -> None:
    """Type into the field, place the caret and scroll, redraw, then assert the same state.

    caret None leaves the caret where typing put it (the end of the text); scroll None scrolls
    to the bottom. A scrolled caret must stay inside the visible part: Firefox scrolls the caret
    into view on the redraw's reflow, which would move scrollTop without any redraw defect.
    """
    _type(driver, selector, text)
    driver.execute_script(
        "const el = document.querySelector(arguments[0]);"
        "const inner = el.shadowRoot?.querySelector('input') ?? el;"
        "if (arguments[1] !== null) inner.setSelectionRange(arguments[1], arguments[1]);"
        "el.scrollTop = arguments[2] === null ? el.scrollHeight : arguments[2];",
        selector,
        caret,
        scroll,
    )
    before = _state(driver, selector)
    assert text in before["value"]
    assert before["focused"]
    assert before["caretStart"] == before["caretEnd"]
    assert before["caretStart"] == (caret if caret is not None else len(before["value"]))
    _redraw(driver, wait, redraw_value, pressed)
    assert _state(driver, selector) == before


def _open_signed_in_panel(driver: Any, browser_name: str, core_base: str) -> None:
    open_panel(driver, browser_name)
    seed_session(driver, core_base)
    grant_host_permission(driver, core_base)
    driver.get(panel_url(browser_name))
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
    wait.until(_present(TABS_SELECTOR))
    open_header_menu(driver)


def test_sign_in_server_field_keeps_text_and_focus_across_redraw(
    browser_name: str, driver: Any
) -> None:
    open_panel(driver, browser_name)
    driver.get(panel_url(browser_name))
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
    wait.until(_present(SERVER_INPUT))
    _check_kept(driver, wait, SERVER_INPUT, "kata.example", FOCUS_ON_MS, None)


def test_panel_keeps_track_create_and_list_edit_forms(browser_name: str, driver: Any) -> None:
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    received: list[str] = []
    routes: dict[str, Any] = {
        "/v1/health/deep": {"status": "ok", "checks": {}},
        "/v1/tracks": STUB_TRACKS,
        "/v1/courses": STUB_COURSES,
        "/v1/lists": STUB_LISTS,
        # The Library tab's load starts with GET /concepts/marks (backend.review in backgroundBackend.ts);
        # a 404 there fails the whole review load and the tab never switches. Empty marks and concepts
        # make it load an empty review list.
        "/concepts/marks": [],
        "/v1/review/concepts": [],
    }
    with stub_core(routes, received) as base_url:
        _open_signed_in_panel(driver, browser_name, base_url)
        wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)

        _click(driver, "nav.tabs wa-tab.tab-tracks")
        wait.until(_present("section.tracks-tab[data-state=ready] button.new-track"))
        _click(driver, "section.tracks-tab button.new-track")
        wait.until(_present("form.track-create"))
        _check_kept(driver, wait, TRACK_NAME_INPUT, "Beta", FOCUS_ON_MS, "true")

        _click(driver, "nav.tabs wa-tab.tab-review")
        wait.until(_present("section.lists-tab"))
        # The Library tab redraws once its lists load, which replaces the button: click again until the form opens.
        wait.until(lambda d: _new_list_form_opened(d))
        _check_kept(driver, wait, LIST_NAME_INPUT, "Reading", FOCUS_OFF_MS, "false")
    assert "GET /v1/tracks" in received


def test_panel_keeps_models_and_transcripts_forms(browser_name: str, driver: Any) -> None:
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    received: list[str] = []
    routes: dict[str, Any] = {
        "/v1/health/deep": {"status": "ok", "checks": {}},
        "/v1/courses": STUB_COURSES,
    }
    with stub_core(routes, received) as base_url:
        _open_signed_in_panel(driver, browser_name, base_url)
        wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)

        _click(driver, ".panel-head wa-button.open-settings")
        wait.until(_present("section.settings-home"))
        _click(driver, "section.settings-home wa-button.open-models")
        wait.until(_present(HOST_INPUT))
        _check_kept(driver, wait, HOST_INPUT, "lab-host", FOCUS_ON_MS, "true")

        _click(driver, ".panel-head wa-button.open-settings")
        wait.until(_present("section.settings-home"))
        _click(driver, "section.settings-home wa-button.open-transcripts")
        wait.until(_present(TRANSCRIPT_TEXT))
        _type(driver, TRANSCRIPT_TEXT, TYPED_LINE * TYPED_LINES)
        driver.execute_script(
            "const el = document.querySelector(arguments[0]); el.scrollTop = el.scrollHeight;",
            TRANSCRIPT_TEXT,
        )
        assert _state(driver, TRANSCRIPT_TEXT)["scrollTop"] > 0
        # Caret stays at the end, inside the visible part at the bottom scroll: a caret above the
        # viewport would be scrolled into view by Firefox on the redraw's reflow.
        _check_kept(
            driver, wait, TRANSCRIPT_TEXT, "end", FOCUS_OFF_MS, "false", scroll=None, caret=None
        )
