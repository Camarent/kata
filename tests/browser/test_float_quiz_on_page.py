"""Float card: the Quiz button opens the on-page quiz in the card shadow root, not the side panel.

The built extension runs against the stub core: `GET /quiz/mini` answers two questions and
`POST /quiz/answer` grades a pick. The collapsed
pin icon opens the main card (`.card-main`, extension/src/ui/card/cardMain.tsx); its Quiz button
(class `quiz`) now runs the on-page quiz (cardHost.tsx showQuiz): the card shadow root gets a
`.card-quiz` card listing the questions (extension/src/ui/card/cardQuiz.tsx), the background asks the
stub core (`panel:miniQuiz`), and no `card:openPanel` message is sent, so the side panel page count
stays the same. Runs once per browser (browser_name param, see conftest.py) at 390 px and desktop
width; a missing browser, driver or selenium skips that case, and nothing here reaches beyond
127.0.0.1.
"""

from __future__ import annotations

import json
import urllib.request
from typing import Any

import pytest

from browser.panel_page import deep_click, deep_exists, deep_find, open_panel, panel_url
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import (
    MINI_QUIZ_PATH,
    MINI_QUIZ_QUOTE,
    QUIZ_ANSWER_PATH,
    mini_quiz_routes,
    stub_core,
)

FLOAT_PATH = "/float.html"
PIN_EXPANDED_SELECTOR = ".kata-float[data-screen='pin']"
PIN_COLLAPSED_SELECTOR = ".kata-float[data-screen='pin-collapsed']"
COLLAPSED_ICON_SELECTOR = f"{PIN_COLLAPSED_SELECTOR} .pinhandle .pinbtn"
COLLAPSE_SELECTOR = ".kata-float .pinwrap .x"
CARD_SELECTOR = ".card-main"
QUIZ_BUTTON_SELECTOR = ".card-main .quiz"
QUIZ_CARD_SELECTOR = ".card-quiz"
MINI_QUIZ_REQUEST = f"GET {MINI_QUIZ_PATH}"
QUIZ_ANSWER_REQUEST = f"POST {QUIZ_ANSWER_PATH}"
FIRST_CHOICE_SELECTOR = ".card-quiz .quiz-choice button"
QUESTION_SELECTOR = ".card-quiz p.question"
QUOTE_SELECTOR = ".card-quiz .quiz-quote"
QUESTION_TEXT = "What is a kata?"
CHOICE_TEXT = "a practised form"
WAIT_SECONDS = 10
CDP_TIMEOUT_SECONDS = 10
DESKTOP_VIEWPORT = (1280, 800)
NARROW_VIEWPORT = (390, 800)


def _questions() -> list[dict[str, Any]]:
    return [
        {
            "id": 1,
            "question": QUESTION_TEXT,
            "choices": [CHOICE_TEXT, "a bird", "a tool", "a town"],
            "source_url": "https://example.test/kata",
            "tier": 1,
            "licence": "CC-BY",
        },
        {
            "id": 2,
            "question": "What is a sentence?",
            "choices": ["a line of words", "a verdict"],
            "source_url": "https://example.test/sentence",
            "tier": 1,
            "licence": "CC-BY",
        },
    ]


def _panel_count(driver: Any, browser_name: str) -> int:
    """How many open pages of the browser are the side panel page (Firefox window handles, Chrome CDP targets)."""
    panel = panel_url(browser_name)
    if browser_name == "firefox":
        count = 0
        for handle in driver.window_handles:
            driver.switch_to.window(handle)
            if driver.current_url.startswith(panel):
                count += 1
        return count
    debugger = driver.capabilities["goog:chromeOptions"]["debuggerAddress"]
    with urllib.request.urlopen(
        f"http://{debugger}/json/list", timeout=CDP_TIMEOUT_SECONDS
    ) as resp:
        targets = json.load(resp)
    return sum(1 for target in targets if str(target.get("url", "")).startswith(panel))


@pytest.mark.parametrize("viewport", [NARROW_VIEWPORT, DESKTOP_VIEWPORT], ids=["390px", "desktop"])
def test_quiz_button_opens_on_page_quiz_not_panel(
    browser_name: str, driver: Any, page_server: str, viewport: tuple[int, int]
) -> None:
    # The driver fixture skips first when selenium is missing, so these imports are reached only with it.
    from selenium.webdriver.support.ui import WebDriverWait

    # The extension APIs (chrome.storage) exist only on an extension page: open the panel first, as
    # test_quiz_pin.py does, then seed the session from it.
    open_panel(driver, browser_name)
    received: list[str] = []
    with stub_core(mini_quiz_routes(_questions()), received) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.set_window_size(*viewport)
        driver.get(f"{page_server}{FLOAT_PATH}")
        wait = WebDriverWait(driver, WAIT_SECONDS)
        # The float starts expanded: collapse it so the icon opens the card, as test_float_open_panel does.
        wait.until(lambda d: deep_exists(d, PIN_EXPANDED_SELECTOR))
        assert deep_click(driver, COLLAPSE_SELECTOR), (
            f"collapse control not found: {COLLAPSE_SELECTOR}"
        )
        wait.until(lambda d: deep_exists(d, PIN_COLLAPSED_SELECTOR))
        collapsed_icon = deep_find(driver, COLLAPSED_ICON_SELECTOR)
        assert collapsed_icon is not None, f"collapsed icon not found: {COLLAPSED_ICON_SELECTOR}"
        collapsed_icon.click()
        wait.until(lambda d: deep_exists(d, CARD_SELECTOR))
        assert deep_exists(driver, QUIZ_BUTTON_SELECTOR), f"no Quiz button: {QUIZ_BUTTON_SELECTOR}"

        panels_before = _panel_count(driver, browser_name)
        assert deep_click(driver, QUIZ_BUTTON_SELECTOR), (
            f"Quiz button not clickable: {QUIZ_BUTTON_SELECTOR}"
        )

        # The quiz appears in the page shadow root (the card host), with the stub's questions in it.
        # The card shows its loading line first: wait for the question itself.
        wait.until(lambda d: deep_exists(d, QUESTION_SELECTOR))
        quiz_card = deep_find(driver, QUIZ_CARD_SELECTOR)
        assert quiz_card is not None
        assert QUESTION_TEXT in quiz_card.text
        assert CHOICE_TEXT in quiz_card.text
        assert not deep_exists(driver, CARD_SELECTOR), "main card still shown beside the quiz card"
        # The quiz came from the background's mini quiz call to the core.
        wait.until(lambda d: MINI_QUIZ_REQUEST in received)
        # A pick is checked by the core's answer route and the quote of its reply shows.
        assert deep_click(driver, FIRST_CHOICE_SELECTOR), (
            f"choice not clickable: {FIRST_CHOICE_SELECTOR}"
        )
        wait.until(lambda d: deep_exists(d, QUOTE_SELECTOR))
        quote = deep_find(driver, QUOTE_SELECTOR)
        assert quote is not None
        assert MINI_QUIZ_QUOTE in quote.text
        assert QUIZ_ANSWER_REQUEST in received
        # No panel open message was sent: the side panel page count did not grow.
        assert _panel_count(driver, browser_name) == panels_before, (
            "Quiz me opened the side panel instead of the on-page quiz"
        )
