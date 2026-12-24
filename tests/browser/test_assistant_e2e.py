"""Browser proof: the floating card's Ask kata button opens the assistant, and its study modes run in a real browser.

The built add-on runs against the stub core (tests/browser/stub_core.py). The float page scans first, so the
card knows a concept (Calibrate needs it). Then the float's main card (`.card-main`) Ask kata button (class
`assistant`) opens the assistant (`.card-assistant`, extension/src/ui/card/cardAssistant.tsx). In it:
Explain it back shows the covered and missed concepts, Quiz me shows the verdict and the quote, Calibrate
runs to the finish text, and Today's five minutes runs the daily items. Runs once per browser (browser_name
param, see conftest.py); a missing browser, driver or selenium skips that case, and nothing here reaches
beyond 127.0.0.1.
"""

from __future__ import annotations

from typing import Any

from browser.panel_page import deep_click, deep_exists, deep_find, deep_find_all, open_panel
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import (
    EXPLAIN_COVERED_CONCEPT,
    EXPLAIN_MISSED_CONCEPT,
    STUDY_QUIZ_QUOTE,
    graph_routes,
    stub_core,
    study_routes,
)

FLOAT_PATH = "/float.html"
PIN_EXPANDED_SELECTOR = ".kata-float[data-screen='pin']"
PIN_COLLAPSED_SELECTOR = ".kata-float[data-screen='pin-collapsed']"
COLLAPSED_ICON_SELECTOR = ".kata-float[data-screen='pin-collapsed'] .pinhandle .pinbtn"
COLLAPSE_SELECTOR = ".kata-float .pinwrap .x"
CARD_MAIN_SELECTOR = ".card-main"
SCAN_BUTTON_SELECTOR = ".card-main .scan"
SCAN_DONE_SELECTOR = ".card-scan .scan-again"
SCAN_BACK_SELECTOR = ".card-scan .back"
ASK_BUTTON_SELECTOR = ".card-main .assistant"
ASSISTANT_SELECTOR = ".card-assistant"
ASSISTANT_BUTTON_SELECTOR = ".card-assistant button"
ANSWER_SELECTOR = ".card-assistant .study-turn-answer"
SUBMIT_SELECTOR = ".card-assistant .study-turn-submit"
VERDICT_SELECTOR = ".card-assistant .study-turn-verdict"
QUOTE_SELECTOR = ".card-assistant .study-turn-quote"
COVERED_SELECTOR = ".card-assistant .study-turn-covered"
MISSED_SELECTOR = ".card-assistant .study-turn-missed"
CALIBRATE_START_SELECTOR = ".card-calibrate .calibrate-start"
CALIBRATE_YES_SELECTOR = ".card-calibrate .calibrate-yes"
CALIBRATE_FINISH_SELECTOR = ".card-calibrate .calibrate-finish"
DAILY_SELECTOR = ".card-daily"
EXPLAIN_LABEL = "Explain it back"
QUIZ_LABEL = "Quiz me"
CALIBRATE_LABEL = "Calibrate"
DAILY_LABEL = "Today's five minutes"
EXPLAIN_ANSWER = "Heat moves by conduction through the base"
QUIZ_ANSWER = "conduction"
VERDICT_TEXT = "correct"
# The stub calibration run serves four probes before it is done: four "yes" answers reach the finish text.
CALIBRATE_FINISHED_TEXT = "Calibration finished."
DAILY_FIRST_QUESTION = "Daily question 11"
WAIT_SECONDS = 10
PAGE_KEY = "https://example.test/lesson"
CONCEPT_NAME = "pan"
STUB_CONCEPT = {
    "word": CONCEPT_NAME,
    "conceptId": 3,
    "label": CONCEPT_NAME,
    "definition": "a cooking pan",
    "state": "new",
    "candidates": [],
}
# The study concept comes from the page graph match by name, not from the scan: the explain-back check runs on this id.
EXPLAIN_CONCEPT_ID = 7
CONDUCTION_QUESTION = "How does conduction move heat?"
CONVECTION_QUESTION = "How does convection move heat?"
EXPLAIN_CONCEPT = {
    "id": EXPLAIN_CONCEPT_ID,
    "name": CONCEPT_NAME,
    "trust": "high",
    "contexts": [],
    "edges": [],
    "points": [
        {
            "id": EXPLAIN_COVERED_CONCEPT,
            "question": CONDUCTION_QUESTION,
            "answer": "Heat passes through the base",
            "claim_source": None,
            "priority": "core",
            "private": False,
            "qtype": "fact",
            "quote": "",
            "trust": "high",
        },
        {
            "id": EXPLAIN_MISSED_CONCEPT,
            "question": CONVECTION_QUESTION,
            "answer": "Heat moves with the rising fluid",
            "claim_source": None,
            "priority": "core",
            "private": False,
            "qtype": "fact",
            "quote": "",
            "trust": "high",
        },
    ],
}
# The scan's classify, extract and graph jobs, as the panel scan graph test stubs them.
SCAN_ROUTES = {
    "/scan/classification": {
        "area_id": 1,
        "topic_id": 1,
        "area": "cooking",
        "topic": CONCEPT_NAME,
        "candidates": [],
    },
    "/jobs": {"id": 1},
    "/jobs/1": {
        "status": "done",
        "output": {"blocks": [{"blockId": 0, "concepts": [STUB_CONCEPT]}]},
    },
}
GRAPH_PAGE = {
    "page_key": PAGE_KEY,
    "concepts": [{"id": EXPLAIN_CONCEPT_ID, "name": CONCEPT_NAME, "trust": "high"}],
    "contexts": [],
    "mentions": [],
    "points": [],
}


def _click_assistant_button(driver: Any, label: str) -> None:
    """Clicks the assistant button whose text is label; fails when none has it."""
    for button in deep_find_all(driver, ASSISTANT_BUTTON_SELECTOR):
        if button.text.strip() == label:
            button.click()
            return
    raise AssertionError(f"no assistant button labelled {label!r}")


def _text_of(driver: Any, css: str) -> str:
    """The text of the first element matching css in the card shadow root, or empty when none."""
    element = deep_find(driver, css)
    if element is None:
        return ""
    return element.get_attribute("textContent") or ""


def _answer_yes_until_finished(driver: Any) -> bool:
    """One poll step: true once the finish text shows; otherwise answers the probe on screen, if any."""
    if CALIBRATE_FINISHED_TEXT in _text_of(driver, CALIBRATE_FINISH_SELECTOR):
        return True
    deep_click(driver, CALIBRATE_YES_SELECTOR)
    return False


def _fill_and_submit(driver: Any, answer: str, submit_label: str) -> None:
    """Types the answer into the assistant's answer box and clicks the submit button of the same turn."""
    box = deep_find(driver, ANSWER_SELECTOR)
    assert box is not None, f"no answer box: {ANSWER_SELECTOR}"
    box.send_keys(answer)
    _click_assistant_button(driver, submit_label)


def test_assistant_study_modes_run_from_the_floating_card(
    browser_name: str, driver: Any, page_server: str
) -> None:
    # The driver fixture skips first when selenium is missing, so this import is reached only with it.
    from selenium.webdriver.support.ui import WebDriverWait

    # The extension APIs (chrome.storage) exist only on an extension page: open the panel first, as
    # test_float_quiz_on_page.py does, then seed the session from it.
    open_panel(driver, browser_name)
    received: list[str] = []
    routes = {
        **SCAN_ROUTES,
        **graph_routes([], GRAPH_PAGE, EXPLAIN_CONCEPT_ID, EXPLAIN_CONCEPT),
        **study_routes(),
    }
    with stub_core(routes, received) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(f"{page_server}{FLOAT_PATH}")
        wait = WebDriverWait(driver, WAIT_SECONDS)
        # The float starts expanded: collapse it so the icon opens the main card.
        wait.until(lambda d: deep_exists(d, PIN_EXPANDED_SELECTOR))
        assert deep_click(driver, COLLAPSE_SELECTOR), (
            f"collapse control not found: {COLLAPSE_SELECTOR}"
        )
        wait.until(lambda d: deep_exists(d, PIN_COLLAPSED_SELECTOR))
        collapsed_icon = deep_find(driver, COLLAPSED_ICON_SELECTOR)
        assert collapsed_icon is not None, f"collapsed icon not found: {COLLAPSED_ICON_SELECTOR}"
        collapsed_icon.click()
        wait.until(lambda d: deep_exists(d, CARD_MAIN_SELECTOR))

        # Scan the page from the card: calibration runs on the concept of the last done scan.
        assert deep_click(driver, SCAN_BUTTON_SELECTOR), (
            f"Scan button not clickable: {SCAN_BUTTON_SELECTOR}"
        )
        wait.until(lambda d: deep_exists(d, SCAN_DONE_SELECTOR))
        assert deep_click(driver, SCAN_BACK_SELECTOR), (
            f"scan Back not clickable: {SCAN_BACK_SELECTOR}"
        )
        wait.until(lambda d: deep_exists(d, CARD_MAIN_SELECTOR))

        # Ask kata opens the assistant screen from the floating card menu.
        assert deep_click(driver, ASK_BUTTON_SELECTOR), (
            f"Ask kata not clickable: {ASK_BUTTON_SELECTOR}"
        )
        wait.until(lambda d: deep_exists(d, ASSISTANT_SELECTOR))

        # Explain it back: the check's covered and missed points show (the stub answers the explain job).
        _click_assistant_button(driver, EXPLAIN_LABEL)
        wait.until(lambda d: deep_exists(d, ANSWER_SELECTOR))
        _fill_and_submit(driver, EXPLAIN_ANSWER, "Check my explanation")
        wait.until(lambda d: CONDUCTION_QUESTION in _text_of(d, COVERED_SELECTOR))
        assert CONVECTION_QUESTION in _text_of(driver, MISSED_SELECTOR)

        # Quiz me: a graded answer shows the verdict and the quote.
        _click_assistant_button(driver, QUIZ_LABEL)
        wait.until(lambda d: deep_exists(d, ANSWER_SELECTOR))
        _fill_and_submit(driver, QUIZ_ANSWER, "Check answer")
        wait.until(lambda d: VERDICT_TEXT in _text_of(d, VERDICT_SELECTOR))
        assert STUDY_QUIZ_QUOTE in _text_of(driver, QUOTE_SELECTOR)

        # Calibrate: start, answer every probe "yes", and the run reaches its finish text.
        _click_assistant_button(driver, CALIBRATE_LABEL)
        wait.until(lambda d: deep_exists(d, CALIBRATE_START_SELECTOR))
        assert deep_click(driver, CALIBRATE_START_SELECTOR), "Start calibration not clickable"
        wait.until(lambda d: deep_exists(d, CALIBRATE_YES_SELECTOR))
        wait.until(lambda d: _answer_yes_until_finished(d))

        # Today's five minutes runs the daily items: the first item's question shows.
        _click_assistant_button(driver, DAILY_LABEL)
        wait.until(lambda d: DAILY_FIRST_QUESTION in _text_of(d, DAILY_SELECTOR))
