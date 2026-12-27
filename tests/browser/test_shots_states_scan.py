"""Screenshots of the scan states that had no picture: concept rows, a stopped scan, the dropped-line count,
the secret-removed notice and the error page refusal.

Each case scans one page from the lesson tab, waits for the text of its state, asserts that text is on the
page, then saves the side panel through browser.shots.shoot at every size and colour scheme of the shot plan.
The PDF refusal has no picture: see UNREACHABLE. Set KATA_BROWSER_SHOTS_DIR to write the
PNGs; unset, the cases only drive the page. Nothing here reaches beyond 127.0.0.1 (the stub core, the pages).
"""

from __future__ import annotations

import os
from collections.abc import Callable, Generator
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Any

import pytest

from browser.panel_page import (
    PANEL_WAIT_SECONDS,
    force_scheme,
    new_tab_keeping_scheme,
    open_panel,
    page_matches_scheme,
    panel_url,
)
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import FailedJob, graph_routes, scan_job_routes, stub_core
from browser.waits import wait_text, wait_until
from tests.browser.proto_shots import assert_group_ids_covered, assert_selector_inside_window
from tests.browser.shots import SHOTS_DIR_ENV, load_shot_plan, set_viewport, shoot
from tests.browser.test_shots_panel_scan import (
    ACTIVATE_LESSON_AND_SCAN,
    LESSON_PATH,
    PARTIAL_CLASSIFY,
    PARTIAL_PAGE_PATH,
    SCAN_BUTTON_SELECTOR,
    STUB_ROUTES_DONE,
    STUB_ROUTES_RUNNING,
)

PLAN = load_shot_plan()
PANEL_PAGE_SCAN_PATH = "/scan_secret.html"
MISSING_PAGE_PATH = "/missing-page.html"
STOP_BUTTON_SELECTOR = ".scan-strip button.scan-stop"
STRIP_STATE_SELECTOR = ".scan-strip-state"
# A concept row of the scan results graph view (extension/src/ui/panel/graphView.ts renderConcept).
CONCEPT_ROW_SELECTOR = "section.scan-results li.graph-concept"
# A concept's definition: the answer of a page point (graphView.ts renderPoint). The concept row has none of its own.
DEFINITION_SELECTOR = "section.scan-results li.graph-point .graph-a"
DEFINITION_TEXT = "A live culture of flour and water that raises the dough."
# The stopped state of the scan strip (extension/src/ui/strings.ts SCAN_STATUS_COPY.state.stopped).
STOPPED_TEXT = "Stopped"
# The lines a scan leaves out: bad answer lines (SCAN_LEFT_OUT copy badLines) and the secret-filtered blocks.
DROPPED_LINES = 2
DROPPED_LINES_TEXT = f"Answer lines that could not be read: {DROPPED_LINES}"
SECRET_REMOVED_TEXT = "Left out, may hold a password or key: 1"
# The refusal copy of an error page (extension/src/ui/failureMessages.ts REFUSAL_COPY.error_page).
ERROR_PAGE_TEXT = "This page returned an error, so it cannot be scanned."
# The refusal copy of a non-web tab (extension/src/ui/failureMessages.ts REFUSAL_COPY.browser_page). A tab with
# no content script makes tabs.sendMessage throw, which readPage answers with browser_page.
BROWSER_PAGE_TEXT = (
    "This is not a web page. Browser pages, PDFs and files cannot be scanned: open a web page or reload this one."
)
# The non-web tab scanned by the browser-page case.
BLANK_TAB = "about:blank"

# Makes the non-web tab active (the background scans the active tab), then clicks the Scan page button. A tab
# with no host permission reports no url, so the blank tab is the one whose url is missing. The last argument
# of execute_async_script is the callback.
ACTIVATE_BLANK_AND_SCAN = """
const done = arguments[arguments.length - 1];
(async () => {
  const tabs = await chrome.tabs.query({});
  const blank = tabs.find((tab) => tab.id !== undefined && !tab.url);
  if (!blank) throw new Error("blank tab not found");
  await chrome.tabs.update(blank.id, { active: true });
  document.querySelector("section.scan-results button.scan-page").click();
  return true;
})().then(() => done({ ok: true }), (err) => done({ error: String(err) }));
"""

_DONE_OUTPUT = STUB_ROUTES_DONE["/jobs/1"]["output"]
DROPPED_LINES_ROUTES = {
    **STUB_ROUTES_DONE,
    "/jobs/1": {"status": "done", "output": {**_DONE_OUTPUT, "bad_lines": DROPPED_LINES}},
}
# The stored graph of a scanned page with one concept: the page's concepts refs are what the graph view
# draws as li.graph-concept rows (sidepanelViews.ts graphViewDataOf), so the page carries the ref.
CONCEPT_ROW_ID = 7
CONCEPT_ROW_NAME = "Sourdough starter"
CONCEPTS_PAGE = {
    "page_key": "https://example.test/lesson",
    "concepts": [{"id": CONCEPT_ROW_ID, "name": CONCEPT_ROW_NAME, "trust": "high"}],
    "contexts": [],
    "mentions": [],
    "points": [
        {
            "id": 1,
            "question": "What is a sourdough starter?",
            "answer": DEFINITION_TEXT,
            "claim_source": None,
            "priority": "core",
            "private": False,
            "qtype": "definition",
            "quote": "",
            "trust": "high",
        }
    ],
}
CONCEPTS_ROUTES = {
    **STUB_ROUTES_DONE,
    **graph_routes([], CONCEPTS_PAGE, CONCEPT_ROW_ID, {}),
}


@dataclass(frozen=True, slots=True)
class ScanCase:
    """One scan state: the stub routes, the page scanned, the text the state shows, and whether Stop is pressed.

    With row_selector set, the state is waited for inside that element (a concept row), not in the whole body.
    With definition_text set, that text is also waited for and asserted in the definition element.
    With blank_tab set, the scanned tab is about:blank and page_path is unused.
    """

    routes: dict[str, Any]
    page_path: str
    expected_text: str
    press_stop: bool = False
    row_selector: str | None = None
    blank_tab: bool = False
    definition_text: str | None = None
    # The stub answer of each scan part (chunk, attempt); with it the scan runs on these routes, not routes.
    scan_output: Callable[[int, int], Any] | None = None
    # Selectors that must also be drawn in the panel (the error banner and its button).
    selectors: tuple[str, ...] = ()


def _one_part_done_then_no_credit(chunk: int, _attempt: int) -> Any:
    # Part 1 is answered; the other parts fail with no_credit, the fatal reason that ends the whole scan.
    if chunk == 0:
        concept = {
            "word": "Heat",
            "conceptId": 7,
            "label": "Heat",
            "definition": "what heat means",
            "state": "new",
            "candidates": [],
        }
        return {"blocks": [{"blockId": chunk, "concepts": [concept]}]}
    return FailedJob({"error": "no_credit", "detail": []})


def _every_part_too_large(_chunk: int, _attempt: int) -> Any:
    return FailedJob({"error": "too_large", "detail": []})


# The banner copy of a no_credit or too_large failure (extension/src/ui/strings.ts PROVIDER_REASON_COPY).
NO_CREDIT_TEXT = "The cloud provider refused the request because the account has no credit."
TOO_LARGE_TEXT = "The model or the server accepts less text at once."
SCAN_ERROR_SELECTOR = ".scan-error-message"
OPEN_SETTINGS_SELECTOR = "button.scan-open-settings"

# One case per screen id of the scan states. Only scan-fatal and scan-too-large are also in shot_screens.json.
SCAN_CASES: dict[str, ScanCase] = {
    "scan-fatal": ScanCase(
        {},
        PARTIAL_PAGE_PATH,
        NO_CREDIT_TEXT,
        scan_output=_one_part_done_then_no_credit,
        selectors=(SCAN_ERROR_SELECTOR, OPEN_SETTINGS_SELECTOR),
    ),
    "scan-too-large": ScanCase(
        {},
        PARTIAL_PAGE_PATH,
        TOO_LARGE_TEXT,
        scan_output=_every_part_too_large,
        selectors=(SCAN_ERROR_SELECTOR, OPEN_SETTINGS_SELECTOR),
    ),
    "scan-concepts": ScanCase(
        CONCEPTS_ROUTES,
        LESSON_PATH,
        CONCEPT_ROW_NAME,
        row_selector=CONCEPT_ROW_SELECTOR,
        definition_text=DEFINITION_TEXT,
    ),
    "scan-stopped": ScanCase(STUB_ROUTES_RUNNING, LESSON_PATH, STOPPED_TEXT, press_stop=True),
    "scan-dropped-lines": ScanCase(DROPPED_LINES_ROUTES, LESSON_PATH, DROPPED_LINES_TEXT),
    "scan-secret-removed": ScanCase(STUB_ROUTES_DONE, PANEL_PAGE_SCAN_PATH, SECRET_REMOVED_TEXT),
    "scan-error-page": ScanCase(STUB_ROUTES_DONE, MISSING_PAGE_PATH, ERROR_PAGE_TEXT),
    "scan-browser-page": ScanCase(STUB_ROUTES_DONE, LESSON_PATH, BROWSER_PAGE_TEXT, blank_tab=True),
}
# The states no test can reach in the built extension, with the reason traced in the code for each.
UNREACHABLE: dict[str, str] = {
    "scan-pdf": (
        "the pdf refusal is only sent by the content script's pageRefusal (extension/src/pageCheck.ts); the PDF "
        "viewer runs no content script, so the panel never gets that reply"
    ),
}
GROUP_IDS: frozenset[str] = frozenset({*SCAN_CASES, *UNREACHABLE})


@contextmanager
def _scanned_panel(
    driver: Any, browser_name: str, page_server: str, case: ScanCase
) -> Generator[None]:
    """Signed-in panel with one scan of the case's tab started from it; yields once the scan is running or ended."""
    if case.blank_tab:
        driver.get(BLANK_TAB)
    else:
        driver.get(f"{page_server}{case.page_path}")
    new_tab_keeping_scheme(driver, browser_name)
    open_panel(driver, browser_name)
    bodies: list[str] = []
    routes = (
        scan_job_routes(bodies, PARTIAL_CLASSIFY, case.scan_output)
        if case.scan_output
        else case.routes
    )
    with stub_core(routes, bodies=bodies) as core_base:
        seed_session(driver, core_base)
        grant_host_permission(driver, core_base)
        driver.get(panel_url(browser_name))
        wait_until(
            driver,
            PANEL_WAIT_SECONDS,
            lambda d: d.execute_script(
                "return !!document.querySelector(arguments[0]);", SCAN_BUTTON_SELECTOR
            ),
        )
        if case.blank_tab:
            reply = driver.execute_async_script(ACTIVATE_BLANK_AND_SCAN)
        else:
            reply = driver.execute_async_script(ACTIVATE_LESSON_AND_SCAN, case.page_path)
        assert not (isinstance(reply, dict) and "error" in reply), reply
        yield


def _press_stop(driver: Any) -> None:
    """Press Stop on the running scan, then wait for the strip to read the stopped state."""
    wait_until(
        driver,
        PANEL_WAIT_SECONDS,
        lambda d: d.execute_script(
            "return !!document.querySelector(arguments[0]);", STOP_BUTTON_SELECTOR
        ),
    )
    driver.execute_script("document.querySelector(arguments[0]).click();", STOP_BUTTON_SELECTOR)
    wait_until(
        driver,
        PANEL_WAIT_SECONDS,
        lambda d: d.execute_script(
            "const el = document.querySelector(arguments[0]); return !!el && el.textContent.trim() === arguments[1];",
            STRIP_STATE_SELECTOR,
            STOPPED_TEXT,
        ),
    )


def _wait_for_state(driver: Any, case: ScanCase) -> None:
    """Wait for the state's text and assert it is there: in the row for a row case, else in the whole body."""
    if case.press_stop:
        _press_stop(driver)
    if case.row_selector is not None:
        wait_until(
            driver,
            PANEL_WAIT_SECONDS,
            lambda d: d.execute_script(
                "const el = document.querySelector(arguments[0]);"
                " return !!el && el.textContent.includes(arguments[1]);",
                case.row_selector,
                case.expected_text,
            ),
        )
        row_text = driver.execute_script(
            "return document.querySelector(arguments[0]).textContent;", case.row_selector
        )
        assert case.expected_text in row_text, f"{case.expected_text!r} not shown in {case.row_selector}"
        if case.definition_text is not None:
            wait_text(driver, DEFINITION_SELECTOR, case.definition_text)
            definition = driver.execute_script(
                "return document.querySelector(arguments[0]).textContent;", DEFINITION_SELECTOR
            )
            assert case.definition_text in definition, f"{case.definition_text!r} not shown in {DEFINITION_SELECTOR}"
        return
    wait_text(driver, "body", case.expected_text)
    body_text = driver.execute_script("return document.body.textContent;")
    assert case.expected_text in body_text, f"{case.expected_text!r} not shown in the panel"
    for selector in case.selectors:
        wait_until(
            driver,
            PANEL_WAIT_SECONDS,
            lambda d, css=selector: d.execute_script(
                "return !!document.querySelector(arguments[0]);", css
            ),
        )


@pytest.mark.parametrize("color_scheme", PLAN.schemes, indirect=True)
@pytest.mark.parametrize("size", PLAN.sizes, ids=lambda size: f"{size[0]}x{size[1]}")
@pytest.mark.parametrize("screen", list(SCAN_CASES))
def test_scan_state_shot(
    browser_name: str,
    color_scheme: str,
    size: tuple[int, int],
    screen: str,
    driver: Any,
    page_server: str,
) -> None:
    width, height = size
    force_scheme(driver, browser_name, color_scheme)
    set_viewport(driver, width, height)
    case = SCAN_CASES[screen]
    with _scanned_panel(driver, browser_name, page_server, case):
        _wait_for_state(driver, case)
        for selector in case.selectors:
            assert_selector_inside_window(driver, selector)
        assert page_matches_scheme(driver, color_scheme), (
            f"{browser_name} page does not report prefers-color-scheme: {color_scheme}"
        )
        saved = shoot(driver, f"{screen}-{color_scheme}", browser_name, width)
    if os.environ.get(SHOTS_DIR_ENV):
        assert saved is not None and saved.is_file(), f"no shot written for {screen}-{color_scheme}"
    else:
        assert saved is None, "shoot wrote a file although the shots directory is unset"


def test_scan_state_ids_are_covered() -> None:
    # Every new scan screen has a case or a reason: a dropped case must fail here, not vanish from the run.
    assert_group_ids_covered(SCAN_CASES, UNREACHABLE, GROUP_IDS)
