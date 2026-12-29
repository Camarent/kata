"""Browser proof: after the background lost its watch, the panel still shows a stored failed part with Retry.

The stored scan state is seeded into extension storage and no scan runs, which is what a restarted background
finds. The panel then boots over the lesson page. Nothing here reaches beyond 127.0.0.1.
"""

from __future__ import annotations

from typing import Any

import pytest

from browser.panel_page import PANEL_WAIT_SECONDS, force_scheme, open_panel, panel_url
from browser.shots import set_viewport, shoot
from browser.signed_in import SEED_SCRIPT, grant_host_permission, seed_session
from browser.stub_core import stub_core
from browser.waits import wait_until

LESSON_PATH = "/lesson.html"
# The storage key of the scan-state list (extension/src/scanStateStore.ts SCAN_STATE_KEY).
SCAN_STATE_KEY = "scanState"
FAILED_ROW_SELECTOR = "li.scan-failed-chunk"
RETRY_SELECTOR = f"{FAILED_ROW_SELECTOR} .scan-retry"
PANEL_WIDTHS = (390, 1280)
PANEL_HEIGHT = 800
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


def _stored_state(page_key: str) -> list[dict[str, Any]]:
    """The scan state of one page: its first part done, its second failed."""
    return [
        {
            "pageKey": page_key,
            "target": None,
            "startedByPerson": True,
            "blockIds": [],
            "parts": [
                {"chunkId": 0, "state": "done"},
                {"chunkId": 1, "state": "failed", "code": "relay_timeout"},
            ],
            "sentWithoutAsking": [],
        }
    ]


@pytest.mark.parametrize("color_scheme", ["light", "dark"], indirect=True)
def test_failed_part_shows_after_the_background_restarts(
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
        reply = driver.execute_async_script(SEED_SCRIPT, SCAN_STATE_KEY, _stored_state(lesson_url))
        assert reply == {"ok": True}, reply
        # The width is set before each boot: Firefox answers no script result on a page that reloaded itself.
        for width in PANEL_WIDTHS:
            # The last pass left the lesson tab active: a background tab does not take a new viewport size.
            driver.switch_to.window(panel)
            driver.get(panel_url(browser_name))
            set_viewport(driver, width, PANEL_HEIGHT)
            reply = driver.execute_async_script(ACTIVATE_LESSON_AND_RELOAD, LESSON_PATH)
            assert reply == {"ok": True}, reply
            wait_until(
                driver,
                PANEL_WAIT_SECONDS,
                lambda d: d.find_elements("css selector", RETRY_SELECTOR),
            )
            assert driver.find_element("css selector", FAILED_ROW_SELECTOR).is_displayed(), width
            assert driver.find_element("css selector", RETRY_SELECTOR).is_displayed(), width
            shoot(driver, f"panel-restored-scan-{color_scheme}", browser_name, width)
