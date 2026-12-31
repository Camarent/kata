"""The learning record panel screens at 360 pixels: Today with an open lower question and the Library evidence.

Each case opens one screen at a 360 pixel wide viewport against the stub core, in light and dark, asserts the
layout (no horizontal overflow, the buttons or the evidence list inside the window, long text wrapped and not
cut, the page reports the wanted scheme), then saves the picture through tests.browser.shots.save_shot. Nothing
here reaches beyond 127.0.0.1.
"""

from __future__ import annotations

import os
from typing import Any

import pytest

from browser.panel_page import (
    PANEL_WAIT_SECONDS,
    deep_click,
    force_scheme,
    open_panel,
    page_matches_scheme,
    panel_url,
)
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import stub_core
from browser.waits import wait_until
from tests.browser.shots import SHOTS_DIR_ENV, save_shot, set_viewport

VIEWPORT_WIDTH = 360
VIEWPORT_HEIGHT = 720
CONCEPT_ID = 7
LONG_LABEL = "Sourdough starter culture kept alive for many weeks in a warm kitchen"
QUESTION = "What does a sourdough starter hand back one at a time?"
WRONG_ANSWER = "A whole loaf of bread, cut and wrapped for the table at once"
DETAIL_TEXT = "Failed a quiz on the lesson page."
TIME = "2026-12-30T10:00:00Z"
OPEN_WITH_QUESTION = {
    "id": 1,
    "concept_id": CONCEPT_ID,
    "label": LONG_LABEL,
    "kind": "quiz",
    "outcome": "wrong",
    "detail": DETAIL_TEXT,
    "asked": QUESTION,
    "answer": WRONG_ANSWER,
    "time": TIME,
}
OPEN_WITH_DETAIL = {**OPEN_WITH_QUESTION, "asked": "", "answer": "", "detail": DETAIL_TEXT}
LIST_ID = 3
REVIEW_ROW = {
    "concept_id": CONCEPT_ID,
    "label": LONG_LABEL,
    "state": "learning",
    "added_at": TIME,
    "last_viewed_at": None,
    "relevance": 0.5,
}
EVIDENCE_ITEM = {
    "id": 1,
    "kind": "lower_answer",
    "outcome": "wrong",
    "detail": DETAIL_TEXT,
    "asked": QUESTION,
    "answer": WRONG_ANSWER,
    "from_state": "known",
    "to_state": "learning",
    "time": TIME,
}
CONCEPT_RECORD = {
    "concept_id": CONCEPT_ID,
    "label": LONG_LABEL,
    "state": "learning",
    "confidence": None,
    "source": "quiz",
    "updated_at": TIME,
    "evidence": [EVIDENCE_ITEM],
}
TODAY_TAB = "nav.tabs wa-tab.tab-today"
LIBRARY_TAB = "nav.tabs wa-tab.tab-review"
EXPAND_ALL = "button.expand-all"
LOWER_ACTIONS = ".lower-question-actions > *"
LOWER_TEXT = ".lower-question h3, .lower-question p"
EVIDENCE_LIST = ".evidence-list"
EVIDENCE_TEXT = ".evidence-question, .evidence-answer"
# Measures the page and one set of boxes: horizontal overflow in pixels, whether every box lies inside the window,
# and the texts of the elements (under arguments[1]) that are wider than their box, so cut.
LAYOUT_SCRIPT = """
const win = window.innerWidth;
const boxes = [...document.querySelectorAll(arguments[0])].map((el) => el.getBoundingClientRect());
return {
  overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  count: boxes.length,
  inside: boxes.length > 0 && boxes.every((b) => b.left >= 0 && b.right <= win + 0.5),
  cut: [...document.querySelectorAll(arguments[1])]
    .filter((el) => el.scrollWidth > el.clientWidth + 1)
    .map((el) => el.textContent.trim()),
};
"""
# Wrapped long text takes more than one line: its box is taller than 1.5 font sizes.
WRAPPED_SCRIPT = """
return [...document.querySelectorAll(arguments[0])]
  .filter((el) => el.textContent.includes(arguments[1]))
  .map((el) => el.getBoundingClientRect().height > 1.5 * parseFloat(getComputedStyle(el).fontSize));
"""
# Opens the evidence of the Library row whose label is arguments[0]; true once the toggle was pressed.
TOGGLE_EVIDENCE_SCRIPT = """
const row = [...document.querySelectorAll('.review-row')].find(
  (r) => r.querySelector('.label')?.textContent.trim() === arguments[0],
);
if (!row) return false;
row.querySelector('.evidence-toggle').click();
return true;
"""
CASES = {
    "today-question": {"Today": {"/v1/learning-record/questions": [OPEN_WITH_QUESTION]}},
    "today-detail": {"Today": {"/v1/learning-record/questions": [OPEN_WITH_DETAIL]}},
    "library-evidence": {
        "Library": {
            "/v1/lists": [{"id": LIST_ID, "name": "Week 1", "item_count": 0}],
            f"/v1/lists/{LIST_ID}/items": {"items": []},
            "/concepts/marks": [],
            "/v1/review/concepts": [REVIEW_ROW],
            "/v1/learning-record/questions": [],
            f"/v1/learning-record/concepts/{CONCEPT_ID}": CONCEPT_RECORD,
        }
    },
}


def _wait_for_script(driver: Any, script: str, *args: Any) -> None:
    wait_until(driver, PANEL_WAIT_SECONDS, lambda d: d.execute_script(script, *args))


def _open_signed_in(driver: Any, browser_name: str, core_base: str) -> None:
    open_panel(driver, browser_name)
    seed_session(driver, core_base)
    grant_host_permission(driver, core_base)
    driver.get(panel_url(browser_name))
    _wait_for_script(driver, "return !!document.querySelector('nav.tabs')")


def _click(driver: Any, selector: str) -> None:
    wait_until(driver, PANEL_WAIT_SECONDS, lambda d: deep_click(d, selector))


def _show_today(driver: Any) -> None:
    _click(driver, TODAY_TAB)
    _wait_for_script(
        driver,
        "const el = document.querySelector(arguments[0]); return !!el && el.getBoundingClientRect().height > 0;",
        "section.today .lower-question h3",
    )


def _show_library_evidence(driver: Any) -> None:
    _click(driver, LIBRARY_TAB)
    _click(driver, EXPAND_ALL)
    _wait_for_script(driver, TOGGLE_EVIDENCE_SCRIPT, LONG_LABEL)
    _wait_for_script(driver, "return !!document.querySelector(arguments[0]);", EVIDENCE_LIST)


def _assert_today(driver: Any, case: str) -> None:
    layout = driver.execute_script(LAYOUT_SCRIPT, LOWER_ACTIONS, LOWER_TEXT)
    assert layout["overflow"] <= 0, (
        f"page scrolls sideways by {layout['overflow']}px at {VIEWPORT_WIDTH}px"
    )
    assert layout["count"] == 2 and layout["inside"], (
        f"lower question buttons outside the window: {layout}"
    )
    assert layout["cut"] == [], f"lower question text cut: {layout['cut']}"
    wrapped = driver.execute_script(WRAPPED_SCRIPT, "section.today .lower-question h3", LONG_LABEL)
    assert wrapped == [True], f"long concept name not wrapped: {wrapped}"
    if case == "today-question":
        shown = driver.execute_script(
            "return [...document.querySelectorAll('section.today .lower-question p')].map((p) => p.textContent.trim());"
        )
        assert WRONG_ANSWER in " ".join(shown), f"failed answer not shown: {shown}"
        answer = driver.execute_script(WRAPPED_SCRIPT, "section.today .lower-question p", WRONG_ANSWER)
        assert answer == [True], f"long failed answer not wrapped: {answer}"


def _assert_library(driver: Any) -> None:
    layout = driver.execute_script(LAYOUT_SCRIPT, EVIDENCE_LIST, EVIDENCE_TEXT)
    assert layout["overflow"] <= 0, (
        f"page scrolls sideways by {layout['overflow']}px at {VIEWPORT_WIDTH}px"
    )
    assert layout["count"] == 1 and layout["inside"], f"evidence list outside the window: {layout}"
    assert layout["cut"] == [], f"evidence text cut: {layout['cut']}"
    wrapped = driver.execute_script(WRAPPED_SCRIPT, ".evidence-answer", WRONG_ANSWER)
    assert wrapped == [True], f"long evidence answer not wrapped: {wrapped}"


@pytest.mark.parametrize("color_scheme", ["light", "dark"], indirect=True)
@pytest.mark.parametrize("case", list(CASES))
def test_learning_record_fits_360_pixels(
    browser_name: str,
    color_scheme: str,
    driver: Any,
    case: str,
) -> None:
    ((screen, routes),) = CASES[case].items()
    force_scheme(driver, browser_name, color_scheme)
    set_viewport(driver, VIEWPORT_WIDTH, VIEWPORT_HEIGHT)
    with stub_core(routes) as core_base:
        _open_signed_in(driver, browser_name, core_base)
        if screen == "Today":
            _show_today(driver)
        else:
            _show_library_evidence(driver)
        assert page_matches_scheme(driver, color_scheme), (
            f"{browser_name} page does not report prefers-color-scheme: {color_scheme}"
        )
        if screen == "Today":
            _assert_today(driver, case)
        else:
            _assert_library(driver)
        saved = save_shot(driver, f"learning-{case}-{color_scheme}-{browser_name}-{VIEWPORT_WIDTH}")
    # Without SHOTS_DIR_ENV save_shot writes nothing by design; with it set, the picture must exist.
    if os.environ.get(SHOTS_DIR_ENV):
        assert saved is not None and saved.is_file(), f"no shot written for {case}-{color_scheme}"
