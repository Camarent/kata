"""End-to-end scan truth: a .localhost tab the extension cannot see, a rescan that renames concepts,
a reload, a 404 page and a stopped scan, against the real core server, the real worker and the fake model.

Shared fixtures and helpers live in scan_e2e_support.py. Runs once per browser (browser_name param,
see conftest.py); a missing browser, driver or selenium skips that case.
"""

from __future__ import annotations

import sys
import threading
from functools import partial
from pathlib import Path
from typing import Any

import pytest

from support.fake_idp import FakeIdp
from support.scratch_db import ScratchDatabase

from browser import oidc_harness
from browser.fake_anthropic import (
    CLASSIFY_MARKER,
    EXTRACT_MARKER,
    GRAPH_MARKER,
    MATCH_MARKER,
    LinePlan,
    RecordedRequest,
    fake_anthropic,
    line_reply,
)
from browser.panel_page import PANEL_WAIT_SECONDS, deep_click, deep_exists
from browser.scan_e2e_support import (
    CONCEPT_NAMES,
    PAGE_PATH,
    PLAN,
    QUIET_WAIT_SECONDS,
    SCAN_BUTTON_SELECTOR,
    SCAN_KINDS,
    SCAN_WAIT_SECONDS,
    STRIP_STATE_SCRIPT,
    in_window,
    jobs_rows,
    open_page_and_signed_in_panel,
    quiet_condition,
    start_panel_scan,
)
from browser import scan_e2e_support
from browser.waits import wait_until

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "worker"))

# Re-exported so pytest registers the harness and scan fixtures for this module.
cfg = oidc_harness.cfg
db = oidc_harness.db
fake_idp = oidc_harness.fake_idp
oidc_core = oidc_harness.oidc_core
dev_db_env = oidc_harness.dev_db_env
browser_name = scan_e2e_support.browser_name
granted_hosts = scan_e2e_support.granted_hosts
worker = scan_e2e_support.worker

HL_SELECTOR = "span.hl"
STOP_SELECTOR = ".scan-strip button.scan-stop"
STATE_BUTTON_KNOWN = ".kata-block-menu .state-menu .state-button[aria-label='Known']"
REVIEW_TAB_SELECTOR = "nav.tabs wa-tab.tab-review"
PANEL_NAMES_SCRIPT = (
    "return [...document.querySelectorAll('section.scan-results li.graph-concept > span.nm')]"
    ".map((n) => n.textContent);"
)
# Every element matching a selector, also inside open shadow roots.
DEEP_ALL_JS = """
const found = (root, sel, out) => {
  root.querySelectorAll(sel).forEach((el) => out.push(el));
  root.querySelectorAll('*').forEach((el) => { if (el.shadowRoot) found(el.shadowRoot, sel, out); });
  return out;
};
"""
# Opens the block menu of every page block in turn and reads its concept rows (name and state), with the
# block's text and marked words.
PAGE_CONCEPTS_SCRIPT = (
    DEEP_ALL_JS
    + """
return [...document.querySelectorAll('[data-kata-block]')].map((block) => {
  block.dispatchEvent(new MouseEvent('mouseover'));
  const concepts = found(document, '.kata-block-menu .concept-row', []).map((row) => [
    row.querySelector('.menu-note').textContent,
    row.querySelector('.status-dot').dataset.state,
  ]);
  block.dispatchEvent(new MouseEvent('mouseleave'));
  // The block's words sit in its member elements: the heading and the body paragraphs of its section.
  const ids = block.getAttribute('data-kata-block').split(/\\s+/);
  const members = [...document.querySelectorAll('[data-kata-member]')].filter((m) =>
    m.getAttribute('data-kata-member').split(/\\s+/).some((id) => ids.includes(id)),
  );
  const words = members.flatMap((m) => [...m.querySelectorAll('span.hl')].map((n) => n.textContent));
  return { text: block.textContent.trim(), words, concepts };
});
"""
)
# The block element of a marked word: the block whose id its member element lists (the heading or group).
BLOCK_OF_MARK_SCRIPT = """
const member = arguments[0].closest('[data-kata-member]');
const id = member?.getAttribute('data-kata-member').split(/\\s+/)[0];
return id ? document.querySelector(`[data-kata-block~="${id}"]`) : null;
"""
# The review tab's rows: the text of each and the label of its pressed state button.
PANEL_REVIEW_SCRIPT = (
    DEEP_ALL_JS
    + """
return found(document, '.review-row', []).map((row) => ({
  text: row.textContent,
  pressed: found(row, '.state-button[aria-pressed="true"]', []).map((b) => b.getAttribute('aria-label')),
}));
"""
)
# A host name ending in .localhost: the browser resolves it to this machine; the extension's grants
# cover 127.0.0.1 only, so it has no permission for this host.
LOCALHOST_HOST = "scan.localhost"
MISSING_PATH = "/missing_404_page.html"
ERROR_PAGE_TEXT = "This page returned an error, so it cannot be scanned."
STOPPED_TEXT = "Stopped"
# Activates the tab whose address the extension cannot see (no url), then clicks the Scan page button.
ACTIVATE_HIDDEN_AND_CLICK = """
const done = arguments[arguments.length - 1];
const [selector] = arguments;
(async () => {
  const tabs = await chrome.tabs.query({});
  const page = tabs.find((tab) => !tab.url);
  if (!page) throw new Error("hidden page tab not found");
  await chrome.tabs.update(page.id, { active: true });
  const node = document.querySelector(selector);
  if (!node) throw new Error(`no element ${selector}`);
  node.click();
  return true;
})().then(() => done({ ok: true }), (err) => done({ error: String(err) }));
"""
TABS_INFO_SCRIPT = """
const done = arguments[arguments.length - 1];
chrome.tabs.query({}).then(
  (tabs) => done(tabs.map((t) => ({ url: t.url ?? null }))),
  (err) => done({ error: String(err) })
);
"""
# The block with no concept in the first reply; the second reply gives it one.
BARE_BLOCK_TEXT = "Root hairs"
# The scan_once page plus one block that names no planned concept.
RESCAN_PATH = "/scan_truth.html"
# The second scan's replies: other names for the same words, and a concept for the bare block.
PLAN_B = LinePlan(
    classify_area="Biology",
    classify_topic="Plant energy",
    extract_concepts={
        "Photosynthesis": "Light reaction",
        "Chlorophyll": "Green pigment",
        "Root hairs": "Root idea",
    },
    graph_reply="\n".join(
        [
            "TOPIC: Biology > Plant energy",
            "CONCEPT: Light reaction",
            "POINT: What does photosynthesis convert? | Light energy into chemical energy"
            " | Photosynthesis converts light energy into chemical energy | core",
            "CONCEPT: Green pigment",
            "POINT: Which light does chlorophyll absorb? | Red and blue light"
            " | Chlorophyll absorbs red and blue light | core",
        ]
    ),
    match_reply="ANSWER: same | confidence: high | reason: Both names mean one concept.",
)


def strip_done(panel: str) -> Any:
    """Wait condition: the panel's scan strip reads done."""
    return lambda d: "done" in in_window(d, panel, STRIP_STATE_SCRIPT).lower()


def wait_scan_done(driver: Any, panel: str, db: ScratchDatabase) -> None:
    """Wait for the panel to show every planned concept and the strip to read done, then for quiet jobs.

    The caller has just clicked Scan page: the driver is on the panel handle and the page tab is the active one.
    """

    def results_shown(d: Any) -> bool:
        names = d.execute_script(PANEL_NAMES_SCRIPT)
        return all(name in names for name in CONCEPT_NAMES)

    assert driver.current_window_handle == panel
    wait_until(
        driver,
        SCAN_WAIT_SECONDS,
        lambda _d: set(CONCEPT_NAMES) <= scan_e2e_support.stored_concept_names(db),
    )
    # The graph read fetches the active tab, and switch_to.window makes its tab active: poll the panel
    # without switching, so the page tab stays active until the read is over.
    wait_until(driver, SCAN_WAIT_SECONDS, results_shown)
    wait_until(driver, SCAN_WAIT_SECONDS, lambda d: "done" in d.execute_script(STRIP_STATE_SCRIPT).lower())
    wait_until(driver, QUIET_WAIT_SECONDS, quiet_condition(db))


def page_blocks(driver: Any, page: str) -> list[dict[str, Any]]:
    """Each page block with its text, marked words and its block menu's (concept name, state) rows."""
    return list(in_window(driver, page, PAGE_CONCEPTS_SCRIPT))


def page_states(driver: Any, page: str) -> set[tuple[str, str]]:
    """The (concept name, state) pairs the page shows."""
    return {
        (name, state) for block in page_blocks(driver, page) for name, state in block["concepts"]
    }


def assert_bare_block_shows_none(driver: Any, page: str) -> None:
    blocks = page_blocks(driver, page)
    bare = [block for block in blocks if block["text"] == BARE_BLOCK_TEXT]
    assert len(bare) == 1 and bare[0]["words"] == [] and bare[0]["concepts"] == [], blocks


def mark_first_concept_known(driver: Any, page: str) -> str:
    """Hover the block of the first marked word and press Known in its block menu; returns that concept's name."""
    from selenium.webdriver.common.action_chains import ActionChains

    driver.switch_to.window(page)
    wait_until(driver, PANEL_WAIT_SECONDS, lambda d: d.find_elements("css selector", HL_SELECTOR))
    mark = driver.find_element("css selector", HL_SELECTOR)
    block = driver.execute_script(BLOCK_OF_MARK_SCRIPT, mark)
    ActionChains(driver).move_to_element(block).perform()
    wait_until(driver, PANEL_WAIT_SECONDS, lambda d: deep_exists(d, STATE_BUTTON_KNOWN))
    assert deep_click(driver, STATE_BUTTON_KNOWN)
    # Close the hovered menu, so page_states opens each block's menu itself.
    driver.execute_script("arguments[0].dispatchEvent(new MouseEvent('mouseleave'));", block)
    states = page_states(driver, page)
    known = [name for name, state in states if state == "known"]
    assert len(known) == 1, states
    return str(known[0])


@pytest.mark.browser
def test_c1_localhost_tab_address_hidden_but_scan_shows_concepts(
    browser_name: str,
    driver: Any,
    page_server: str,
    db: ScratchDatabase,
    fake_idp: FakeIdp,
    oidc_core: str,
    worker: threading.Thread,
) -> None:
    requests: list[RecordedRequest] = []
    port = page_server.rsplit(":", 1)[1]
    hidden_base = f"http://{LOCALHOST_HOST}:{port}"
    with fake_anthropic(requests, answer_for=partial(line_reply, plan=PLAN)) as anthropic:
        _page, panel = open_page_and_signed_in_panel(
            driver, browser_name, hidden_base, oidc_core, fake_idp, anthropic
        )
        # The extension has no permission for scan.localhost: the page tab's address is hidden from it.
        driver.switch_to.window(panel)
        tabs_info = driver.execute_async_script(TABS_INFO_SCRIPT)
        assert isinstance(tabs_info, list), tabs_info
        page_tabs = [
            tab
            for tab in tabs_info
            if tab["url"] is None or not str(tab["url"]).startswith("chrome-extension://")
        ]
        assert page_tabs == [{"url": None}], tabs_info

        # A scan from the panel still shows the page's concepts.
        wait_until(
            driver,
            PANEL_WAIT_SECONDS,
            lambda d: d.find_elements("css selector", SCAN_BUTTON_SELECTOR),
        )
        reply = driver.execute_async_script(ACTIVATE_HIDDEN_AND_CLICK, SCAN_BUTTON_SELECTOR)
        assert reply == {"ok": True}, reply
        wait_scan_done(driver, panel, db)
    for marker in (CLASSIFY_MARKER, EXTRACT_MARKER, GRAPH_MARKER, MATCH_MARKER):
        assert any(marker in request.body for request in requests), marker


@pytest.mark.browser
def test_c2_known_concept_keeps_state_across_rescan_with_new_names(
    browser_name: str,
    driver: Any,
    page_server: str,
    db: ScratchDatabase,
    fake_idp: FakeIdp,
    oidc_core: str,
    worker: threading.Thread,
) -> None:
    requests: list[RecordedRequest] = []
    # The plan the fake answers from; switched before the second scan.
    plan = [PLAN]
    with fake_anthropic(requests, answer_for=lambda body: line_reply(body, plan[0])) as anthropic:
        page, panel = open_page_and_signed_in_panel(
            driver, browser_name, page_server, oidc_core, fake_idp, anthropic, RESCAN_PATH
        )
        start_panel_scan(driver, panel, RESCAN_PATH)
        wait_scan_done(driver, panel, db)

        # One concept is marked Known on the page.
        known = mark_first_concept_known(driver, page)
        first = page_states(driver, page)
        assert_bare_block_shows_none(driver, page)

        # The page is scanned again while the fake model gives different names.
        extracts = sum(EXTRACT_MARKER in request.body for request in requests)
        plan[0] = PLAN_B
        scan_jobs = sum(1 for _, kind, _ in jobs_rows(db) if kind in SCAN_KINDS)
        start_panel_scan(driver, panel, RESCAN_PATH)
        wait_until(
            driver,
            SCAN_WAIT_SECONDS,
            lambda _d: sum(1 for _, kind, _ in jobs_rows(db) if kind in SCAN_KINDS) > scan_jobs,
        )
        wait_until(driver, QUIET_WAIT_SECONDS, quiet_condition(db))
        wait_until(driver, SCAN_WAIT_SECONDS, strip_done(panel))

        assert sum(EXTRACT_MARKER in request.body for request in requests) > extracts
        # The page and the panel show the same concepts with the same states; the bare block shows none.
        assert page_states(driver, page) == first, page_blocks(driver, page)
        assert_bare_block_shows_none(driver, page)
        names = in_window(driver, panel, PANEL_NAMES_SCRIPT)

        # The review tab gives the panel's states.
        driver.execute_script("document.querySelector(arguments[0]).click();", REVIEW_TAB_SELECTOR)
        wait_until(driver, PANEL_WAIT_SECONDS, lambda d: d.execute_script(PANEL_REVIEW_SCRIPT))
        rows = driver.execute_script(PANEL_REVIEW_SCRIPT)
        pressed = [row["pressed"] for row in rows if known in row["text"]]
        assert pressed == [["Known"]], rows
        # The panel's scan results list the concepts the page shows.
        assert sorted(names) == sorted({name for name, _ in first}), (names, first)


@pytest.mark.browser
def test_c3_reload_restores_marks_without_new_model_requests_or_jobs(
    browser_name: str,
    driver: Any,
    page_server: str,
    db: ScratchDatabase,
    fake_idp: FakeIdp,
    oidc_core: str,
    worker: threading.Thread,
) -> None:
    requests: list[RecordedRequest] = []
    with fake_anthropic(requests, answer_for=partial(line_reply, plan=PLAN)) as anthropic:
        page, panel = open_page_and_signed_in_panel(
            driver, browser_name, page_server, oidc_core, fake_idp, anthropic
        )
        start_panel_scan(driver, panel, PAGE_PATH)
        wait_scan_done(driver, panel, db)
        mark_first_concept_known(driver, page)
        states_before = page_states(driver, page)

        requests_before = len(requests)
        rows_before = jobs_rows(db)

        # After a reload the marks return with their states.
        driver.switch_to.window(page)
        driver.refresh()
        wait_until(driver, PANEL_WAIT_SECONDS, lambda d: page_states(d, page) == states_before)
        # Past the rescan debounce: no new model request and no new job row.
        wait_until(driver, QUIET_WAIT_SECONDS, quiet_condition(db))
        assert len(requests) == requests_before, (requests_before, len(requests))
        assert jobs_rows(db) == rows_before, (rows_before, jobs_rows(db))


@pytest.mark.browser
def test_c4_404_page_shows_error_text_and_makes_no_model_request(
    browser_name: str,
    driver: Any,
    page_server: str,
    db: ScratchDatabase,
    fake_idp: FakeIdp,
    oidc_core: str,
    worker: threading.Thread,
) -> None:
    requests: list[RecordedRequest] = []
    with fake_anthropic(requests, answer_for=partial(line_reply, plan=PLAN)) as anthropic:
        _page, panel = open_page_and_signed_in_panel(
            driver, browser_name, page_server, oidc_core, fake_idp, anthropic, MISSING_PATH
        )
        start_panel_scan(driver, panel, MISSING_PATH)

        # The panel shows the error-page text.
        def error_shown(d: Any) -> bool:
            return ERROR_PAGE_TEXT in in_window(d, panel, "return document.body.textContent;")

        wait_until(driver, SCAN_WAIT_SECONDS, error_shown)
        assert requests == [], requests
        assert [row for row in jobs_rows(db) if row[1] in SCAN_KINDS] == [], jobs_rows(db)


@pytest.mark.browser
def test_c5_stop_during_scan_leaves_no_queued_or_leased_job_and_no_error(
    browser_name: str,
    driver: Any,
    page_server: str,
    db: ScratchDatabase,
    fake_idp: FakeIdp,
    oidc_core: str,
    worker: threading.Thread,
) -> None:
    requests: list[RecordedRequest] = []
    stopped = threading.Event()

    def held_answer(body: dict[str, Any]) -> str:
        """Holds the extract answer until the test has pressed Stop, so the Stop lands mid-scan."""
        if EXTRACT_MARKER in str(body.get("system") or ""):
            stopped.wait(SCAN_WAIT_SECONDS)
        return line_reply(body, PLAN)

    with fake_anthropic(requests, answer_for=held_answer) as anthropic:
        _page, panel = open_page_and_signed_in_panel(
            driver, browser_name, page_server, oidc_core, fake_idp, anthropic
        )
        try:
            start_panel_scan(driver, panel, PAGE_PATH)
            wait_until(
                driver,
                SCAN_WAIT_SECONDS,
                lambda _d: any(EXTRACT_MARKER in request.body for request in requests),
            )
            driver.switch_to.window(panel)
            wait_until(
                driver,
                PANEL_WAIT_SECONDS,
                lambda d: d.find_elements("css selector", STOP_SELECTOR),
            )
            driver.execute_script("document.querySelector(arguments[0]).click();", STOP_SELECTOR)
            wait_until(
                driver,
                PANEL_WAIT_SECONDS,
                lambda d: in_window(d, panel, STRIP_STATE_SCRIPT) == STOPPED_TEXT,
            )
        finally:
            stopped.set()
        # No job stays queued or leased, also after the held answer arrives.
        wait_until(driver, QUIET_WAIT_SECONDS, quiet_condition(db))
        rows = jobs_rows(db)
        assert len(rows) > 0, rows
        # The panel shows no error.
        errors = in_window(
            driver,
            panel,
            "return document.querySelectorAll('.scan-error-message, p.banner.err').length;",
        )
        assert errors == 0, errors
        assert in_window(driver, panel, STRIP_STATE_SCRIPT) == STOPPED_TEXT
