"""Browser proof on the real stack: add a quiz source, quiz the page, quiz the track.

The real core, the real worker and the fake model, as the study tests use (scan_e2e_support.py for the
fixtures and sign-in). "Quiz this page" is the Quiz button of the card on the page; "Quiz this track"
is the Quiz button of the track detail in the panel. A quiz source must be https, so the test page is
served under an https address by open_served_page and nothing leaves 127.0.0.1. Chrome only.
"""

from __future__ import annotations

import hashlib
import json
import sys
import threading
from collections.abc import Sequence
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Any

import pytest

from kata_core.jobs.queue import claim_next, complete
from kata_core.planning.goals_store import add_source, create_goal
from kata_core.planning.tracks_store import create_track
from kata_core.quiz import job_kinds, service
from kata_core.quiz.job_kinds import QUIZ_FETCH_KIND
from kata_core.quiz.questions import SOURCE_BEGIN
from kata_core.storage.concepts import create_concept, set_concept_mark
from kata_core.storage.quiz import put_questions, put_source
from kata_core.storage.quiz_sources import ensure_seeded
from kata_core.storage.taxonomy import ensure_category, ensure_topic
from kata_core.storage.users import create_user
from support.fake_idp import FakeIdp
from support.learning import mark_of
from support.scratch_db import ScratchDatabase

from browser import oidc_harness, scan_e2e_support
from browser.fake_anthropic import RecordedRequest, fake_anthropic, line_reply, study_prompts
from browser.panel_page import deep_click, deep_exists, deep_find, deep_find_all
from browser.scan_e2e_support import PLAN, jobs_rows, open_page_and_signed_in_panel
from browser.study_e2e_support import open_main_card, text_of, wait_exists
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

WAIT_SECONDS = 30
GENERATE_WAIT_SECONDS = 120
LEASE_SECONDS = 60

PAGE_URL = "https://docs.python.org/3/tutorial/generators.html"
OTHER_URL = "https://docs.python.org/3/tutorial/classes.html"
EMPTY_URL = "https://docs.python.org/3/tutorial/modules.html"
PAGE_HTML = (
    '<!doctype html><html><head><link rel="icon" href="data:,"><title>Lesson</title></head>'
    '<body><div id="lesson">A lesson about generators.</div></body></html>'
)

GENERATOR_QUOTE = "A generator function yields its values lazily"
ITERATOR_QUOTE = "Each iterator implements the method called next"
PAGE_TEXT = f"{GENERATOR_QUOTE}. {ITERATOR_QUOTE}."
GENERATOR_QUESTION = "What does a Generator hand back one at a time?"
ITERATOR_QUESTION = "Which protocol step does an Iterator provide?"
GENERATOR_RIGHT = "yielded values"
GENERATOR_WRONG = "a whole list"
ITERATOR_RIGHT = "asking for the following item"
QUIZ_PROMPT_MARKER = "Write multiple-choice questions"
QUIZ_REPLY = "\n".join(
    [
        f"Q: {GENERATOR_QUESTION}",
        f"RIGHT: {GENERATOR_RIGHT}",
        f"CHOICE: {GENERATOR_WRONG}",
        "CHOICE: nothing at all",
        f"QUOTE: {GENERATOR_QUOTE}",
        f"Q: {ITERATOR_QUESTION}",
        f"RIGHT: {ITERATOR_RIGHT}",
        "CHOICE: closing the file",
        "CHOICE: sorting the data",
        f"QUOTE: {ITERATOR_QUOTE}",
    ]
)
RIGHT_CHOICES = {GENERATOR_QUESTION: GENERATOR_RIGHT, ITERATOR_QUESTION: ITERATOR_RIGHT}
QUOTES = {GENERATOR_QUESTION: GENERATOR_QUOTE, ITERATOR_QUESTION: ITERATOR_QUOTE}

OTHER_PAGE_QUESTION = "What does another page of this person ask?"
SECOND_USER_QUESTION = "What does a second person ask about this page?"
TRACK_NAME = "Python track"
BARE_TRACK_NAME = "Track without pages"
TRACK_DEADLINE = date(2030, 1, 1)

CARD_QUIZ_SELECTOR = ".card-main .quiz"
CARD = ".card-quiz"
PANEL_QUIZ = "section.quiz-run"
TAB_TRACKS = "nav.tabs wa-tab.tab-tracks"
TRACK_CARD = "section.tracks-tab wa-card"
DETAIL_QUIZ = "section.track-detail button.btn.quiz"
DETAIL_BACK = "section.track-detail button.btn.back"


def _model_reply(body: dict[str, Any]) -> str:
    """The fake model: the quiz lines for the quiz prompt, the scan lines for anything else."""
    if QUIZ_PROMPT_MARKER in json.dumps(body):
        return QUIZ_REPLY
    return line_reply(body, plan=PLAN)


def _click(driver: Any, selector: str) -> None:
    from selenium.common.exceptions import StaleElementReferenceException

    def clicked(d: Any) -> bool:
        try:
            return deep_click(d, selector)
        except StaleElementReferenceException:
            return False  # the panel redrew between the find and the click: find it again

    wait_until(driver, WAIT_SECONDS, clicked)


def _click_text(driver: Any, selector: str, label: str) -> None:
    """Waits for the enabled element matching selector whose text holds label, then script clicks it."""

    def clicked(d: Any) -> bool:
        for element in deep_find_all(d, selector):
            if label in (element.get_attribute("textContent") or "") and element.is_enabled():
                d.execute_script("arguments[0].click()", element)
                return True
        return False

    wait_until(driver, WAIT_SECONDS, clicked)


def _mark_known(driver: Any, label: str) -> None:
    """Presses Mark as Known on the result screen line of the concept `label`."""
    for item in deep_find_all(driver, f"{CARD} .quiz-concept"):
        if label in (item.get_attribute("textContent") or ""):
            driver.execute_script("arguments[0].querySelector('button').click()", item)
            return
    raise AssertionError(f"no result line for {label}")


def _open_track(driver: Any, name: str) -> None:
    """Presses Open on the Tracks tab card of the track `name`."""

    def opened(d: Any) -> bool:
        for card in deep_find_all(d, TRACK_CARD):
            if name in (card.get_attribute("textContent") or ""):
                d.execute_script("arguments[0].querySelector('button.open-track').click()", card)
                return True
        return False

    wait_until(driver, WAIT_SECONDS, opened)


def _query(db: ScratchDatabase, sql: str, params: Sequence[Any] = ()) -> list[tuple[Any, ...]]:
    with db.connect() as conn:
        return conn.execute(sql, params).fetchall()


def _user_id(db: ScratchDatabase) -> int:
    """The signed-in person: the only account before a test seeds a second one."""
    rows = _query(db, "SELECT id FROM users")
    assert len(rows) == 1, rows
    return int(rows[0][0])


def _seed_questions(db: ScratchDatabase, user_id: int, url: str, question: str) -> None:
    """One cached question of `url` owned by `user_id`, from a trusted source of that user."""
    quote = QUOTES.get(question, f"{question} The reference text says so.")
    with db.connect(autocommit=True) as conn:
        ensure_seeded(conn, user_id)
        digest = hashlib.sha256(quote.encode("utf-8")).hexdigest()
        source_id = put_source(conn, url, 1, "test licence", None, digest)
        item = {
            "question": question,
            "choices": [RIGHT_CHOICES.get(question, "yes"), "no", "maybe"],
            "answer_index": 0,
            "quote": quote,
        }
        put_questions(conn, source_id, [item], owner_user_id=user_id)


def _open_add_source(driver: Any, panel: str, url: str) -> None:
    """Types `url` on the panel's Allowed sources page and presses Add."""
    driver.switch_to.window(panel)
    _click(driver, ".panel-head wa-button.open-settings")
    _click(driver, "section.settings-home wa-button.open-allowlist")
    # The page redraws when its list arrives: type only after that, or the typed box is gone.
    wait_exists(driver, "section.settings-allowlist ul.allowlist-trusted li")
    box = deep_find(driver, "section.settings-allowlist input.quiz-source-address")
    assert box is not None
    box.send_keys(url)
    _click(driver, "section.settings-allowlist wa-button.quiz-source-add")


def _run_fetch_job(db: ScratchDatabase, monkeypatch: pytest.MonkeyPatch) -> str:
    """Runs the queued quiz fetch job through its handler with a fake page text; returns the address fetched."""
    fetched: list[str] = []

    def fake_fetch_text(url: str, **_: Any) -> str:
        fetched.append(url)
        return PAGE_TEXT

    monkeypatch.setattr(service, "fetch_text", fake_fetch_text)
    with db.connect(autocommit=True) as conn:
        job = claim_next(
            conn, _user_id(db), datetime.now(UTC), LEASE_SECONDS, kinds=(QUIZ_FETCH_KIND,)
        )
        assert job is not None
        job_kinds.fetch_handler(conn, job)
        assert complete(conn, job.id, job.user_id, None)
    assert len(fetched) == 1, fetched
    return fetched[0]


def _open_card_quiz(driver: Any, page: str, url: str) -> None:
    """Loads the https page `url` in the page tab and presses the card's Quiz button."""
    driver.switch_to.window(page)
    oidc_harness.open_served_page(driver, url, PAGE_HTML)
    open_main_card(driver)
    _click(driver, CARD_QUIZ_SELECTOR)
    wait_exists(driver, CARD)


def _question_on_screen(driver: Any, root: str, seen: list[str]) -> str:
    """Waits for a question under root that is not in seen; returns it."""
    selector = f"{root} p.question"
    wait_until(driver, WAIT_SECONDS, lambda d: text_of(d, selector) not in ("", *seen))
    return text_of(driver, selector)


def _answer(driver: Any, root: str, question: str, choice: str) -> None:
    """Picks `choice`, checks the right choice and its quote show, and goes on."""
    _click_text(driver, f"{root} .quiz-choice button", choice)
    wait_exists(driver, f"{root} .quiz-verdict")
    marked = [
        element.get_attribute("textContent") or ""
        for element in deep_find_all(driver, f"{root} .quiz-choice")
        if "Right answer" in (element.get_attribute("textContent") or "")
    ]
    assert len(marked) == 1 and RIGHT_CHOICES.get(question, "yes") in marked[0], marked
    if question in QUOTES:
        assert QUOTES[question] in text_of(driver, f"{root} .quiz-quote")
    _click(driver, f"{root} .quiz-verdict button.next")


def _walk_quiz(driver: Any, root: str, wrong: str | None = None) -> list[str]:
    """Answers every question of the open quiz up to its result screen; returns the questions shown.

    The question `wrong` gets a wrong pick, every other one the right pick.
    """
    seen: list[str] = []
    while not deep_exists(driver, f"{root} .quiz-result-screen"):
        question = _question_on_screen(driver, root, seen)
        seen.append(question)
        choice = GENERATOR_WRONG if question == wrong else RIGHT_CHOICES.get(question, "yes")
        _answer(driver, root, question, choice)
        wait_until(
            driver,
            WAIT_SECONDS,
            lambda d: (
                deep_exists(d, f"{root} .quiz-result-screen")
                or text_of(d, f"{root} p.question") not in ("", *seen)
            ),
        )
    return seen


def _mark_state(db: ScratchDatabase, user_id: int, concept_id: int) -> str | None:
    with db.connect() as conn:
        mark = mark_of(conn, user_id, concept_id)
    return None if mark is None else mark[0]


def test_added_source_is_quizzed_on_its_page(
    driver: Any,
    browser_name: str,
    page_server: str,
    oidc_core: str,
    fake_idp: FakeIdp,
    db: ScratchDatabase,
    worker: threading.Thread,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    requests: list[RecordedRequest] = []
    with fake_anthropic(requests, answer_for=_model_reply) as anthropic:
        page, panel = open_page_and_signed_in_panel(
            driver, browser_name, page_server, oidc_core, fake_idp, anthropic
        )

        # C1: the typed address queues a fetch; its page text reaches the model and the questions are stored.
        _open_add_source(driver, panel, PAGE_URL)
        wait_until(
            driver,
            WAIT_SECONDS,
            lambda _d: any(kind == QUIZ_FETCH_KIND for _, kind, _ in jobs_rows(db)),
        )
        user_id = _user_id(db)
        assert _run_fetch_job(db, monkeypatch) == PAGE_URL
        wait_until(
            driver,
            GENERATE_WAIT_SECONDS,
            lambda _d: len(_query(db, "SELECT 1 FROM quiz_question")) == len(RIGHT_CHOICES),
        )
        prompts = study_prompts(requests, QUIZ_PROMPT_MARKER)
        assert len(prompts) == 1, prompts
        assert SOURCE_BEGIN in prompts[0]
        assert PAGE_TEXT in prompts[0]
        owners = _query(db, "SELECT DISTINCT owner_user_id FROM quiz_question")
        assert owners == [(user_id,)], owners

        with db.connect(autocommit=True) as conn:
            topic = ensure_topic(conn, ensure_category(conn, "Programming"), "Python")
            generator = create_concept(conn, topic, "Generator")
            iterator = create_concept(conn, topic, "Iterator")
            set_concept_mark(conn, user_id, generator, "known")
        _seed_questions(db, user_id, OTHER_URL, OTHER_PAGE_QUESTION)

        model_calls = len(requests)
        # C2: only the questions of this page, each with its right choice and quote.
        _open_card_quiz(driver, page, PAGE_URL)
        shown = _walk_quiz(driver, CARD, wrong=GENERATOR_QUESTION)
        assert sorted(shown) == sorted(RIGHT_CHOICES), shown
        # C8: the wrong pick kept the Known concept Known and opened one lower question.
        assert _mark_state(db, user_id, generator) == "known"
        open_questions = _query(
            db,
            "SELECT 1 FROM study_lower_questions WHERE user_id = %s AND concept_id = %s "
            "AND status = 'open'",
            (user_id, generator),
        )
        assert len(open_questions) == 1, open_questions
        assert _mark_state(db, user_id, iterator) == "learning"
        # C2: Mark as Known on the result screen.
        _mark_known(driver, "Iterator")
        wait_until(driver, WAIT_SECONDS, lambda _d: _mark_state(db, user_id, iterator) == "known")
        # C7: answering made no model call.
        assert len(requests) == model_calls, requests[model_calls:]


def test_page_and_track_quiz_show_only_their_own_pages(
    driver: Any,
    browser_name: str,
    page_server: str,
    oidc_core: str,
    fake_idp: FakeIdp,
    db: ScratchDatabase,
) -> None:
    requests: list[RecordedRequest] = []
    with fake_anthropic(requests, answer_for=_model_reply) as anthropic:
        page, panel = open_page_and_signed_in_panel(
            driver, browser_name, page_server, oidc_core, fake_idp, anthropic
        )
        user_id = _user_id(db)
        _seed_questions(db, user_id, PAGE_URL, GENERATOR_QUESTION)
        _seed_questions(db, user_id, OTHER_URL, OTHER_PAGE_QUESTION)
        with db.connect(autocommit=True) as conn:
            second = create_user(conn, "second")
            track = create_track(conn, user_id, TRACK_NAME, TRACK_DEADLINE, 0, [])
            goal = create_goal(conn, user_id, track.id, "Generators", None)
            add_source(conn, user_id, goal.id, "page", PAGE_URL, "")
            create_track(conn, user_id, BARE_TRACK_NAME, TRACK_DEADLINE, 0, [])
        _seed_questions(db, second, PAGE_URL, SECOND_USER_QUESTION)

        # C5: the second person's question of the same page never shows.
        _open_card_quiz(driver, page, PAGE_URL)
        assert _walk_quiz(driver, CARD) == [GENERATOR_QUESTION]

        # C3: a page without questions says so and shows none.
        _open_card_quiz(driver, page, EMPTY_URL)
        wait_exists(driver, f"{CARD} p.quiz-status")
        wait_until(
            driver,
            WAIT_SECONDS,
            lambda d: (
                "No quiz question comes from this page." in text_of(d, f"{CARD} p.quiz-status")
            ),
        )
        assert not deep_exists(driver, f"{CARD} .quiz-choice")

        # C4: the track quiz asks only about the track's page; a track without one says so.
        driver.switch_to.window(panel)
        _click(driver, TAB_TRACKS)
        _open_track(driver, TRACK_NAME)
        _click(driver, DETAIL_QUIZ)
        assert _walk_quiz(driver, PANEL_QUIZ) == [GENERATOR_QUESTION]
        _click(driver, f"{PANEL_QUIZ} wa-button.finish")
        _click(driver, DETAIL_BACK)
        _open_track(driver, BARE_TRACK_NAME)
        _click(driver, DETAIL_QUIZ)
        wait_until(
            driver,
            WAIT_SECONDS,
            lambda d: "from the pages of this track" in text_of(d, f"{PANEL_QUIZ} p.status"),
        )
        assert not deep_exists(driver, f"{PANEL_QUIZ} .quiz-choice")
