"""Browser proof of the scan, highlights, hover Known and Review on the sample lesson page.

The built extension runs in a real browser against the stub core (stub_core.py, scan_job_routes). The page
is the fixture pages/scan_quality.html: one h1 and three h2 sections, each with one paragraph holding its
word (Heat, memory, disk), so the classifier picks three chunks and each paragraph is one chunk; the scan
classifies the chunk heads first, then extracts one job per chunk. The scan starts from the panel's Scan
page button. C1: the first chunk's word shows as a highlight carrying its concept id, the hover menu opens
on it, its Known icon button (found by aria-label) marks the concept, the panel's Review tab lists the row
in state Known, and the pin Undo puts it back. C2: the paragraph boxes do not move when the highlights show
or the menu opens. C3: a paragraph appended after the scan triggers the debounced rescan, and the Review
tab still lists the row as Known.

Runs once per browser (browser_name param, see conftest.py); nothing here reaches beyond 127.0.0.1, and the
stub, the panel and the page tabs are closed at the end.
"""

from __future__ import annotations

import json
from typing import Any

import pytest

from browser.panel_page import (
    PANEL_WAIT_SECONDS,
    deep_click,
    deep_exists,
    deep_find,
    open_panel,
    panel_url,
)
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import scan_job_routes, stub_core

# Selenium is an optional extra (requirements-browser.txt): resolve it once here instead of on
# every wait; the driver fixture skips too when it is missing.
webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")

PAGE_PATH = "/scan_quality.html"
SCAN_BUTTON_SELECTOR = "section.scan-results button.scan-page"
FLOAT_EXPANDED_SELECTOR = ".kata-float[data-screen='pin']"
HOVER_POPOVER_SELECTOR = ".hl-hover-menu"
# The Known icon button of the hover menu, found by its aria-label.
HOVER_KNOWN_SELECTOR = '.hl-hover-menu button[aria-label="Known"]'
PIN_TOGGLE_SELECTOR = ".kata-float .pinwrap .pinbtn"
PIN_UNDO_SELECTOR = ".menu-undo"
SCAN_TAB_SELECTOR = "nav.tabs wa-tab.tab-scan"
REVIEW_TAB_SELECTOR = "nav.tabs wa-tab.tab-review"
VIEWPORT = (1280, 800)
SCAN_WAIT_SECONDS = 40
HOVER_WAIT_SECONDS = 20
RESCAN_WAIT_SECONDS = 60
# Concept id of the first word (Heat); every chunk answers it, like the reference scan-quality test.
CONCEPT_ID = 7
CONCEPT_ID_TEXT = str(CONCEPT_ID)
# The mark route of the concept: the hover Known icon and the pin Undo PUT here.
MARK_PATH = f"/concepts/{CONCEPT_ID}/mark"
CHUNK_WORDS = ("Heat", "memory", "disk")
PROVIDER = "stub-provider"
MODEL = "stub-model"
POSTED_JOB = "POST /jobs"
CLASSIFY_OUTPUT = {
    "areaId": 1,
    "topicId": 1,
    "area": "physics",
    "topic": "Virtual machines",
    "candidates": [],
    "picks": [0, 1, 2],
}
# The cached classification (GET /scan/classification answers it, so the rescan skips classify).
CACHED_CLASSIFICATION = {
    "area_id": 1,
    "topic_id": 1,
    "area": "physics",
    "topic": "Virtual machines",
    "candidates": [],
}
# Makes the fixture tab active, then clicks the panel element `selector` (the arguments are the page path
# and the selector). The last argument of execute_async_script is the callback.
ACTIVATE_PAGE_AND_CLICK = """
const done = arguments[arguments.length - 1];
const [pagePath, selector] = arguments;
(async () => {
  const tabs = await chrome.tabs.query({});
  const page = tabs.find((tab) => tab.url && tab.url.endsWith(pagePath));
  if (!page) throw new Error("scan page tab not found");
  await chrome.tabs.update(page.id, { active: true });
  const node = document.querySelector(selector);
  if (!node) throw new Error(`no element ${selector}`);
  node.click();
  return true;
})().then(() => done({ ok: true }), (err) => done({ error: String(err) }));
"""
# Clicks the panel element `selector` (the argument is the selector).
CLICK_SCRIPT = """
const node = document.querySelector(arguments[0]);
if (!node) return false;
node.click();
return true;
"""
HIGHLIGHTS_SCRIPT = (
    "return [...document.querySelectorAll('span[data-kata-hl]')]"
    ".map((node) => [node.textContent, node.getAttribute('data-kata-concept')]);"
)
# The box of each lesson paragraph (the page's p elements), in document order.
PARAGRAPH_BOXES_SCRIPT = (
    "return [...document.querySelectorAll('main p')].map((node) => {"
    "const r = node.getBoundingClientRect();"
    "return [r.left, r.top, r.width, r.height];});"
)
# Review rows whose Known state button is pressed, as text.
KNOWN_REVIEW_ROWS_SCRIPT = (
    "return [...document.querySelectorAll('li.review-row')]"
    ".filter((n) => n.querySelector('.state-button.state-known[aria-pressed=\"true\"]') !== null)"
    ".map((n) => n.textContent);"
)
# Review rows containing the word arguments[0] whose Known state button is not pressed, as text.
NOT_KNOWN_REVIEW_ROWS_SCRIPT = (
    "return [...document.querySelectorAll('li.review-row')]"
    ".filter((n) => n.textContent.includes(arguments[0])"
    " && n.querySelector('.state-button.state-known[aria-pressed=\"true\"]') === null)"
    ".map((n) => n.textContent);"
)


def _concept(word: str) -> dict[str, Any]:
    return {
        "word": word,
        "conceptId": CONCEPT_ID,
        "label": word.capitalize(),
        "definition": f"what {word} means",
        "state": "new",
        "candidates": [],
    }


def _chunk_output(chunk: int) -> dict[str, Any]:
    # One chunk per paragraph: the core answers the chunk index as the block id, with that paragraph's word.
    block = {"blockId": chunk, "concepts": [_concept(CHUNK_WORDS[chunk])]}
    return {"blocks": [block], "provider": PROVIDER, "model": MODEL}


def _mark_state(bodies: list[str]) -> str:
    # The state of the last concept mark PUT (its body is the only one with a "state" key).
    for raw in reversed(bodies):
        try:
            parsed = json.loads(raw)
        except ValueError:
            continue
        if isinstance(parsed, dict) and "state" in parsed:
            return str(parsed["state"])
    return "new"


def _mark_reply(bodies: list[str]) -> dict[str, Any]:
    state = _mark_state(bodies)
    return {
        "concept_id": CONCEPT_ID,
        "label": CHUNK_WORDS[0].capitalize(),
        "state": state,
        "evidence": "",
        "created_at": "",
        "updated_at": "",
    }


def _marks_route(bodies: list[str]) -> list[dict[str, Any]]:
    # The Review tab lists the concept marks of the caller; the stub echoes the last mark PUT.
    return [_mark_reply(bodies)]


def _lesson_check_route(bodies: list[str]) -> dict[str, Any]:
    state = _mark_state(bodies)
    return {
        "results": [
            {
                "concept_id": CONCEPT_ID,
                "label": CHUNK_WORDS[0].capitalize(),
                "state": state if state == "known" else "abstain",
                "source": "",
                "evidence": "",
            }
        ]
    }


def _wait_until(driver: Any, seconds: int, condition: Any) -> None:
    webdriver_support.WebDriverWait(driver, seconds).until(condition)


def _mouse_hover(driver: Any, selector: str) -> None:
    """Move the pointer onto the first element matching selector (real input)."""
    from selenium.webdriver.common.action_chains import ActionChains

    element = deep_find(driver, selector)
    assert element is not None, selector
    ActionChains(driver).move_to_element(element).perform()


def _hover_popover_shown(driver: Any) -> bool:
    popover = deep_find(driver, HOVER_POPOVER_SELECTOR)
    return popover is not None and bool(popover.is_displayed())


def _click(driver: Any, selector: str) -> None:
    assert driver.execute_script(CLICK_SCRIPT, selector) is True, selector


def test_scan_highlights_mark_known_and_undo_on_the_sample_page(
    driver: Any, browser_name: str, page_server: str
) -> None:
    """C1-C3: scan, highlight with concept id, hover Known, Review row Known, pin Undo, rescan keeps it."""
    driver.set_window_size(*VIEWPORT)
    driver.get(f"{page_server}{PAGE_PATH}")
    page = driver.current_window_handle
    driver.switch_to.new_window("tab")
    panel = driver.current_window_handle
    open_panel(driver, browser_name)
    bodies: list[str] = []
    received: list[str] = []
    routes = scan_job_routes(bodies, CLASSIFY_OUTPUT, lambda chunk, _attempt: _chunk_output(chunk))
    # The hover Known icon and the pin Undo both PUT the concept mark: answer with the state the request sent.
    routes[MARK_PATH] = lambda: _mark_reply(bodies)
    # The Review tab reads the concept marks and the lesson check; the rescan reuses the cached classification.
    routes["/concepts/marks"] = lambda: _marks_route(bodies)
    routes["/lesson-check"] = lambda: _lesson_check_route(bodies)
    routes["/v1/review/concepts"] = [
        {
            "concept_id": CONCEPT_ID,
            "label": CHUNK_WORDS[0].capitalize(),
            "state": "known",
            "added_at": "",
            "last_viewed_at": None,
            "relevance": 0,
        }
    ]
    routes["/scan/classification"] = CACHED_CLASSIFICATION
    with stub_core(routes, received=received, bodies=bodies) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.switch_to.window(panel)
        driver.get(panel_url(browser_name))
        _wait_until(
            driver,
            PANEL_WAIT_SECONDS,
            lambda d: d.execute_script(
                f"return !!document.querySelector('{SCAN_BUTTON_SELECTOR}')"
            ),
        )
        # C2 baseline: the paragraph boxes before any highlight shows. The page loads its float after the
        # session is seeded, so reload the page tab first.
        driver.switch_to.window(page)
        driver.refresh()
        _wait_until(driver, PANEL_WAIT_SECONDS, lambda d: deep_exists(d, FLOAT_EXPANDED_SELECTOR))
        before_boxes = driver.execute_script(PARAGRAPH_BOXES_SCRIPT)

        # Start the scan from the panel: the button click activates the page tab first.
        driver.switch_to.window(panel)
        reply = driver.execute_async_script(
            ACTIVATE_PAGE_AND_CLICK, PAGE_PATH, SCAN_BUTTON_SELECTOR
        )
        assert not (isinstance(reply, dict) and "error" in reply), reply

        # The first chunk's word shows as a highlight carrying its concept id (the reference scan-quality
        # test asserts the first chunk only too).
        driver.switch_to.window(page)

        def highlighted(d: Any) -> bool:
            found = d.execute_script(HIGHLIGHTS_SCRIPT)
            return [CHUNK_WORDS[0], CONCEPT_ID_TEXT] in [list(item) for item in found]

        _wait_until(driver, SCAN_WAIT_SECONDS, highlighted)
        highlights: list[list[str]] = driver.execute_script(HIGHLIGHTS_SCRIPT)
        assert [CHUNK_WORDS[0], CONCEPT_ID_TEXT] in highlights, highlights

        # C2: the paragraph boxes are the same with the highlights shown.
        assert driver.execute_script(PARAGRAPH_BOXES_SCRIPT) == before_boxes

        # The hover menu opens on the first highlight; its Known icon button marks the concept.
        _mouse_hover(driver, "span[data-kata-hl]")
        _wait_until(driver, HOVER_WAIT_SECONDS, _hover_popover_shown)
        assert driver.execute_script(PARAGRAPH_BOXES_SCRIPT) == before_boxes
        _wait_until(driver, HOVER_WAIT_SECONDS, lambda d: deep_click(d, HOVER_KNOWN_SELECTOR))

        # C1: the panel's Review tab lists the concept in state Known.
        driver.switch_to.window(panel)
        _wait_until(driver, PANEL_WAIT_SECONDS, lambda d: deep_click(d, REVIEW_TAB_SELECTOR))
        _wait_until(
            driver,
            SCAN_WAIT_SECONDS,
            lambda d: any(
                CHUNK_WORDS[0] in text for text in d.execute_script(KNOWN_REVIEW_ROWS_SCRIPT)
            ),
        )

        # Wait for the first scan to queue all its jobs (one classify plus one extract per chunk), so the
        # count below is the rescan's jobs only.
        _wait_until(
            driver,
            SCAN_WAIT_SECONDS,
            lambda d: received.count(POSTED_JOB) >= 1 + len(CHUNK_WORDS),
        )
        posted_before = received.count(POSTED_JOB)

        # C3: append a paragraph; the debounced rescan runs (the classification is cached, so it queues
        # one extract job per chunk) and the Review tab still lists the row as Known.
        driver.switch_to.window(page)
        driver.execute_script(
            "const p = document.createElement('p');"
            "p.textContent = 'A hotter object cools faster when the room air moves over its fins and vents.';"
            "document.querySelector('main').appendChild(p);"
        )
        _wait_until(
            driver,
            RESCAN_WAIT_SECONDS,
            lambda d: received.count(POSTED_JOB) >= posted_before + len(CHUNK_WORDS),
        )
        driver.switch_to.window(panel)
        _wait_until(driver, PANEL_WAIT_SECONDS, lambda d: deep_click(d, SCAN_TAB_SELECTOR))
        _wait_until(driver, PANEL_WAIT_SECONDS, lambda d: deep_click(d, REVIEW_TAB_SELECTOR))
        _wait_until(
            driver,
            SCAN_WAIT_SECONDS,
            lambda d: any(
                CHUNK_WORDS[0] in text for text in d.execute_script(KNOWN_REVIEW_ROWS_SCRIPT)
            ),
        )

        # The pin Undo reverts the mark: the Review tab lists the row again, not in state Known. Wait
        # for that positive row first, so the negative check below cannot pass on an empty list.
        driver.switch_to.window(page)
        _wait_until(driver, HOVER_WAIT_SECONDS, lambda d: deep_click(d, PIN_TOGGLE_SELECTOR))
        _wait_until(driver, HOVER_WAIT_SECONDS, lambda d: deep_click(d, PIN_UNDO_SELECTOR))
        driver.switch_to.window(panel)
        _wait_until(driver, PANEL_WAIT_SECONDS, lambda d: deep_click(d, SCAN_TAB_SELECTOR))
        _wait_until(driver, PANEL_WAIT_SECONDS, lambda d: deep_click(d, REVIEW_TAB_SELECTOR))
        _wait_until(
            driver,
            SCAN_WAIT_SECONDS,
            lambda d: any(d.execute_script(NOT_KNOWN_REVIEW_ROWS_SCRIPT, CHUNK_WORDS[0])),
        )
        _wait_until(
            driver,
            SCAN_WAIT_SECONDS,
            lambda d: (
                not any(
                    CHUNK_WORDS[0] in text for text in d.execute_script(KNOWN_REVIEW_ROWS_SCRIPT)
                )
            ),
        )
