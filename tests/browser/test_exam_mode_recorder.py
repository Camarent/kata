"""Browser proof: the exam mode switch starts a session, the pin dot shows on a page, a radio question is recorded, and end clears the dot.

The built extension runs against the stub core. The real switch in the side panel (class exam-mode-switch)
starts exam mode: the stub answers the session, the pin dot (class pin-exam-dot) shows on a content page, and
a radio question added to that page posts exactly one signal. No span.hl highlight mark exists while exam mode
is on. Clicking the switch again ends the session: the dot goes and the result screen heading shows.

Runs once per browser (browser_name param, see conftest.py); a missing browser, driver or selenium skips that
case, and nothing here reaches beyond 127.0.0.1.
"""

from __future__ import annotations

import json
import re
import tempfile
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from browser.panel_page import deep_exists, open_header_menu, open_panel, panel_url
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import stub_core

SAMPLE_PATH = "/hover.html"
WAIT_SECONDS = 10
SESSION_ID = 1
SCAN_TAB_SELECTOR = "nav.tabs wa-tab.tab-scan"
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
        wait.until(lambda d: d.execute_script(EXISTS_SCRIPT, SCAN_TAB_SELECTOR))
        driver.find_element(By.CSS_SELECTOR, SCAN_TAB_SELECTOR).click()

        # A real click on the switch turns exam mode on; the stub core gets the start.
        wait.until(lambda d: d.execute_script(EXISTS_SCRIPT, SWITCH_SELECTOR))
        open_header_menu(driver)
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
        wait.until(lambda d: d.execute_script(EXISTS_SCRIPT, SCAN_TAB_SELECTOR))
        driver.find_element(By.CSS_SELECTOR, SCAN_TAB_SELECTOR).click()
        wait.until(lambda d: d.execute_script(EXISTS_SCRIPT, SWITCH_SELECTOR))
        open_header_menu(driver)
        driver.find_element(By.CSS_SELECTOR, SWITCH_SELECTOR).click()
        wait.until(lambda d: END_REQUEST in received)
        wait.until(lambda d: d.execute_script(EXISTS_SCRIPT, RESULT_HEADING_SELECTOR))
        # Counted after the end click, so a duplicate signal posted at any point in the run is caught.
        assert received.count(SIGNAL_REQUEST) == 1

        # Back on the content page the pin dot is gone once exam mode is read as off.
        driver.get(f"{page_server}{SAMPLE_PATH}")
        wait.until(lambda d: not deep_exists(d, PIN_DOT_SELECTOR))


EXAM_TWO_QUESTIONS_PATH = "/exam_two_questions.html"
TWO_QUESTIONS = 2
TWO_QUESTION_TEXTS = ["What is a kata?", "What is a dojo?"]


def _set_exam_mode(
    driver: Any, browser_name: str, wait: Any, switch_on: bool, received: list[str]
) -> None:
    # Opens the panel Scan tab, where the exam mode switch shows, and clicks it; the start or end request must arrive.
    from selenium.webdriver.common.by import By

    driver.get(panel_url(browser_name))
    wait.until(lambda d: d.execute_script(EXISTS_SCRIPT, SCAN_TAB_SELECTOR))
    driver.find_element(By.CSS_SELECTOR, SCAN_TAB_SELECTOR).click()
    wait.until(lambda d: d.execute_script(EXISTS_SCRIPT, SWITCH_SELECTOR))
    open_header_menu(driver)
    driver.find_element(By.CSS_SELECTOR, SWITCH_SELECTOR).click()
    wanted = START_REQUEST if switch_on else END_REQUEST
    wait.until(lambda d: wanted in received)


def _signal_questions(received: list[str], bodies: list[str]) -> list[str]:
    # The question text of each signal the stub got, in arrival order; bodies runs parallel to received.
    return [
        json.loads(bodies[i])["question"] for i, r in enumerate(received) if r == SIGNAL_REQUEST
    ]


def test_exam_mode_two_radio_questions_both_signal(
    browser_name: str, driver: Any, page_server: str
) -> None:
    from selenium.webdriver.support.ui import WebDriverWait

    open_panel(driver, browser_name)
    received: list[str] = []
    bodies: list[str] = []
    with stub_core(_stub_routes(), received, bodies) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        wait = WebDriverWait(driver, WAIT_SECONDS)
        _set_exam_mode(driver, browser_name, wait, switch_on=True, received=received)

        # Two radio groups on one page: each question is read and posts its own signal.
        driver.get(f"{page_server}{EXAM_TWO_QUESTIONS_PATH}")
        wait.until(lambda d: len(_signal_questions(received, bodies)) >= TWO_QUESTIONS)

        _set_exam_mode(driver, browser_name, wait, switch_on=False, received=received)
        wait.until(lambda d: d.execute_script(EXISTS_SCRIPT, RESULT_HEADING_SELECTOR))
        # Counted after the end click: exactly one signal per question, each with its own text, so a
        # question posted twice or a second group never read is caught.
        assert sorted(_signal_questions(received, bodies)) == sorted(TWO_QUESTION_TEXTS)


UNREADABLE_PATH = "/exam_unreadable.html"
UNREADABLE_QUESTION = "A receiver is running out of buffer space."
# A sentence of the fixture's paragraph text: it must not survive in storage either.
UNREADABLE_PARAGRAPH = "The sender shrinks its window"
# The cap the extension cuts page text at, read from its one source of truth (PAGE_TEXT_MAX_CHARS in
# extension/src/examModePageText.ts) so the test and the extension cannot drift apart.
PAGE_TEXT_SOURCE = Path(__file__).resolve().parents[2] / "extension/src/examModePageText.ts"
PAGE_TEXT_CAP = re.search(
    r"PAGE_TEXT_MAX_CHARS\s*=\s*(\d+)", PAGE_TEXT_SOURCE.read_text(encoding="utf-8")
)
assert PAGE_TEXT_CAP is not None, f"PAGE_TEXT_MAX_CHARS not found in {PAGE_TEXT_SOURCE}"
PAGE_TEXT_MAX_CHARS = int(PAGE_TEXT_CAP.group(1))
PAGES_REQUEST = f"POST /exam-mode/sessions/{SESSION_ID}/pages"
RESULT_REQUEST = f"POST /exam-mode/sessions/{SESSION_ID}/result"
PROPOSAL_NAME = "Congestion window growth"
PROPOSAL_SELECTOR = ".em-prop-name"
SAVE_RESULT_SELECTOR = "button.em-result-save"
PASSED_RADIO_SELECTOR = 'input[name="passed"][value="passed"]'
STORAGE_DUMP_SCRIPT = """
const done = arguments[arguments.length - 1];
chrome.storage.local.get(null, (local) => {
  const session = chrome.storage.session;
  if (!session) { done(JSON.stringify(local)); return; }
  session.get(null, (sess) => done(JSON.stringify([local, sess])));
});
"""


def test_exam_mode_unreadable_page_text_goes_to_fallback_and_is_not_kept(
    browser_name: str, driver: Any, page_server: str
) -> None:
    """A page no rule reads sends capped text to the pages route; the stub reply is the session result; no text is kept."""
    from selenium.webdriver.common.by import By
    from selenium.webdriver.support.ui import WebDriverWait

    open_panel(driver, browser_name)
    received: list[str] = []
    bodies: list[str] = []
    routes = _stub_routes()
    routes[f"/exam-mode/sessions/{SESSION_ID}/pages"] = {"status": "queued", "queued": True}
    routes[f"/exam-mode/sessions/{SESSION_ID}/proposals"] = [
        {
            "key": "prop-1",
            "concept_id": None,
            "topic_id": None,
            "name": PROPOSAL_NAME,
            "target": "learning",
            "decision": None,
        }
    ]
    with stub_core(routes, received, bodies) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        wait = WebDriverWait(driver, WAIT_SECONDS)
        _set_exam_mode(driver, browser_name, wait, switch_on=True, received=received)

        driver.get(f"{page_server}{UNREADABLE_PATH}")
        wait.until(lambda d: PAGES_REQUEST in received)
        # The fixture page holds more text than the cap, so the sent text is cut at exactly the cap
        # and the page's question stays inside the sent text.
        sent_text = json.loads(bodies[received.index(PAGES_REQUEST)])["text"]
        assert UNREADABLE_QUESTION in sent_text
        assert len(sent_text) == PAGE_TEXT_MAX_CHARS

        # The end click shows the session result screen; no page text stays in extension storage.
        _set_exam_mode(driver, browser_name, wait, switch_on=False, received=received)
        wait.until(lambda d: d.execute_script(EXISTS_SCRIPT, RESULT_HEADING_SELECTOR))
        stored = driver.execute_async_script(STORAGE_DUMP_SCRIPT)
        assert UNREADABLE_QUESTION not in stored
        assert UNREADABLE_PARAGRAPH not in stored

        # Saving the result posts to the result route; the stub's proposals reply is then shown on
        # screen as the session result.
        driver.find_element(By.CSS_SELECTOR, PASSED_RADIO_SELECTOR).click()
        driver.find_element(By.CSS_SELECTOR, SAVE_RESULT_SELECTOR).click()
        wait.until(lambda d: RESULT_REQUEST in received)
        wait.until(lambda d: d.execute_script(EXISTS_SCRIPT, PROPOSAL_SELECTOR))
        assert PROPOSAL_NAME in driver.find_element(By.CSS_SELECTOR, PROPOSAL_SELECTOR).text


IMPORT_OPEN_SELECTOR = "button.em-import-open"
IMPORT_FILE_SELECTOR = ".em-import-choose input[type=file]"
IMPORT_TITLE_SELECTOR = "h3.em-import-title"
IMPORT_QUESTION_SELECTOR = "li.em-import-question"
IMPORT_CONFIRM_SELECTOR = ".em-import-confirm"
IMPORT_TICKET = 5
IMPORT_TITLE = "Network quiz"
IMPORT_QUESTION = "What is a kata?"
IMPORT_CONFIRM_REQUEST = f"POST /exam-mode/import/{IMPORT_TICKET}/confirm"


def _import_routes() -> dict[str, Any]:
    routes = _stub_routes()
    routes["/exam-mode/import"] = {"ticket": IMPORT_TICKET, "status": "pending"}
    routes[f"/exam-mode/import/{IMPORT_TICKET}"] = {
        "ticket": IMPORT_TICKET,
        "status": "ready",
        "preview": {
            "title": IMPORT_TITLE,
            "questions": [
                {
                    "position": 1,
                    "question": IMPORT_QUESTION,
                    "choices": ["a practised form", "a bird"],
                    "answer": "a practised form",
                    "correct": True,
                    "concept_ids": [],
                    "proposed_names": [],
                }
            ],
        },
    }
    routes[f"/exam-mode/import/{IMPORT_TICKET}/confirm"] = {"session_id": 2}
    return routes


def test_exam_mode_import_preview_before_confirm(browser_name: str, driver: Any) -> None:
    """The import screen opens from the exam-mode panel, shows the stub parse as rows, and saves only on Confirm."""
    from selenium.webdriver.common.by import By
    from selenium.webdriver.support.ui import WebDriverWait

    open_panel(driver, browser_name)
    received: list[str] = []
    with (
        tempfile.TemporaryDirectory() as tmp_dir,
        stub_core(_import_routes(), received) as base_url,
    ):
        exam_file = Path(tmp_dir) / "exam.txt"
        exam_file.write_text(f"{IMPORT_QUESTION}\n", encoding="utf-8")
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        wait = WebDriverWait(driver, WAIT_SECONDS)
        # Exam mode stays off: the import works without it.
        driver.get(panel_url(browser_name))
        wait.until(lambda d: d.execute_script(EXISTS_SCRIPT, IMPORT_OPEN_SELECTOR))
        driver.find_element(By.CSS_SELECTOR, IMPORT_OPEN_SELECTOR).click()
        wait.until(lambda d: d.execute_script(EXISTS_SCRIPT, IMPORT_FILE_SELECTOR))
        driver.find_element(By.CSS_SELECTOR, IMPORT_FILE_SELECTOR).send_keys(str(exam_file))

        # The preview shows the stub parse as text rows; nothing is saved yet.
        wait.until(lambda d: d.execute_script(EXISTS_SCRIPT, IMPORT_QUESTION_SELECTOR))
        assert IMPORT_TITLE in driver.find_element(By.CSS_SELECTOR, IMPORT_TITLE_SELECTOR).text
        assert (
            IMPORT_QUESTION in driver.find_element(By.CSS_SELECTOR, IMPORT_QUESTION_SELECTOR).text
        )
        # No session exists before Confirm: no session start request and no confirm request yet.
        assert START_REQUEST not in received
        assert IMPORT_CONFIRM_REQUEST not in received

        driver.find_element(By.CSS_SELECTOR, IMPORT_CONFIRM_SELECTOR).click()
        wait.until(lambda d: IMPORT_CONFIRM_REQUEST in received)
