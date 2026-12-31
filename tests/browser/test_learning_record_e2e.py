"""Browser proof of the one learning record on the real stack: a source quiz lowers a Known concept only on the person's word.

The real core, the real database and the shared OIDC harness (oidc_harness.py, scan_e2e_support.py for the
sign-in). No route is mocked: the questions of the page are seeded in the scratch database, the quiz is
walked in the page card, and Today and Library are read in the panel. A quiz source must be https, so the
test page is served under an https address by open_served_page and nothing leaves 127.0.0.1. Chrome only
for the served page; both browsers run the panel steps.
"""

from __future__ import annotations

import hashlib
from collections.abc import Sequence
from typing import Any

from kata_core.storage.concepts import create_concept, set_concept_mark
from kata_core.storage.quiz import put_questions, put_source
from kata_core.storage.quiz_sources import ensure_seeded
from kata_core.storage.taxonomy import ensure_category, ensure_topic
from support.fake_idp import FakeIdp
from support.learning import mark_of
from support.scratch_db import ScratchDatabase

from browser import oidc_harness, scan_e2e_support
from browser.fake_anthropic import fake_anthropic, line_reply
from browser.panel_page import deep_click, deep_exists, deep_find_all
from browser.scan_e2e_support import PLAN, open_page_and_signed_in_panel
from browser.study_e2e_support import open_main_card, text_of, wait_exists
from browser.waits import wait_until

# Re-exported so pytest registers the harness and scan fixtures for this module.
cfg = oidc_harness.cfg
db = oidc_harness.db
fake_idp = oidc_harness.fake_idp
oidc_core = oidc_harness.oidc_core
dev_db_env = oidc_harness.dev_db_env
browser_name = scan_e2e_support.browser_name
granted_hosts = scan_e2e_support.granted_hosts

WAIT_SECONDS = 30
PAGE_URL = "https://docs.python.org/3/tutorial/generators.html"
PAGE_HTML = (
    '<!doctype html><html><head><link rel="icon" href="data:,"><title>Lesson</title></head>'
    '<body><div id="lesson">A lesson about generators.</div></body></html>'
)
GENERATOR_QUOTE = "A generator function yields its values lazily"
GENERATOR_QUESTION = "What does a Generator hand back one at a time?"
GENERATOR_RIGHT = "yielded values"
GENERATOR_WRONG = "a whole list"
ITERATOR_QUOTE = "Each iterator implements the method called next"
ITERATOR_QUESTION = "Which protocol step does an Iterator provide?"
ITERATOR_RIGHT = "asking for the following item"
RIGHT_CHOICES = {GENERATOR_QUESTION: GENERATOR_RIGHT, ITERATOR_QUESTION: ITERATOR_RIGHT}
QUOTES = {GENERATOR_QUESTION: GENERATOR_QUOTE, ITERATOR_QUESTION: ITERATOR_QUOTE}
GENERATOR = "Generator"

QUIZ_CARD = ".card-quiz"
CARD_QUIZ_SELECTOR = ".card-main .quiz"
TAB_TODAY = "nav.tabs wa-tab.tab-today"
TAB_LIBRARY = "nav.tabs wa-tab.tab-review"
EXPAND_ALL = "button.expand-all"
REVIEW_ROW = ".review-row"
EVIDENCE_TOGGLE = ".evidence-toggle"
EVIDENCE_ITEM = ".concept-evidence .evidence-item"
LOWER_CARD = "section.today .lower-question"
LOWER_ACTIONS = "section.today .lower-question-actions > *"
MOVE_TO_LEARNING = "Move to Learning"
KEEP_AS_KNOWN = "Keep as Known"
# The evidence lines of the two decisions, as the panel words them (strings.ts lowerKept, lowerLowered).
KEPT_EVIDENCE = "Answered a lower question: kept as Known."
LOWERED_EVIDENCE = "Answered a lower question: moved to Learning."


def _model_reply(body: dict[str, Any]) -> str:
    """The fake model is never asked here: the quiz is seeded and walked without a model call."""
    return line_reply(body, plan=PLAN)


def _click(driver: Any, selector: str) -> None:
    wait_until(driver, WAIT_SECONDS, lambda d: deep_click(d, selector))


def _click_text(driver: Any, selector: str, label: str) -> None:
    """Waits for the enabled element matching selector whose text holds label, then script clicks it."""

    def clicked(d: Any) -> bool:
        for element in deep_find_all(d, selector):
            if label in (element.get_attribute("textContent") or "") and element.is_enabled():
                d.execute_script("arguments[0].click()", element)
                return True
        return False

    wait_until(driver, WAIT_SECONDS, clicked)


def _query(db: ScratchDatabase, sql: str, params: Sequence[Any] = ()) -> list[tuple[Any, ...]]:
    with db.connect() as conn:
        return conn.execute(sql, params).fetchall()


def _user_id(db: ScratchDatabase) -> int:
    """The signed-in person: the only account of the scratch database."""
    rows = _query(db, "SELECT id FROM users")
    assert len(rows) == 1, rows
    return int(rows[0][0])


def _seed_questions(db: ScratchDatabase, user_id: int, url: str) -> None:
    """The cached questions of `url` owned by `user_id`, from a trusted source of that user."""
    with db.connect(autocommit=True) as conn:
        ensure_seeded(conn, user_id)
        for question in RIGHT_CHOICES:
            # Each quote has its own source digest, so every question's quote is the one its source holds.
            quote = QUOTES[question]
            digest = hashlib.sha256(quote.encode("utf-8")).hexdigest()
            source_id = put_source(conn, url, 1, "test licence", None, digest)
            item = {
                "question": question,
                "choices": [RIGHT_CHOICES[question], GENERATOR_WRONG, "maybe"],
                "answer_index": 0,
                "quote": quote,
            }
            put_questions(conn, source_id, [item], owner_user_id=user_id)


def _open_card_quiz(driver: Any, page: str) -> None:
    """Loads the https page in the page tab and presses the card's Quiz button."""
    driver.switch_to.window(page)
    oidc_harness.open_served_page(driver, PAGE_URL, PAGE_HTML)
    open_main_card(driver)
    _click(driver, CARD_QUIZ_SELECTOR)
    wait_exists(driver, QUIZ_CARD)


def _answer(driver: Any, choice: str) -> None:
    """Picks `choice` on the card question, waits for the verdict and goes on."""
    _click_text(driver, f"{QUIZ_CARD} .quiz-choice button", choice)
    wait_exists(driver, f"{QUIZ_CARD} .quiz-verdict")
    _click(driver, f"{QUIZ_CARD} .quiz-verdict button.next")


def _walk_quiz(driver: Any) -> None:
    """Answers every question of the card quiz up to its result: the Generator question gets a wrong pick."""
    seen: list[str] = []
    while not deep_exists(driver, f"{QUIZ_CARD} .quiz-result-screen"):
        selector = f"{QUIZ_CARD} p.question"
        wait_until(driver, WAIT_SECONDS, lambda d: text_of(d, selector) not in ("", *seen))
        question = text_of(driver, selector)
        seen.append(question)
        _answer(
            driver, GENERATOR_WRONG if question == GENERATOR_QUESTION else RIGHT_CHOICES[question]
        )


def _open_panel_tab(driver: Any, panel: str, selector: str) -> None:
    driver.switch_to.window(panel)
    _click(driver, selector)


def _wait_lower_card(driver: Any) -> None:
    """Waits until the lower question of GENERATOR is on screen: a hidden card has no box."""

    def shown(d: Any) -> bool:
        return any(
            d.execute_script("return arguments[0].getBoundingClientRect().height > 0", title)
            for title in deep_find_all(d, f"{LOWER_CARD} h3")
        ) and (text_of(d, f"{LOWER_CARD} h3") == GENERATOR)

    wait_until(driver, WAIT_SECONDS, shown)


def _click_lower_button(driver: Any, label: str) -> None:
    """A WebDriver click, which refuses a button the person cannot see."""

    def clicked(d: Any) -> bool:
        for element in deep_find_all(d, LOWER_ACTIONS):
            if label in (element.get_attribute("textContent") or "") and element.is_enabled():
                element.click()
                return True
        return False

    wait_until(driver, WAIT_SECONDS, clicked)


def _review_row(driver: Any, label: str) -> Any:
    """The Library row of the concept `label`, or None while it is not drawn."""
    for row in deep_find_all(driver, REVIEW_ROW):
        if (
            driver.execute_script(
                "return arguments[0].querySelector('.label')?.textContent.trim()", row
            )
            == label
        ):
            return row
    return None


def _toggle_evidence(driver: Any, label: str) -> None:
    """Expands the evidence of the Library row `label` (the row must be drawn)."""

    def toggled(d: Any) -> bool:
        row = _review_row(d, label)
        if row is None:
            return False
        if (
            d.execute_script(
                "return arguments[0].querySelector('.evidence-toggle')?.getAttribute('aria-expanded')",
                row,
            )
            == "true"
        ):
            return True
        d.execute_script("arguments[0].querySelector('.evidence-toggle').click()", row)
        return True

    wait_until(driver, WAIT_SECONDS, toggled)


def _row_toggle_text(driver: Any, label: str) -> str:
    row = _review_row(driver, label)
    assert row is not None, label
    return str(
        driver.execute_script(
            "return arguments[0].querySelector('.evidence-toggle').textContent", row
        )
    )


def _mark_state(db: ScratchDatabase, user_id: int, concept_id: int) -> str | None:
    with db.connect() as conn:
        mark = mark_of(conn, user_id, concept_id)
    return None if mark is None else mark[0]


def _open_lower_count(db: ScratchDatabase, user_id: int, concept_id: int) -> int:
    rows = _query(
        db,
        "SELECT count(*) FROM study_lower_questions WHERE user_id = %s AND concept_id = %s AND status = 'open'",
        (user_id, concept_id),
    )
    return int(rows[0][0])


def _lower_total(db: ScratchDatabase, user_id: int, concept_id: int) -> int:
    rows = _query(
        db,
        "SELECT count(*) FROM study_lower_questions WHERE user_id = %s AND concept_id = %s",
        (user_id, concept_id),
    )
    return int(rows[0][0])


def test_known_concept_is_lowered_only_on_the_persons_word(
    driver: Any,
    browser_name: str,
    page_server: str,
    oidc_core: str,
    fake_idp: FakeIdp,
    db: ScratchDatabase,
) -> None:
    with fake_anthropic([], answer_for=_model_reply) as anthropic:
        page, panel = open_page_and_signed_in_panel(
            driver, browser_name, page_server, oidc_core, fake_idp, anthropic
        )
        user_id = _user_id(db)
        with db.connect(autocommit=True) as conn:
            topic = ensure_topic(conn, ensure_category(conn, "Programming"), "Python")
            generator = create_concept(conn, topic, GENERATOR)
            set_concept_mark(conn, user_id, generator, "known")
        _seed_questions(db, user_id, PAGE_URL)

        # C1: a source quiz answer on the Known concept fails; the Library still shows Known.
        _open_card_quiz(driver, page)
        _walk_quiz(driver)
        assert _mark_state(db, user_id, generator) == "known"
        assert _open_lower_count(db, user_id, generator) == 1
        _open_panel_tab(driver, panel, TAB_LIBRARY)
        _click(driver, EXPAND_ALL)
        wait_until(driver, WAIT_SECONDS, lambda d: "Known" in _row_toggle_text(d, GENERATOR))

        # C1: Today shows the question with the failed answer.
        _open_panel_tab(driver, panel, TAB_TODAY)
        _wait_lower_card(driver)
        card = text_of(driver, LOWER_CARD)
        assert GENERATOR_QUESTION in card and GENERATOR_WRONG in card, card

        # C1: Keep as Known keeps the concept Known and closes the question.
        _click_lower_button(driver, KEEP_AS_KNOWN)
        wait_until(driver, WAIT_SECONDS, lambda d: not deep_exists(d, LOWER_CARD))
        assert _mark_state(db, user_id, generator) == "known"
        assert _open_lower_count(db, user_id, generator) == 0

        # C1: a second failure asks again.
        _open_card_quiz(driver, page)
        _walk_quiz(driver)
        _open_panel_tab(driver, panel, TAB_TODAY)
        _wait_lower_card(driver)
        assert _lower_total(db, user_id, generator) == 2

        # C1: Move to Learning lowers the concept.
        _click_lower_button(driver, MOVE_TO_LEARNING)
        wait_until(driver, WAIT_SECONDS, lambda d: not deep_exists(d, LOWER_CARD))
        # C2: the end state in the database, through the learning helper.
        assert _mark_state(db, user_id, generator) == "learning"
        assert _open_lower_count(db, user_id, generator) == 0

        # C1: the Library shows Learning with the mark, the failed answers and both decisions as evidence.
        _open_panel_tab(driver, panel, TAB_LIBRARY)
        _click(driver, EXPAND_ALL)
        wait_until(driver, WAIT_SECONDS, lambda d: "Learning" in _row_toggle_text(d, GENERATOR))
        _toggle_evidence(driver, GENERATOR)
        wait_until(driver, WAIT_SECONDS, lambda d: deep_exists(d, EVIDENCE_ITEM))
        items = [
            driver.execute_script("return arguments[0].textContent", element)
            for element in deep_find_all(driver, EVIDENCE_ITEM)
        ]
        assert len(items) >= 4, items
        assert sum(GENERATOR_WRONG in item for item in items) == 2, items
        assert sum(KEPT_EVIDENCE in item for item in items) == 1, items
        assert sum(LOWERED_EVIDENCE in item for item in items) == 1, items
