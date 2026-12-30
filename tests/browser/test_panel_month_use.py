"""Browser proof: the header shows the month use, and the warning words show over the limit the person set.

The stub core answers GET /usage/month with the month rows; the limit is written to extension storage
as kata.monthLimitUsd. Runs once per browser (browser_name param, see conftest.py). A missing browser,
driver or selenium skips that case; nothing here reaches beyond 127.0.0.1.

The last case is end to end against the live test server (real core and worker thread, only the provider
faked): it signs in, scans a page with several parts, sees the scan use line and the month use in the top
bar, sets a limit below the use and sees the over-limit line, then changes one block (one more extract job,
no prompt) and more blocks than the automatic limit (prompt, answer, only those parts sent).
"""

from __future__ import annotations

import json
import threading
import time
from functools import partial
from typing import Any

import pytest

from support.fake_idp import FakeIdp
from support.scratch_db import ScratchDatabase

from browser import oidc_harness, scan_e2e_support, test_panel_contrast
from browser.conftest import LOOPBACK_HOST_PATTERN
from browser.fake_anthropic import (
    EXTRACT_MARKER,
    RecordedRequest,
    fake_anthropic,
    line_reply,
)
from browser.panel_page import (
    PANEL_WAIT_SECONDS,
    deep_click,
    deep_exists,
    force_scheme,
    open_panel,
    panel_url,
)
from browser.scan_e2e_support import (
    ANTHROPIC_HOST_PATTERN,
    CONCEPT_NAMES,
    PLAN,
    QUIET_WAIT_SECONDS,
    SCAN_WAIT_SECONDS,
    STRIP_STATE_SCRIPT,
    jobs_rows,
    open_page_and_signed_in_panel,
    quiet_condition,
    start_panel_scan,
    stored_concept_names,
)
from browser.shots import save_shot, set_viewport
from browser.signed_in import SEED_SCRIPT, grant_host_permission, seed_rescan_limit, seed_session
from browser.stub_core import stub_core
from browser.waits import page_text, wait_until

# Re-exported so pytest registers the harness and scan fixtures for this module. browser_name and
# granted_hosts stay the conftest ones: the stub-core cases run in every browser.
cfg = oidc_harness.cfg
db = oidc_harness.db
fake_idp = oidc_harness.fake_idp
oidc_core = oidc_harness.oidc_core
dev_db_env = oidc_harness.dev_db_env
worker = scan_e2e_support.worker

MONTH_USE_SELECTOR = ".panel-head .month-use"
MONTH_TEXT_SCRIPT = (
    "return document.querySelector('.panel-head .month-use')?.textContent.trim() ?? '';"
)
CONNIND_SELECTOR = ".panel-head .connind"
CONNECTED_TEXT = "Connected"
MONTH_LIMIT_KEY = "kata.monthLimitUsd"
MONTH_ROUTE = "/usage/month"
# The Scan tab's line of the last scan (extension/src/scanUsage.ts).
SCAN_USE_SELECTOR = "p.scan-usage"
# A page with several parts to scan end to end.
MANY_PARTS_PAGE_PATH = "/scan_many_parts.html"
# The page-changed prompt of the content script and its yes button.
PAGE_CHANGED_SELECTOR = ".page-changed"
PAGE_CHANGED_ACTION_SELECTOR = ".page-changed .page-changed-action"
# A part is the text under one heading: one changed part, and three at once (under three headings).
CHANGE_ONE_SCRIPT = """
const p = document.createElement('p');
p.textContent = 'A new paragraph about how roots absorb water from the soil.';
document.querySelector('#lesson').appendChild(p);
"""
CHANGE_MANY_SCRIPT = """
const paragraphs = [...document.querySelectorAll('#lesson p')].slice(0, 3);
for (const p of paragraphs) p.textContent += ' This part was rewritten.';
"""
REWRITTEN_SENTENCE = "This part was rewritten."
# How the three paragraphs CHANGE_MANY_SCRIPT rewrites begin (pages/scan_many_parts.html).
REWRITTEN_STARTS = ("Photosynthesis converts", "Chlorophyll absorbs", "Stomata are")
# A limit below any money a scan records (one haiku call already costs more), so the header warns.
OVER_LIMIT_USD = 0.000001
# Spelled as the panel prints the number (JavaScript), not as Python does (1e-06).
OVER_LIMIT_WORDS = "over your limit of $0.000001"
# The test worker takes no joke fetch, so its job stays queued.
IGNORED_KINDS = ("jokes.fetch",)
# Quiet time after the prompt shows in which a wrong automatic send would queue a job.
PROMPT_QUIET_SECONDS = 3.0
# $1.24 of input and output on a priced model (sonnet 5-6: $2 and $10 per million tokens).
MONTH_ROWS = {
    "addon": [{"model": "claude-sonnet-5-6", "input_tokens": 500_000, "output_tokens": 24_000}]
}
USE_LINE = "$1.24 this month"
OVER_WORDS = "over your limit of $0.5"
HEADER_WIDTHS = (320, 360, 390)
PANEL_HEIGHT = 844
# The month use element: its text is not cut (no overflow, and it ends inside the viewport).
MONTH_USE_FIT_SCRIPT = """
const el = document.querySelector(arguments[0]);
if (!el) return null;
const box = el.getBoundingClientRect();
return {
  text: el.textContent.trim(),
  overflow: el.scrollWidth - el.clientWidth,
  right: box.right,
  viewport: window.innerWidth,
  over: el.classList.contains('over'),
};
"""


def _open_month_panel(
    driver: Any, browser_name: str, base_url: str, limit_usd: float | None
) -> None:
    open_panel(driver, browser_name)
    seed_session(driver, base_url)
    if limit_usd is not None:
        reply = driver.execute_async_script(SEED_SCRIPT, MONTH_LIMIT_KEY, limit_usd)
        if not isinstance(reply, dict) or "error" in reply:
            raise RuntimeError(f"seeding {MONTH_LIMIT_KEY} failed: {reply}")
    grant_host_permission(driver, base_url)
    driver.get(panel_url(browser_name))


def _wait_for_month_use(driver: Any) -> dict[str, Any]:
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
    wait.until(
        lambda d: d.execute_script(f"return !!document.querySelector('{MONTH_USE_SELECTOR}')")
    )
    info = driver.execute_script(MONTH_USE_FIT_SCRIPT, MONTH_USE_SELECTOR)
    assert isinstance(info, dict), info
    return info


@pytest.mark.parametrize("width", HEADER_WIDTHS)
def test_header_shows_month_use_without_cutting_text(
    browser_name: str, driver: Any, width: int
) -> None:
    set_viewport(driver, width, PANEL_HEIGHT)
    with stub_core({MONTH_ROUTE: MONTH_ROWS}) as base_url:
        _open_month_panel(driver, browser_name, base_url, None)
        info = _wait_for_month_use(driver)
        save_shot(driver, f"month-use-{browser_name}-{width}")
    assert info["text"] == USE_LINE, info
    assert info["overflow"] <= 0, info
    assert info["right"] <= info["viewport"], info
    assert info["over"] is False, info


@pytest.mark.parametrize("color_scheme", ["light", "dark"], indirect=True)
def test_header_warns_above_the_limit(browser_name: str, driver: Any, color_scheme: str) -> None:
    set_viewport(driver, HEADER_WIDTHS[-1], PANEL_HEIGHT)
    force_scheme(driver, browser_name, color_scheme)
    with stub_core({MONTH_ROUTE: MONTH_ROWS}) as base_url:
        _open_month_panel(driver, browser_name, base_url, 0.5)
        # Web Awesome fades colours in (a CSS transition); disable transitions so the computed colours are final.
        driver.execute_script(
            "const s = document.createElement('style');"
            "s.textContent = '* {transition: none !important; animation: none !important}';"
            "document.head.append(s);"
        )
        info = _wait_for_month_use(driver)
        save_shot(driver, f"month-use-over-{browser_name}-{color_scheme}")
    assert info["over"] is True, info
    assert OVER_WORDS in info["text"], info
    # The warning colour must keep WCAG AA contrast against its background in this scheme.
    observed = driver.execute_script(
        test_panel_contrast.COLOURS, {"month use": MONTH_USE_SELECTOR}, color_scheme
    )
    assert observed["scheme"], f"{browser_name} did not force prefers-color-scheme: {color_scheme}"
    elements = observed["targets"]["month use"]
    assert elements, "no element matches the month use"
    failures = []
    for element in elements:
        ratio = test_panel_contrast.contrast_ratio(
            test_panel_contrast.parse_css_rgb(element["text"]),
            test_panel_contrast.parse_css_rgb(element["background"]),
        )
        if ratio < test_panel_contrast.MIN_RATIO:
            failures.append(
                f"month use: {element['text']} on {element['background']} = {ratio:.2f}"
            )
    assert not failures, failures


def _extract_texts(requests: list[RecordedRequest]) -> list[str]:
    """The block texts of the extract requests the model received, in order."""
    texts = []
    for request in requests:
        body = json.loads(request.body)
        if EXTRACT_MARKER not in str(body.get("system") or ""):
            continue
        content = body["messages"][0]["content"]
        user = "".join(block["text"] for block in content if block.get("type") == "text")
        texts.extend(block["text"] for block in json.loads(user)["blocks"])
    return texts


def _extract_count(database: ScratchDatabase) -> int:
    """The number of extract jobs queued so far."""
    return sum(1 for _id, kind, _status in jobs_rows(database) if kind == "scan.extract")


@pytest.mark.parametrize("browser_name", ["chrome"])  # the OIDC sign-in stub is Chrome only
@pytest.mark.parametrize("granted_hosts", [[LOOPBACK_HOST_PATTERN, ANTHROPIC_HOST_PATTERN]])
def test_scan_change_ask_and_month_use(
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
            driver,
            browser_name,
            page_server,
            oidc_core,
            fake_idp,
            anthropic,
            path=MANY_PARTS_PAGE_PATH,
        )
        driver.switch_to.window(panel)
        # One changed block is sent without asking; more than this waits for the prompt.
        seed_rescan_limit(driver, 5)
        start_panel_scan(driver, panel, MANY_PARTS_PAGE_PATH)
        wait_until(
            driver,
            SCAN_WAIT_SECONDS,
            lambda _d: set(CONCEPT_NAMES) <= stored_concept_names(db),
        )
        wait_until(
            driver,
            SCAN_WAIT_SECONDS,
            lambda d: "done" in d.execute_script(STRIP_STATE_SCRIPT).lower(),
        )
        wait_until(driver, QUIET_WAIT_SECONDS, quiet_condition(db, IGNORED_KINDS))

        # The use line of the scan on the Scan tab, and the month use in the top bar.
        wait_until(
            driver, PANEL_WAIT_SECONDS, lambda d: d.find_elements("css selector", SCAN_USE_SELECTOR)
        )
        scan_line = page_text(driver, SCAN_USE_SELECTOR)
        assert scan_line.startswith("This scan:"), scan_line
        wait_until(driver, SCAN_WAIT_SECONDS, lambda d: "$" in d.execute_script(MONTH_TEXT_SCRIPT))
        month_text = driver.execute_script(MONTH_TEXT_SCRIPT)
        assert month_text.endswith("this month"), month_text

        # A limit below the month use: the header warns in words and colour.
        reply = driver.execute_async_script(SEED_SCRIPT, MONTH_LIMIT_KEY, OVER_LIMIT_USD)
        assert reply == {"ok": True}, reply
        wait_until(
            driver,
            PANEL_WAIT_SECONDS,
            lambda d: OVER_LIMIT_WORDS in d.execute_script(MONTH_TEXT_SCRIPT),
        )
        over = driver.execute_script(MONTH_USE_FIT_SCRIPT, MONTH_USE_SELECTOR)
        assert over["over"] is True, over

        # One changed block within the automatic limit: one more extract job, no prompt.
        before_one = _extract_count(db)
        driver.switch_to.window(page)
        driver.execute_script(CHANGE_ONE_SCRIPT)
        wait_until(driver, SCAN_WAIT_SECONDS, lambda _d: _extract_count(db) > before_one)
        wait_until(driver, QUIET_WAIT_SECONDS, quiet_condition(db, IGNORED_KINDS))
        assert _extract_count(db) == before_one + 1, jobs_rows(db)

        # More blocks than the limit: the prompt asks, queues nothing, and the yes sends only those parts.
        driver.switch_to.window(panel)
        seed_rescan_limit(driver, 2)
        driver.switch_to.window(page)
        before_many = _extract_count(db)
        sent_before_many = len(requests)
        driver.execute_script(CHANGE_MANY_SCRIPT)
        wait_until(driver, SCAN_WAIT_SECONDS, lambda d: deep_exists(d, PAGE_CHANGED_SELECTOR))
        time.sleep(PROMPT_QUIET_SECONDS)
        assert _extract_count(db) == before_many, (
            "the prompt waits: no job is queued before the yes"
        )
        wait_until(
            driver, PANEL_WAIT_SECONDS, lambda d: deep_click(d, PAGE_CHANGED_ACTION_SELECTOR)
        )
        wait_until(driver, SCAN_WAIT_SECONDS, lambda _d: _extract_count(db) > before_many)
        wait_until(driver, QUIET_WAIT_SECONDS, quiet_condition(db, IGNORED_KINDS))
        assert _extract_count(db) == before_many + 3, jobs_rows(db)
        sent = sorted(_extract_texts(requests[sent_before_many:]))
        assert len(sent) == len(REWRITTEN_STARTS), sent
        for start, text in zip(sorted(REWRITTEN_STARTS), sent, strict=True):
            assert start in text and REWRITTEN_SENTENCE in text, sent
