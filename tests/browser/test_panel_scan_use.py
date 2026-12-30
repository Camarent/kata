"""Browser proof: the Scan tab shows the last scan's use line with its cost.

A last-scan record is seeded into extension storage (extension/src/scanUsage.ts LAST_SCAN_USE_STORAGE_KEY);
its storage change makes the open panel re-read the line. The panel boots over the lesson page, so the record's
page matches the page the panel shows. The line is read at 390 px and at desktop width, and light and dark shots
are saved when KATA_BROWSER_SHOTS_DIR is set. Nothing here reaches beyond 127.0.0.1.
"""

from __future__ import annotations

import itertools
from typing import Any

import pytest

from browser.panel_page import force_scheme, open_panel, panel_url
from browser.shots import set_viewport, shoot
from browser.signed_in import SEED_SCRIPT, grant_host_permission, seed_session
from browser.stub_core import stub_core
from browser.waits import page_text, wait_until

LESSON_PATH = "/lesson.html"
# The storage key of the last scan's record (extension/src/scanUsage.ts LAST_SCAN_USE_STORAGE_KEY).
LAST_SCAN_USE_KEY = "kata.lastScanUse"
USAGE_SELECTOR = "p.scan-usage"
PANEL_WIDTHS = (390, 1280)
PANEL_HEIGHT = 800
# The line a record of 12 haiku calls and 800k input tokens reads as (SHIPPED_PRICES haiku input $0.1/M).
EXPECTED_LINE = "This scan: 12 calls, 800k tokens, $0.08"
# Makes the lesson tab active, then reloads the panel, so its boot read sees the lesson as the user's page.
# The reload waits a moment so the callback answers first.
ACTIVATE_LESSON_AND_RELOAD = """
const done = arguments[arguments.length - 1];
const lessonPath = arguments[0];
(async () => {
  const tabs = await chrome.tabs.query({});
  const lesson = tabs.find((tab) => tab.url && tab.url.endsWith(lessonPath));
  if (!lesson) throw new Error("lesson tab not found");
  await chrome.tabs.update(lesson.id, { active: true });
  setTimeout(() => location.reload(), 100);
})().then(() => done({ ok: true }), (err) => done({ error: String(err) }));
"""


def _record(page_key: str) -> dict[str, Any]:
    """The use of the page's last scan: 12 calls of the priced haiku model, 800k input tokens."""
    return {
        "pageKey": page_key,
        "kind": "scan",
        "rows": [
            {"model": "claude-haiku-5-5", "calls": 12, "input_tokens": 800_000, "output_tokens": 0}
        ],
    }


@pytest.mark.parametrize("color_scheme", ["light", "dark"], indirect=True)
def test_scan_line_shows_calls_tokens_and_money(
    browser_name: str, driver: Any, page_server: str, color_scheme: str
) -> None:
    pytest.importorskip("selenium.webdriver.support.ui")
    lesson_url = f"{page_server}{LESSON_PATH}"
    driver.get(lesson_url)
    driver.switch_to.new_window("tab")
    panel = driver.current_window_handle
    force_scheme(driver, browser_name, color_scheme)
    open_panel(driver, browser_name)
    with stub_core({"/concepts/marks": []}) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        for width in PANEL_WIDTHS:
            # The width is set before each boot: Firefox answers no script result on a page that reloaded itself.
            driver.switch_to.window(panel)
            driver.get(panel_url(browser_name))
            set_viewport(driver, width, PANEL_HEIGHT)
            # Marks this document, so the wait below can tell the reloaded panel from the pre-reload one.
            driver.execute_script("window.__beforeReload = true;")
            reply = driver.execute_async_script(ACTIVATE_LESSON_AND_RELOAD, LESSON_PATH)
            assert reply == {"ok": True}, reply
            # The panel reloaded by the script above boots signed in over the now-active lesson tab.
            wait_until(
                driver,
                30,
                lambda d: d.execute_script(
                    "return window.__beforeReload === undefined && !!document.querySelector('nav.tabs')"
                    " && !!document.querySelector('.conn-detail');"
                ),
            )
            # The seeded record's storage change makes the open panel read the Scan tab line. The seed repeats
            # until the line appears: the panel registers its storage listener during boot, and one seed can
            # land before that.
            # Each seed differs: Chrome fires no storage change for a value equal to the stored one.
            seeds = itertools.count()

            def seed_and_find(d: Any) -> bool:
                record = {**_record(lesson_url), "seed": f"{width}-{next(seeds)}"}
                reply = d.execute_async_script(SEED_SCRIPT, LAST_SCAN_USE_KEY, record)
                return reply == {"ok": True} and bool(
                    d.find_elements("css selector", USAGE_SELECTOR)
                )

            wait_until(driver, 30, seed_and_find)
            # Read the text in the page: the panel redraws on every storage change, which makes a held element stale.
            line = page_text(driver, USAGE_SELECTOR)
            assert line == EXPECTED_LINE, (width, line)
            assert driver.execute_script(
                f"return document.querySelector('{USAGE_SELECTOR}').getBoundingClientRect().height > 0;"
            ), width
            shoot(driver, f"panel-scan-use-{color_scheme}", browser_name, width)
