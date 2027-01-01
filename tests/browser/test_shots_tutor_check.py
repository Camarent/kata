"""The tutor check question in the floating card's assistant, at 360 pixels, in light and dark.

The built add-on runs against the stub core (tests/browser/stub_core.py). The assistant card (`.card-assistant`)
gets a long tutor reply and a long check question (ref_kind tutor_check, cardTutorCheck.tsx). Case "open" shows
the answer field; case "graded" answers it and shows the verdict turn. Each case measures the card: no horizontal
overflow, the card and the answer field inside the window, no cut text, and the long texts wrapped. Then it saves
the picture through tests.browser.shots.save_shot. A third test checks that the selected page paragraph travels
with the typed question in the turn body. Nothing here reaches beyond 127.0.0.1.
"""

from __future__ import annotations

import json
import os
from typing import Any

import pytest

from browser.panel_page import (
    PANEL_WAIT_SECONDS,
    deep_click,
    deep_find,
    deep_find_all,
    force_scheme,
    open_panel,
    page_matches_scheme,
)
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import KATA_ROLE, USER_ROLE, graph_routes, stub_core, study_routes
from browser.study_e2e_support import open_assistant, open_main_card, type_into
from browser.waits import wait_until
from tests.browser.shots import SHOTS_DIR_ENV, save_shot, set_viewport

pytestmark = pytest.mark.browser

VIEWPORT_WIDTH = 360
VIEWPORT_HEIGHT = 720
FLOAT_PATH = "/float.html"
PAGE_URL = "https://example.test/lesson"
CONCEPT_NAME = "pan"
# The concept the scan matches: its id is the graph concept id.
CONCEPT_ID = 7
STUB_CONCEPT = {
    "word": CONCEPT_NAME,
    "conceptId": CONCEPT_ID,
    "label": CONCEPT_NAME,
    "definition": "a cooking pan",
    "state": "new",
    "candidates": [],
}
# The scan's classify, extract and graph jobs, as the other assistant browser tests stub them.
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
    "page_key": PAGE_URL,
    "concepts": [{"id": CONCEPT_ID, "name": CONCEPT_NAME, "trust": "high"}],
    "contexts": [],
    "mentions": [],
    "points": [],
}
EXPLAIN_CONCEPT = {
    "id": CONCEPT_ID,
    "name": CONCEPT_NAME,
    "trust": "high",
    "contexts": [],
    "edges": [],
    "points": [],
}
ASSISTANT_CONVERSATION_ID = 1
TURNS_PATH = f"/v1/study/assistant/conversations/{ASSISTANT_CONVERSATION_ID}/turns"
# The turn kind the core gives a tutor check question (cardTutorCheck.tsx TUTOR_CHECK_REF_KIND).
TUTOR_CHECK_KIND = "tutor_check"
ANSWER_ASK_ID = 5
QUESTION = "What does the base do?"
LONG_REPLY = (
    "The base of the pan takes heat from the burner and passes it on by conduction, so the whole pan warms "
    "evenly while the sides stay cooler than the base for the first minutes of cooking."
)
LONG_CHECK_QUESTION = (
    "Explain in your own words how heat travels from the burner through the base of the pan into the food, "
    "and name the two other ways heat can move through the same pan."
)
ANSWER = "Heat moves by conduction through the base."
VERDICT_TEXT = "Correct: heat moves through the base by conduction."
PARAGRAPH_TEXT = "The floating pin sits over this page while the content script runs."

CARD_SELECTOR = ".card-assistant"
FREE_TEXT_SELECTOR = ".card-assistant .assistant-free-text input"
SEND_SELECTOR = ".card-assistant .send"
TURN_TEXT_SELECTOR = ".card-assistant .assistant-turn-text"
CHECK_QUESTION_SELECTOR = ".card-assistant .tutor-check .assistant-turn-text"
CHECK_INPUT_SELECTOR = ".card-assistant .tutor-check input"
CHECK_SEND_SELECTOR = ".card-assistant .tutor-check-send"
SELECT_PARAGRAPH_SCRIPT = """
const range = document.createRange();
range.selectNodeContents(document.querySelector('#lesson p'));
const selection = getSelection();
selection.removeAllRanges();
selection.addRange(range);
return selection.toString();
"""
# Measures the card and the turn texts (the texts are passed as arguments[1], the answer field as arguments[2]):
# horizontal overflow of the page and of the card, whether the card and the field lie inside the window, the texts
# wider than their box (cut), and for each text whether it wraps (its box is taller than 1.5 font sizes).
LAYOUT_SCRIPT = """
const [card, texts, field] = arguments;
const win = window.innerWidth;
const inside = (el) => {
  const b = el.getBoundingClientRect();
  return b.left >= 0 && b.right <= win + 0.5;
};
return {
  overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  cardOverflow: card.scrollWidth - card.clientWidth,
  wide: [...card.querySelectorAll('*')]
    .filter((el) => el.getBoundingClientRect().right > card.getBoundingClientRect().right + 0.5)
    .map((el) => el.tagName + '.' + el.className),
  inside: [card, ...field].every(inside),
  cut: texts.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent.trim()),
  wrapped: texts.map((el) => [
    el.textContent.trim(),
    el.getBoundingClientRect().height > 1.5 * parseFloat(getComputedStyle(el).fontSize),
  ]),
};
"""


def _turn(
    turn_id: int, role: str, text: str, *, ask_id: int | None = None, ref_kind: str | None = None
) -> dict:
    return {
        "id": turn_id,
        "ask_id": ask_id,
        "ref_id": None,
        "ref_kind": ref_kind,
        "role": role,
        "selection": "",
        "text": text,
    }


def _conversation(turns: list[dict[str, Any]]) -> dict[str, Any]:
    return {
        "id": ASSISTANT_CONVERSATION_ID,
        "mode": "assistant",
        "page_title": "Kitchen guide",
        "page_url": PAGE_URL,
        "turns": turns,
    }


def _routes() -> dict[str, Any]:
    """The scan and study routes, plus the assistant turns: the first post holds a long reply and a check question.

    The second post (the check answer) adds the answer turn and its verdict turn, so the check is graded at once.
    """
    posts = 0
    user_turn = _turn(1, USER_ROLE, QUESTION)
    reply_turn = _turn(2, KATA_ROLE, LONG_REPLY)
    check_turn = _turn(3, KATA_ROLE, LONG_CHECK_QUESTION, ref_kind=TUTOR_CHECK_KIND)
    answer_turn = _turn(4, USER_ROLE, ANSWER, ask_id=ANSWER_ASK_ID)
    verdict_turn = _turn(5, KATA_ROLE, VERDICT_TEXT, ask_id=ANSWER_ASK_ID)

    def post_turn() -> dict[str, Any]:
        nonlocal posts
        posts += 1
        if posts == 1:
            return _conversation([user_turn, reply_turn, check_turn])
        return _conversation([user_turn, reply_turn, check_turn, answer_turn, verdict_turn])

    return {
        **SCAN_ROUTES,
        **graph_routes([], GRAPH_PAGE, CONCEPT_ID, EXPLAIN_CONCEPT),
        **study_routes(),
        TURNS_PATH: post_turn,
    }


def _shows(driver: Any, css: str, text: str) -> bool:
    return any(
        text in (node.get_attribute("textContent") or "") for node in deep_find_all(driver, css)
    )


def _ask(driver: Any, question: str, before_send: Any = None) -> None:
    """Types the question into the assistant, optionally runs before_send, sends it and waits for the check question."""
    type_into(driver, FREE_TEXT_SELECTOR, question)
    if before_send is not None:
        before_send(driver)
    assert deep_click(driver, SEND_SELECTOR), SEND_SELECTOR
    wait_until(
        driver,
        PANEL_WAIT_SECONDS,
        lambda d: _shows(d, CHECK_QUESTION_SELECTOR, LONG_CHECK_QUESTION),
    )


def _assert_layout(driver: Any, scheme: str) -> None:
    card = deep_find(driver, CARD_SELECTOR)
    assert card is not None, f"no {CARD_SELECTOR} in the float page"
    texts = deep_find_all(driver, TURN_TEXT_SELECTOR)
    field = deep_find_all(driver, CHECK_INPUT_SELECTOR) + deep_find_all(driver, CHECK_SEND_SELECTOR)
    layout = driver.execute_script(LAYOUT_SCRIPT, card, texts, field)
    assert layout["overflow"] <= 0, f"page scrolls sideways by {layout['overflow']}px ({scheme})"
    assert layout["cardOverflow"] <= 0, (
        f"assistant card scrolls sideways by {layout['cardOverflow']}px, wider: {layout['wide']} ({scheme})"
    )
    assert layout["inside"], (
        f"assistant card or answer field outside the window: {layout} ({scheme})"
    )
    assert layout["cut"] == [], f"assistant text cut: {layout['cut']} ({scheme})"
    for long_text in (LONG_REPLY, LONG_CHECK_QUESTION):
        wrapped = [ok for text, ok in layout["wrapped"] if long_text in text]
        assert wrapped and all(wrapped), f"long text not wrapped: {long_text!r} ({scheme})"


def _assert_shot_written(saved: Any) -> None:
    # Without SHOTS_DIR_ENV save_shot writes nothing by design; with it set, the picture must exist.
    if os.environ.get(SHOTS_DIR_ENV):
        assert saved is not None and saved.is_file(), "no shot written"


@pytest.mark.parametrize("color_scheme", ["light", "dark"], indirect=True)
def test_tutor_check_open_fits_360_pixels(
    browser_name: str, color_scheme: str, driver: Any, page_server: str
) -> None:
    force_scheme(driver, browser_name, color_scheme)
    set_viewport(driver, VIEWPORT_WIDTH, VIEWPORT_HEIGHT)
    open_panel(driver, browser_name)
    with stub_core(_routes()) as core_base:
        seed_session(driver, core_base)
        grant_host_permission(driver, core_base)
        driver.get(f"{page_server}{FLOAT_PATH}")
        open_main_card(driver)
        open_assistant(driver)
        _ask(driver, QUESTION)
        assert page_matches_scheme(driver, color_scheme), (
            f"{browser_name} page does not report prefers-color-scheme: {color_scheme}"
        )
        _assert_layout(driver, color_scheme)
        saved = save_shot(
            driver, f"tutor-check-open-{color_scheme}-{browser_name}-{VIEWPORT_WIDTH}"
        )
    _assert_shot_written(saved)


@pytest.mark.parametrize("color_scheme", ["light", "dark"], indirect=True)
def test_tutor_check_graded_fits_360_pixels(
    browser_name: str, color_scheme: str, driver: Any, page_server: str
) -> None:
    force_scheme(driver, browser_name, color_scheme)
    set_viewport(driver, VIEWPORT_WIDTH, VIEWPORT_HEIGHT)
    open_panel(driver, browser_name)
    with stub_core(_routes()) as core_base:
        seed_session(driver, core_base)
        grant_host_permission(driver, core_base)
        driver.get(f"{page_server}{FLOAT_PATH}")
        open_main_card(driver)
        open_assistant(driver)
        _ask(driver, QUESTION)
        type_into(driver, CHECK_INPUT_SELECTOR, ANSWER)
        assert deep_click(driver, CHECK_SEND_SELECTOR), CHECK_SEND_SELECTOR
        wait_until(
            driver, PANEL_WAIT_SECONDS, lambda d: _shows(d, TURN_TEXT_SELECTOR, VERDICT_TEXT)
        )
        assert page_matches_scheme(driver, color_scheme), (
            f"{browser_name} page does not report prefers-color-scheme: {color_scheme}"
        )
        _assert_layout(driver, color_scheme)
        saved = save_shot(
            driver, f"tutor-check-graded-{color_scheme}-{browser_name}-{VIEWPORT_WIDTH}"
        )
    _assert_shot_written(saved)


def test_selected_paragraph_travels_with_the_typed_question(
    browser_name: str, driver: Any, page_server: str
) -> None:
    received: list[str] = []
    bodies: list[str] = []
    open_panel(driver, browser_name)
    with stub_core(_routes(), received, bodies) as core_base:
        seed_session(driver, core_base)
        grant_host_permission(driver, core_base)
        driver.get(f"{page_server}{FLOAT_PATH}")
        open_main_card(driver)
        open_assistant(driver)
        # The selection is made after the typing: typing moves it. The send then carries the paragraph.
        _ask(driver, QUESTION, before_send=lambda d: d.execute_script(SELECT_PARAGRAPH_SCRIPT))

    posts = [
        json.loads(body)
        for line, body in zip(received, bodies, strict=True)
        if line == f"POST {TURNS_PATH}"
    ]
    assert len(posts) == 1, f"expected one turn post, got {len(posts)}"
    assert posts[0]["text"] == QUESTION, posts[0]
    assert PARAGRAPH_TEXT in posts[0].get("paragraph", ""), posts[0]
