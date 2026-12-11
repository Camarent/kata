"""Browser proof: the exam mode switch starts a session, the pin dot shows on a page, a radio question is recorded, and end clears the dot.

The built extension runs against the stub core. The real switch in the side panel (class exam-mode-switch)
starts exam mode: the stub answers the session, the pin dot (class pin-exam-dot) shows on a content page, and
a radio question added to that page posts exactly one signal. No span.hl highlight mark exists while exam mode
is on. Clicking the switch again ends the session: the dot goes and the result screen heading shows.

Runs once per browser (browser_name param, see conftest.py); a missing browser, driver or selenium skips that
case, and nothing here reaches beyond 127.0.0.1.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from browser.panel_page import deep_exists, open_panel, panel_url
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import stub_core

SAMPLE_PATH = "/hover.html"
WAIT_SECONDS = 10
SESSION_ID = 1
SETTINGS_TAB_SELECTOR = ".panel-head wa-button.open-settings"
SWITCH_SELECTOR = "wa-switch.exam-mode-switch"
PIN_DOT_SELECTOR = ".pin-exam-dot"
HIGHLIGHT_SELECTOR = "span.hl"
RESULT_HEADING_SELECTOR = "h2.em-result-title"
START_REQUEST = "POST /exam-mode/sessions"
SIGNAL_REQUEST = f"POST /exam-mode/sessions/{SESSION_ID}/signals"
END_REQUEST = f"POST /exam-mode/sessions/{SESSION_ID}/end"
EXISTS_SCRIPT = "return !!document.querySelector(arguments[0])"
# A heading and two native radios: the reader takes the heading as the question and the labels as choices.
RADIO_QUESTION_SCRIPT = """
const form = document.createElement('form');
form.innerHTML = '<h2>What is a kata?</h2>'
  + '<label><input type="radio" name="q" value="a">a practised form</label>'
  + '<label><input type="radio" name="q" value="b">a bird</label>';
document.body.append(form);
return true;
"""


def _session(ended: bool) -> dict[str, Any]:
    # Timestamps follow the clock: the extension ends a session idle past idle_timeout_seconds, so
    # a fixed date would read as expired once the day moves on.
    now = datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
    return {
        "id": SESSION_ID,
        "site_host": "127.0.0.1",
        "started_at": now,
        "last_activity_at": now,
        "ended_at": now if ended else None,
        "end_reason": "user" if ended else None,
        "result_date": None,
        "passed": None,
        "score": None,
        "picked_topic_ids": [],
        "idle_timeout_seconds": 600,
    }


def _stub_routes() -> dict[str, Any]:
    # The paths are the core routes; the session id in them is SESSION_ID.
    return {
        "/exam-mode/sessions": _session(ended=False),
        f"/exam-mode/sessions/{SESSION_ID}/signals": {
            "position": 1,
            "status": "recorded",
            "recorded": True,
        },
        f"/exam-mode/sessions/{SESSION_ID}/end": _session(ended=True),
        f"/exam-mode/sessions/{SESSION_ID}/result": _session(ended=True),
        f"/exam-mode/sessions/{SESSION_ID}/proposals": [],
    }


def test_exam_mode_recorder_pin_signal_and_end(
    browser_name: str, driver: Any, page_server: str
) -> None:
    # The driver fixture skips first when selenium is missing, so these imports are reached only with it.
    from selenium.webdriver.common.by import By
    from selenium.webdriver.support.ui import WebDriverWait

    # The extension APIs (chrome.storage) exist only on an extension page: open the panel first, as
    # test_quiz_pin.py does, then seed the session from it.
    open_panel(driver, browser_name)
    received: list[str] = []
    with stub_core(_stub_routes(), received) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(panel_url(browser_name))
        wait = WebDriverWait(driver, WAIT_SECONDS)
        wait.until(lambda d: d.execute_script(EXISTS_SCRIPT, SETTINGS_TAB_SELECTOR))
        driver.find_element(By.CSS_SELECTOR, SETTINGS_TAB_SELECTOR).click()

        # A real click on the switch turns exam mode on; the stub core gets the start.
        wait.until(lambda d: d.execute_script(EXISTS_SCRIPT, SWITCH_SELECTOR))
        driver.find_element(By.CSS_SELECTOR, SWITCH_SELECTOR).click()
        wait.until(lambda d: START_REQUEST in received)

        # On a content page the pin dot shows while exam mode is on, and no highlight mark exists.
        driver.get(f"{page_server}{SAMPLE_PATH}")
        # The dot sits in the card host's shadow root, so it is found with deep_exists.
        wait.until(lambda d: deep_exists(d, PIN_DOT_SELECTOR))
        assert not driver.execute_script(EXISTS_SCRIPT, HIGHLIGHT_SELECTOR)

        # A radio question on the page is read and posts exactly one signal to the stub.
        driver.execute_script(RADIO_QUESTION_SCRIPT)
        wait.until(lambda d: SIGNAL_REQUEST in received)
        assert not driver.execute_script(EXISTS_SCRIPT, HIGHLIGHT_SELECTOR)

        # The end click in the panel ends the session; the result screen heading shows.
        driver.get(panel_url(browser_name))
        wait.until(lambda d: d.execute_script(EXISTS_SCRIPT, SETTINGS_TAB_SELECTOR))
        driver.find_element(By.CSS_SELECTOR, SETTINGS_TAB_SELECTOR).click()
        wait.until(lambda d: d.execute_script(EXISTS_SCRIPT, SWITCH_SELECTOR))
        driver.find_element(By.CSS_SELECTOR, SWITCH_SELECTOR).click()
        wait.until(lambda d: END_REQUEST in received)
        wait.until(lambda d: d.execute_script(EXISTS_SCRIPT, RESULT_HEADING_SELECTOR))
        # Counted after the end click, so a duplicate signal posted at any point in the run is caught.
        assert received.count(SIGNAL_REQUEST) == 1

        # Back on the content page the pin dot is gone once exam mode is read as off.
        driver.get(f"{page_server}{SAMPLE_PATH}")
        wait.until(lambda d: not deep_exists(d, PIN_DOT_SELECTOR))
