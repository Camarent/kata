"""Browser proof of the streamed page scan: chunk progress, failed-chunk retry, stop and re-scan.

The built extension runs in a real browser against the stub core (stub_core.py, scan_job_routes). The
page is the fixture pages/scan_quality.html: one h1 and three h2 sections, so the classifier picks three
chunks (index 0 "Heat", 1 "memory", 2 "disk"). C1 starts the scan from the floating menu (real mouse
input): the float shows its chunk line and provider and model. C2 to C4 start it from the panel's Scan
page button, because the scan strip only follows a scan the panel started. Each chunk's highlight shows
on the page as soon as the chunk is done.

Timing: the failed chunk's job fails at once (a timed-out job would take two 30 s waits). Runs once per
browser (browser_name param, see conftest.py); nothing here reaches beyond 127.0.0.1, and the stub, the
panel and the page tabs are closed at the end.
"""

from __future__ import annotations

import re
import time
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

import pytest

from browser.panel_page import PANEL_WAIT_SECONDS, deep_exists, deep_find, open_panel, panel_url
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import JOB_FAILED, scan_job_routes, stub_core
from browser.waits import wait_until

PAGE_PATH = "/scan_quality.html"
SCAN_BUTTON_SELECTOR = "section.scan-results button.scan-page"
FLOAT_EXPANDED_SELECTOR = ".kata-float[data-screen='pin']"
FLOAT_MENU_TOGGLE_SELECTOR = ".kata-float .pinwrap .pinbtn"
FLOAT_SCAN_SELECTOR = ".card-main .scan"
FLOAT_STOP_SELECTOR = ".card-scan .stop"
FLOAT_SCAN_STATUS_SELECTOR = ".card-scan .status"
FLOAT_SCAN_MODEL_SELECTOR = ".card-scan .scan-model"
# A panel-started scan never opens the card's scan screen, so the done waits read the bar root's
# data-scan, which the pin sets from every scan on the tab whether the card or the panel started it.
FLOAT_SCAN_DONE_SELECTOR = ".kata-float[data-scan='done']"
# Centre of the element in viewport CSS pixels, plus its size: a hidden (display none) element has no size.
CENTER_SCRIPT = (
    "const r = arguments[0].getBoundingClientRect();"
    "return {x: r.left + r.width / 2, y: r.top + r.height / 2, width: r.width, height: r.height};"
)
VIEWPORT = (1280, 800)
# The merge gate runs this file while the pytest and extension jobs load the box, and firefox is the
# slower browser there: these waits need headroom for that, not just for an idle box.
SCAN_WAIT_SECONDS = 40
FLOAT_WAIT_SECONDS = 40
FAILED_CHUNK_WAIT_SECONDS = 60
RETRY_WAIT_SECONDS = 240
PROVIDER = "stub-provider"
MODEL = "stub-model"
CHUNK_WORDS = ("Heat", "memory", "disk")
POSTED_JOB = "POST /jobs"
JOB_POLL = "GET /jobs/"
# Quiet window that proves the held job's poll loop exited: while a job runs, the extension polls
# GET /jobs/<id> every POLL_MS (500 ms, extension/src/config.ts). A window far longer than that with
# no new poll means the scan ended (the abort stops the loop: no further job poll starts).
POLL_QUIET_SECONDS = 5.0
# Deadline for that quiet window after the stop click. A real cancel stops polls within one poll
# interval, so the window closes in about POLL_QUIET_SECONDS. Without the cancel, polls run until the job's
# MAX_WAIT_MS (30 s), so this deadline fails first.
CANCEL_QUIET_WAIT_SECONDS = 15
# The topic id of CLASSIFY_OUTPUT: the "I know this" PUT goes to /marks/<topic id>.
MARK_PATH = "/marks/1"
KNOW_THIS_TEXT = "I know this"
CLASSIFY_OUTPUT = {
    "areaId": 1,
    "topicId": 1,
    "area": "physics",
    "topic": "Virtual machines",
    "candidates": [],
    "picks": [0, 1, 2],
}
# The cached classification (GET /scan/classification answers it, so the scan skips classify).
CACHED_CLASSIFICATION = {
    "area_id": 1,
    "topic_id": 1,
    "area": "physics",
    "topic": "Virtual machines",
    "candidates": [],
}
# Makes the fixture tab active (the background scans and retries the active tab). The arguments are the
# page path; the last argument of execute_async_script is the callback.
ACTIVATE_PAGE = """
const done = arguments[arguments.length - 1];
const pagePath = arguments[0];
(async () => {
  const tabs = await chrome.tabs.query({});
  const page = tabs.find((tab) => tab.url && tab.url.endsWith(pagePath));
  if (!page) throw new Error("scan page tab not found");
  await chrome.tabs.update(page.id, { active: true });
  return true;
})().then(() => done({ ok: true }), (err) => done({ error: String(err) }));
"""
# Makes the fixture tab active, then clicks the panel element `selector` (the arguments are the page path
# and the selector).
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
# The scan strip of the panel: its state text, the chunk text, the model text and whether Stop shows.
STRIP_SCRIPT = """
const text = (selector) => document.querySelector(selector)?.textContent ?? null;
return {
  state: text(".scan-strip-state"),
  chunk: text(".scan-strip-chunk"),
  model: text(".scan-strip-model"),
  running: document.querySelector(".scan-stop") !== null,
};
"""
# The float's running line past chunk 1 of 3: chunks 2 and 3 are in flight together, so either may show.
CHUNK_PAST_FIRST_RE = re.compile(r"chunk [23] of 3")
FAILED_REASONS_SCRIPT = "return [...document.querySelectorAll('.scan-failed-chunk .scan-failed-reason')].map((n) => n.textContent);"
# The text of every result row of the scan results, concept and topic rows alike (both carry li.rrow).
ROW_TEXTS_SCRIPT = "return [...document.querySelectorAll('section.scan-results li.rrow')].map((n) => n.textContent);"
# The text of every concept result row. The Knowledge summary's topic rows also carry li.rrow, but they
# hold a .cnt count and no concept, so they are left out.
CONCEPT_ROW_TEXTS_SCRIPT = (
    "return [...document.querySelectorAll('section.scan-results li.rrow:not(:has(.cnt))')]"
    ".map((n) => n.textContent);"
)
# Result rows whose state badge says known.
KNOWN_ROW_TEXTS_SCRIPT = (
    "return [...document.querySelectorAll('section.scan-results li.rrow')]"
    ".filter((n) => n.querySelector('wa-badge.known') !== null).map((n) => n.textContent);"
)
HIGHLIGHT_WORDS_SCRIPT = (
    "return [...document.querySelectorAll('span.hl')].map((node) => node.textContent);"
)
# Clicks the "I know this" button of the first result row; False when there is none.
MARK_KNOWN_SCRIPT = """
const label = arguments[0];
const row = document.querySelector("section.scan-results li.rrow");
const button = row && [...row.querySelectorAll("button, wa-button")].find((node) => node.textContent.trim() === label);
if (!button) return false;
button.click();
return true;
"""
RETRY_BUTTON_SELECTOR = ".scan-retry"
CLICK_SCRIPT = """
const node = document.querySelector(arguments[0]);
if (!node) return false;
node.click();
return true;
"""


@dataclass(frozen=True)
class _Tabs:
    """The window handles of the fixture page tab and of the panel tab."""

    page: str
    panel: str


def _concept(word: str, state: str) -> dict[str, Any]:
    return {
        "word": word,
        "conceptId": 7,
        "label": word.capitalize(),
        "definition": f"what {word} means",
        "state": state,
        "candidates": [],
    }


def _chunk_output(chunk: int, state: str = "new") -> dict[str, Any]:
    # The core answers the chunk index as the block id; provider and model come with every extract output.
    block = {"blockId": chunk, "concepts": [_concept(CHUNK_WORDS[chunk], state)]}
    return {"blocks": [block], "provider": PROVIDER, "model": MODEL}


def _open_tabs(driver: Any, browser_name: str, page_server: str) -> _Tabs:
    """Open the fixture page, then the panel in a new tab; the page tab stays the window's first tab."""
    driver.get(f"{page_server}{PAGE_PATH}")
    page = driver.current_window_handle
    driver.switch_to.new_window("tab")
    panel = driver.current_window_handle
    open_panel(driver, browser_name)
    return _Tabs(page=page, panel=panel)


def _in_window(driver: Any, handle: str, script: str, *args: Any) -> Any:
    driver.switch_to.window(handle)
    return driver.execute_script(script, *args)


def _activate_page(driver: Any, tabs: _Tabs) -> None:
    """Make the fixture tab the active tab (from the panel tab), then leave the page tab selected."""
    driver.switch_to.window(tabs.panel)
    reply = driver.execute_async_script(ACTIVATE_PAGE, PAGE_PATH)
    assert not (isinstance(reply, dict) and "error" in reply), reply
    driver.switch_to.window(tabs.page)


def _seed(driver: Any, base_url: str) -> None:
    seed_session(driver, base_url)
    grant_host_permission(driver, base_url)


def _start_panel_scan(
    driver: Any, browser_name: str, base_url: str, tabs: _Tabs, received: list[str]
) -> None:
    """Seed the session, reload the panel, and start a scan of the fixture page from the panel.

    Returns once the scan's first job POST reached the core (`received` is the stub_core request list)."""
    _seed(driver, base_url)
    driver.switch_to.window(tabs.panel)
    driver.get(panel_url(browser_name))
    # The full gate loads the box while this runs and firefox is the slower browser there: the panel
    # reload needs the same headroom as the scan waits, not the short idle-box panel wait.
    wait_until(
        driver,
        SCAN_WAIT_SECONDS,
        lambda d: d.execute_script(f"return !!document.querySelector('{SCAN_BUTTON_SELECTOR}')"),
    )
    # Only POST /jobs counts: the panel's GET polls (health, cached classification) are requests too.
    jobs_before = received.count(POSTED_JOB)
    reply = driver.execute_async_script(ACTIVATE_PAGE_AND_CLICK, PAGE_PATH, SCAN_BUTTON_SELECTOR)
    assert not (isinstance(reply, dict) and "error" in reply), reply
    # The background scans the active tab, and a later switch_to.window makes the panel tab active again:
    # stay off the panel until the first job is posted, which is after the active-tab check.
    wait_until(driver, SCAN_WAIT_SECONDS, lambda _d: received.count(POSTED_JOB) > jobs_before)


def _strip(driver: Any, tabs: _Tabs) -> dict[str, Any]:
    return _in_window(driver, tabs.panel, STRIP_SCRIPT)


def _wait_strip(driver: Any, tabs: _Tabs, condition: Any, what: str, seconds: float) -> None:
    """Wait until condition holds for the panel strip reading; on timeout fail with that reading."""
    # Imported here: the driver fixture skips first when selenium is missing.
    from selenium.common.exceptions import TimeoutException

    try:
        wait_until(driver, seconds, lambda d: condition(_strip(d, tabs)))
    except TimeoutException as err:
        raise AssertionError(f"timed out waiting for {what}; strip={_strip(driver, tabs)}") from err


def _wait_rows(driver: Any, tabs: _Tabs, count: int, seconds: float) -> None:
    """Wait until the panel shows count concept rows; on timeout fail with the rows and strip read then."""
    from selenium.common.exceptions import TimeoutException

    try:
        wait_until(
            driver,
            seconds,
            lambda d: len(_in_window(d, tabs.panel, CONCEPT_ROW_TEXTS_SCRIPT)) == count,
        )
    except TimeoutException as err:
        rows = _in_window(driver, tabs.panel, CONCEPT_ROW_TEXTS_SCRIPT)
        raise AssertionError(
            f"timed out waiting for {count} result rows; rows={rows}; strip={_strip(driver, tabs)}"
        ) from err


def _poll_count(received: list[str]) -> int:
    """How many job status polls (GET /jobs/<id>) the stub core has received so far."""
    return sum(1 for request in received if request.startswith(JOB_POLL))


def _scan_ended_condition(received: list[str]) -> Any:
    """Wait condition, true once the scan's job polls have been quiet for POLL_QUIET_SECONDS.

    Core-side scan-end signal: an aborted scan starts no further job poll (conceptScan waitForOutput),
    so GET /jobs/ requests stop for good. A poll that kept running after the cancel would move the
    count every poll interval, so the window never closes and the wait times out. The panel strip is
    not read here: it lives in a background tab while the page scans, and its redraw lags under load."""
    state = {"count": -1, "since": 0.0}

    def quiet(_d: Any) -> bool:
        count = _poll_count(received)
        now = time.monotonic()
        if count != state["count"]:
            state["count"] = count
            state["since"] = now
        return count >= 1 and now - state["since"] >= POLL_QUIET_SECONDS

    return quiet


def _mouse_click(driver: Any, browser_name: str, css: str) -> bool:
    """Click the visible float element matching css with real input; False while it is missing or hidden."""
    # Imported here: the driver fixture skips first when selenium is missing.
    from selenium.webdriver.common.action_chains import ActionChains

    element = deep_find(driver, css)
    if element is None:
        return False
    center = driver.execute_script(CENTER_SCRIPT, element)
    if center["width"] <= 0 or center["height"] <= 0:
        return False
    if browser_name == "chrome":
        for kind, buttons in (("mousePressed", 1), ("mouseReleased", 0)):
            driver.execute_cdp_cmd(
                "Input.dispatchMouseEvent",
                {
                    "type": kind,
                    "x": center["x"],
                    "y": center["y"],
                    "button": "left",
                    "buttons": buttons,
                    "clickCount": 1,
                },
            )
    else:
        ActionChains(driver).move_to_element(element).click().perform()
    return True


def _float_text(driver: Any, css: str) -> str:
    element = deep_find(driver, css)
    if element is None:
        return ""
    return str(driver.execute_script("return arguments[0].textContent", element) or "")


def _float_done(driver: Any, tabs: _Tabs) -> bool:
    """True once the float (in the page tab) shows the scan done."""
    driver.switch_to.window(tabs.page)
    return deep_exists(driver, FLOAT_SCAN_DONE_SELECTOR)


def test_scan_quality_streams_chunk_and_strip(
    driver: Any, browser_name: str, page_server: str
) -> None:
    """C1: the floating menu starts the scan; chunk 1 shows on the page while chunk 2 runs; the float shows chunk 2 of 3."""
    driver.set_window_size(*VIEWPORT)
    tabs = _open_tabs(driver, browser_name, page_server)
    bodies: list[str] = []
    routes = scan_job_routes(
        bodies,
        CLASSIFY_OUTPUT,
        lambda chunk, _attempt: _chunk_output(chunk) if chunk == 0 else None,
    )
    with stub_core(routes, bodies=bodies) as base_url:
        _seed(driver, base_url)
        # The panel was opened before the session existed: reload it so its strip hears the progress.
        driver.switch_to.window(tabs.panel)
        driver.get(panel_url(browser_name))
        wait_until(
            driver,
            PANEL_WAIT_SECONDS,
            lambda d: d.execute_script(
                f"return !!document.querySelector('{SCAN_BUTTON_SELECTOR}')"
            ),
        )
        _activate_page(driver, tabs)
        # The page loads its float after the session is seeded, so reload the page tab first.
        driver.refresh()
        wait_until(driver, FLOAT_WAIT_SECONDS, lambda d: deep_exists(d, FLOAT_EXPANDED_SELECTOR))
        # The card is closed at first: the mascot opens it, then the card's scan button starts the scan.
        wait_until(
            driver,
            FLOAT_WAIT_SECONDS,
            lambda d: _mouse_click(d, browser_name, FLOAT_MENU_TOGGLE_SELECTOR),
        )
        wait_until(
            driver, FLOAT_WAIT_SECONDS, lambda d: _mouse_click(d, browser_name, FLOAT_SCAN_SELECTOR)
        )
        wait_until(
            driver,
            FLOAT_WAIT_SECONDS,
            # Extract chunks run in parallel (SCAN_EXTRACT_WINDOW), so the float reads the latest of chunks 2 and 3.
            lambda d: (
                CHUNK_PAST_FIRST_RE.search(_float_text(d, FLOAT_SCAN_STATUS_SELECTOR)) is not None
            ),
        )
        # Provider and model come with the chunk answers: the float and the panel strip both show them.
        # The model line arrives with a chunk answer, which may land after the running chunk shows: wait for it.
        wait_until(
            driver,
            FLOAT_WAIT_SECONDS,
            lambda d: (
                PROVIDER in _float_text(d, FLOAT_SCAN_MODEL_SELECTOR)
                and MODEL in _float_text(d, FLOAT_SCAN_MODEL_SELECTOR)
            ),
        )
        float_model = _float_text(driver, FLOAT_SCAN_MODEL_SELECTOR)
        assert PROVIDER in float_model and MODEL in float_model, float_model
        assert "Heat" in _in_window(driver, tabs.page, HIGHLIGHT_WORDS_SCRIPT)
        wait_until(
            driver,
            SCAN_WAIT_SECONDS,
            lambda d: _strip(d, tabs)["chunk"] == "1 of 3 done",
        )
        wait_until(
            driver,
            SCAN_WAIT_SECONDS,
            lambda d: (
                PROVIDER in (_strip(d, tabs)["model"] or "")
                and MODEL in (_strip(d, tabs)["model"] or "")
            ),
        )
        strip_model = _strip(driver, tabs)["model"] or ""
        assert PROVIDER in strip_model and MODEL in strip_model, strip_model
        # The float lives in the page tab: go back to it before pressing its Stop.
        driver.switch_to.window(tabs.page)
        wait_until(
            driver, FLOAT_WAIT_SECONDS, lambda d: _mouse_click(d, browser_name, FLOAT_STOP_SELECTOR)
        )


def test_failed_chunk_shows_one_row_then_retry_clears_it(
    driver: Any, browser_name: str, page_server: str
) -> None:
    """C2: chunk 3's job fails; one failed-chunk row, no topic row; Retry succeeds and the row goes."""
    driver.set_window_size(*VIEWPORT)
    tabs = _open_tabs(driver, browser_name, page_server)
    bodies: list[str] = []
    received: list[str] = []

    def extract(chunk: int, attempt: int) -> Mapping[str, Any] | None:
        # Chunk 3 (index 2): its first extract job fails at once, the retry's job answers. A job that only
        # times out takes two 30 s waits, and firefox unloads the idle background page before they end.
        if chunk == 2 and attempt == 1:
            return JOB_FAILED
        return _chunk_output(chunk)

    routes = scan_job_routes(bodies, CLASSIFY_OUTPUT, extract)
    with stub_core(routes, received=received, bodies=bodies) as base_url:
        _start_panel_scan(driver, browser_name, base_url, tabs, received)
        wait_until(
            driver,
            FAILED_CHUNK_WAIT_SECONDS,
            # A job that stores no failure code reads the unknown row of the failure table.
            lambda d: (
                _in_window(d, tabs.panel, FAILED_REASONS_SCRIPT)
                == [
                    "Scan failed for a reason we cannot show. Try again. "
                    "If it repeats, copy the details below."
                ]
            ),
        )
        # A scan with a failed chunk reads the failed state word ("Failed"), not "Done".
        # The panel strip and rows update after the float's event, so each check waits for its own state.
        _wait_strip(
            driver,
            tabs,
            lambda s: "failed" in (s["state"] or "").lower(),
            "strip shows the failed scan state",
            FAILED_CHUNK_WAIT_SECONDS,
        )
        # The pin goes done as well once the last chunk failed (checked before the retry).
        wait_until(
            driver,
            FAILED_CHUNK_WAIT_SECONDS,
            lambda d: _float_done(d, tabs),
        )
        # Chunks 1 and 2 are done: one concept row each (CONCEPT_ROW_TEXTS_SCRIPT), plus one topic row.
        _wait_rows(driver, tabs, 2, FAILED_CHUNK_WAIT_SECONDS)
        concept_rows = _in_window(driver, tabs.panel, CONCEPT_ROW_TEXTS_SCRIPT)
        assert len(concept_rows) == 2, concept_rows
        # All li.rrow rows (ROW_TEXTS_SCRIPT) are 2 concept rows + 1 topic row. The failed chunk 3 adds none:
        # a topic or concept row from it would make this total 4 and fail here.
        rows = _in_window(driver, tabs.panel, ROW_TEXTS_SCRIPT)
        assert len(rows) == 3, rows
        assert "disk" not in _in_window(driver, tabs.page, HIGHLIGHT_WORDS_SCRIPT)

        driver.switch_to.window(tabs.panel)
        posted_before = received.count(POSTED_JOB)
        reply = driver.execute_async_script(
            ACTIVATE_PAGE_AND_CLICK, PAGE_PATH, RETRY_BUTTON_SELECTOR
        )
        assert not (isinstance(reply, dict) and "error" in reply), reply
        # The background refuses a retry unless the page tab is the active one ("page changed since the
        # scan"), and every switch_to.window of a wait below makes the panel tab active again. So stay off
        # the panel until the retry's extract job POST reaches the core: the page check is behind it by then.
        wait_until(
            driver, FAILED_CHUNK_WAIT_SECONDS, lambda _d: received.count(POSTED_JOB) > posted_before
        )
        # The retry is one more extract job; its done event drops the failed-chunk row and adds the chunk's row.
        wait_until(
            driver,
            RETRY_WAIT_SECONDS,
            lambda d: _in_window(d, tabs.panel, FAILED_REASONS_SCRIPT) == [],
        )
        wait_until(
            driver,
            RETRY_WAIT_SECONDS,
            lambda d: len(_in_window(d, tabs.panel, CONCEPT_ROW_TEXTS_SCRIPT)) == 3,
        )
        # The float (in the page tab) shows the scan done once the retried chunk is in.
        wait_until(
            driver,
            RETRY_WAIT_SECONDS,
            lambda d: _float_done(d, tabs),
        )


def test_stop_ends_the_scan_and_keeps_highlights(
    driver: Any, browser_name: str, page_server: str
) -> None:
    """C3: Stop sends panel:scanCancel; the scan ends and the highlights stay.

    Cancel is proven on the core: panel:scanCancel is a runtime message that never reaches the stub, but
    the abort ends the scan's job poll loop, so GET /jobs/ requests stop. The scan ends only after the
    cancel, because chunk 1 is held, so the polls stopping shows the cancel took. The strip's stopped
    text is waited on last, after the core proof.
    """
    driver.set_window_size(*VIEWPORT)
    tabs = _open_tabs(driver, browser_name, page_server)
    bodies: list[str] = []
    received: list[str] = []
    routes = scan_job_routes(
        bodies,
        CLASSIFY_OUTPUT,
        lambda chunk, _attempt: _chunk_output(chunk) if chunk == 0 else None,
    )
    with stub_core(routes, received=received, bodies=bodies) as base_url:
        _start_panel_scan(driver, browser_name, base_url, tabs, received)
        # Chunks run one at a time and only chunk 0 is answered, so "Heat" shows once chunk 0 is done
        # while chunk 1 is in flight (held): the scan is mid-run here.
        wait_until(
            driver,
            SCAN_WAIT_SECONDS,
            lambda d: "Heat" in _in_window(d, tabs.page, HIGHLIGHT_WORDS_SCRIPT),
        )

        # The held chunk's poll loop must be running before the cancel, or the quiet check proves nothing.
        polls_before_stop = _poll_count(received)
        assert polls_before_stop >= 1, "no job poll ran before the stop click"
        # Stop sets the stopped flag and sends panel:scanCancel in one handler; the scan then ends.
        # Retry the click: the panel redraws the strip, so a one-shot click can miss the stop button
        # and the scan would never end.
        wait_until(
            driver,
            SCAN_WAIT_SECONDS,
            lambda d: _in_window(d, tabs.panel, CLICK_SCRIPT, ".scan-stop") is True,
        )
        # Wait on the core, not the strip: the scan ends only after the cancel, and the held chunk's
        # poll loop exiting is what proves it. The count must stay flat for POLL_QUIET_SECONDS after the click.
        wait_until(driver, CANCEL_QUIET_WAIT_SECONDS, _scan_ended_condition(received))
        # The strip's state word is "Stopped": wait for it, it redraws late.
        _wait_strip(
            driver,
            tabs,
            lambda s: "stopped" in (s["state"] or "").lower(),
            "scan stopped",
            SCAN_WAIT_SECONDS,
        )
        assert "Heat" in _in_window(driver, tabs.page, HIGHLIGHT_WORDS_SCRIPT)


def test_rescan_keeps_a_known_concept_marked(
    driver: Any, browser_name: str, page_server: str
) -> None:
    """C4: a concept marked "I know this" stays known after a second scan of the same page."""
    driver.set_window_size(*VIEWPORT)
    tabs = _open_tabs(driver, browser_name, page_server)
    bodies: list[str] = []
    received: list[str] = []
    # Every chunk answers "new": the mark has to come from the UI, not from the core.
    routes = scan_job_routes(bodies, CLASSIFY_OUTPUT, lambda chunk, _attempt: _chunk_output(chunk))
    # The classification is cached, so the re-scan skips classify and queues only its three extract jobs.
    routes["/scan/classification"] = CACHED_CLASSIFICATION
    routes[MARK_PATH] = {"status": "known"}
    with stub_core(routes, received=received, bodies=bodies) as base_url:
        _start_panel_scan(driver, browser_name, base_url, tabs, received)
        # The strip reads state Done with the stop button gone; a timeout reports the strip reading then.
        _wait_strip(
            driver,
            tabs,
            lambda s: s["state"] == "Done" and s["running"] is False,
            "first scan ended",
            SCAN_WAIT_SECONDS,
        )

        assert _in_window(driver, tabs.panel, MARK_KNOWN_SCRIPT, KNOW_THIS_TEXT) is True
        wait_until(
            driver,
            SCAN_WAIT_SECONDS,
            lambda d: len(_in_window(d, tabs.panel, KNOWN_ROW_TEXTS_SCRIPT)) == 1,
        )

        # Only POST /jobs counts: GET status polls are requests too. The re-scan's extract jobs are the new POSTs.
        posted_before = received.count(POSTED_JOB)
        reply = driver.execute_async_script(
            ACTIVATE_PAGE_AND_CLICK, PAGE_PATH, SCAN_BUTTON_SELECTOR
        )
        assert not (isinstance(reply, dict) and "error" in reply), reply
        wait_until(
            driver,
            SCAN_WAIT_SECONDS,
            lambda _d: received.count(POSTED_JOB) >= posted_before + len(CHUNK_WORDS),
        )
        # The re-scan resets the strip to running; it ends in state Done once its own replies are in.
        wait_until(
            driver,
            SCAN_WAIT_SECONDS,
            lambda d: _strip(d, tabs)["state"] == "Done" and _strip(d, tabs)["running"] is False,
        )
        # The re-scan's rows come from the core's "new" answers; only the kept mark makes one row known.
        known_rows = _in_window(driver, tabs.panel, KNOWN_ROW_TEXTS_SCRIPT)
        assert len(known_rows) == 1, known_rows
        assert "Heat" in _in_window(driver, tabs.page, HIGHLIGHT_WORDS_SCRIPT)


class _StripDriver:
    """A fake driver: the window switch does nothing and every script reads the same strip."""

    def __init__(self, strip: dict[str, Any]) -> None:
        self._strip = strip
        self.switch_to = self

    def window(self, handle: str) -> None:
        return None

    def execute_script(self, script: str, *args: Any) -> dict[str, Any]:
        return self._strip


def test_strip_wait_timeout_reports_the_strip_text() -> None:
    """A strip wait that never holds fails, and the message carries the strip text read at the timeout."""
    strip = {"state": "Scanning", "chunk": "chunk 2 of 3", "model": None, "running": True}
    driver = _StripDriver(strip)
    tabs = _Tabs(page="page", panel="panel")
    with pytest.raises(
        AssertionError, match="timed out waiting for first scan ended; strip=.*chunk 2 of 3"
    ) as info:
        _wait_strip(
            driver,
            tabs,
            lambda s: s["chunk"] == "chunk 9 of 9",
            "first scan ended",
            0.2,
        )
    assert "Scanning" in str(info.value)
