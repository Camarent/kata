"""Browser proof: a goal becomes a course path, its lessons are written on open, and Today names the next lesson.

Runs on the real core server, the real worker and the fake model, as test_study_modes_e2e.py does. The track,
goal, source and concepts are seeded in the database. Chrome only. Nothing here reaches beyond 127.0.0.1.
"""

from __future__ import annotations

import json
import sys
import threading
from pathlib import Path
from typing import Any

import pytest

from support.concepts import seed_concept
from support.fake_idp import FakeIdp
from support.scratch_db import ScratchDatabase

from browser import oidc_harness, scan_e2e_support
from browser.fake_anthropic import RecordedRequest, fake_anthropic
from browser.scan_e2e_support import PAGE_PATH, open_page_and_signed_in_panel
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
MODEL_WAIT_SECONDS = 60
TAB_TRACKS = "nav.tabs wa-tab.tab-tracks"
TAB_TODAY = "nav.tabs wa-tab.tab-today"
TRACK_ROW = "section.tracks-tab button.open-track"
TRACK_DETAIL = "section.track-detail"
GENERATE_COURSE = "section.track-detail .btn.generate-course"
OUTLINE_LESSON = ".path-outline .path-lesson-row"
OUTLINE_CONCEPT = ".path-outline .path-concepts li"
OUTLINE_TITLE_INPUT = ".path-outline .path-lesson-title input"
LESSON_ROW = ".path-lessons .path-lesson-row"
LESSON_NAME = ".path-lessons .path-lesson-name"
LESSON_STATUS = ".path-lessons .path-status"
NEXT_MARK = ".path-lessons .path-next"
CHECK_VERDICT = ".lesson-check-verdict"
TODAY_TEXT = ".today-suggestion p"
LOWER_CARD = ".lower-question"

PHOTOSYNTHESIS = "Photosynthesis"
LIGHT_REACTIONS = "Light reactions"
CALVIN_CYCLE = "Calvin cycle"
SOURCE_TEXT = (
    "Photosynthesis uses light reactions to make ATP. The Calvin cycle fixes carbon into sugar."
)
GOOD_QUOTE = "Photosynthesis uses light reactions to make ATP."
BAD_QUOTE = "Glycolysis happens in the cytoplasm."
PRACTICE_PROMPT = "Which molecule stores the energy?"
CHECK_QUESTION = "What do the light reactions make?"
RIGHT_ANSWER = "ATP"
WRONG_ANSWER = "Glucose"
TRACK_NAME = "Biology track"
GOAL_NAME = "Plant energy"
RENAMED_TITLE = "Renamed light"
OPEN_COURSE = "Open course"
OPEN_LESSON = "Open lesson"
TRY_AGAIN = "Try again"
START_COURSE = "Start course"
MOVE_DOWN = "Move down"
ANSWER = "Answer"
MOVE_TO_LEARNING = "Move to Learning"


def _present(driver: Any, selector: str) -> bool:
    return bool(driver.execute_script("return !!document.querySelector(arguments[0])", selector))


def _count(driver: Any, selector: str) -> int:
    return int(
        driver.execute_script("return document.querySelectorAll(arguments[0]).length", selector)
    )


def _click(driver: Any, selector: str) -> None:
    driver.execute_script("document.querySelector(arguments[0]).click()", selector)


def _click_text(driver: Any, selector: str, text: str, within: str = "") -> None:
    """Click the first element of selector (inside within, when given) whose text is exactly text."""
    driver.execute_script(
        "const scope = arguments[2] ? document.querySelector(arguments[2]) : document;"
        "const el = [...scope.querySelectorAll(arguments[0])].find(e => e.textContent.trim() === arguments[1]);"
        "if (!el) throw new Error('no element with text ' + arguments[1]);"
        "el.click();",
        selector,
        text,
        within,
    )


def _texts(driver: Any, selector: str) -> list[str]:
    return list(
        driver.execute_script(
            "return [...document.querySelectorAll(arguments[0])].map(e => e.textContent.trim())",
            selector,
        )
    )


def _values(driver: Any, selector: str) -> list[str]:
    return list(
        driver.execute_script(
            "return [...document.querySelectorAll(arguments[0])].map(e => e.value)", selector
        )
    )


def _set_value(driver: Any, selector: str, value: str) -> None:
    driver.execute_script(
        "const el = document.querySelector(arguments[0]); el.value = arguments[1];"
        "el.dispatchEvent(new Event('input', { bubbles: true }));",
        selector,
        value,
    )


def _user_id(db: ScratchDatabase) -> int:
    """The one signed-in person; the panel's sign-in creates the users row."""
    with db.connect() as conn:
        rows = conn.execute("SELECT id FROM users").fetchall()
    assert len(rows) == 1, rows
    return int(rows[0][0])


def _study_state(db: ScratchDatabase, user_id: int, concept_id: int) -> str | None:
    with db.connect() as conn:
        row = conn.execute(
            "SELECT state FROM study_known WHERE user_id = %s AND concept_id = %s",
            (user_id, concept_id),
        ).fetchone()
    return None if row is None else str(row[0])


def _course_evidence(db: ScratchDatabase, user_id: int, concept_id: int) -> int:
    """How many history rows of the concept were written as course evidence."""
    with db.connect() as conn:
        row = conn.execute(
            "SELECT count(*) FROM study_known_history WHERE user_id = %s AND concept_id = %s AND kind = 'course'",
            (user_id, concept_id),
        ).fetchone()
    assert row is not None
    return int(row[0])


def seed_track_with_goal(db: ScratchDatabase, user_id: int) -> dict[str, int]:
    """One track with one goal, one pasted source, three concepts and a requires edge.

    Photosynthesis requires Light reactions, so Light reactions is the first lesson of the path. Calvin cycle is
    in another topic, so it is a second lesson. Returns the concept ids by name.
    """
    with db.connect(autocommit=True) as conn:
        track = conn.execute(
            "INSERT INTO track (user_id, name, deadline) VALUES (%s, %s, '2027-06-01') RETURNING id",
            (user_id, TRACK_NAME),
        ).fetchone()
        goal = conn.execute(
            "INSERT INTO track_goal (track_id, name) VALUES (%s, %s) RETURNING id",
            (track[0], GOAL_NAME),
        ).fetchone()
        source = conn.execute(
            "INSERT INTO track_goal_source (goal_id, kind, label, body) "
            "VALUES (%s, 'text', 'Plant notes', %s) RETURNING id",
            (goal[0], SOURCE_TEXT),
        ).fetchone()
        ids = {
            PHOTOSYNTHESIS: seed_concept(conn, PHOTOSYNTHESIS, user_id),
            LIGHT_REACTIONS: seed_concept(conn, LIGHT_REACTIONS, user_id),
            CALVIN_CYCLE: seed_concept(
                conn, CALVIN_CYCLE, user_id, ("Test category", "Carbon topic")
            ),
        }
        for concept in ids.values():
            conn.execute(
                "INSERT INTO track_goal_concept (goal_id, concept_id, source_id) VALUES (%s, %s, %s)",
                (goal[0], concept, source[0]),
            )
        conn.execute(
            "INSERT INTO kg_edges (from_concept_id, to_concept_id, kind) VALUES (%s, %s, 'requires')",
            (ids[PHOTOSYNTHESIS], ids[LIGHT_REACTIONS]),
        )
    return ids


def seed_known(db: ScratchDatabase, user_id: int, concept_id: int) -> None:
    with db.connect(autocommit=True) as conn:
        conn.execute(
            "INSERT INTO study_known (user_id, concept_id, state, confidence, basis) "
            "VALUES (%s, %s, 'known', 'provisional', 'user')",
            (user_id, concept_id),
        )


def _request_json(body: dict[str, Any]) -> dict[str, Any]:
    """The lesson request: the JSON object in the first user message of a Messages body."""
    content = body["messages"][0]["content"]
    text = content if isinstance(content, str) else "".join(b.get("text", "") for b in content)
    return json.loads(text)


def lesson_reply(body: dict[str, Any], quote: str) -> str:
    """The fake model's lesson: one explanation, a quote from `quote`, one practice item and one check question."""
    lesson = _request_json(body)
    source_id = lesson["sources"][0]["id"]
    concept_id = lesson["concepts"][0]["id"]
    return "\n".join(
        [
            "EXPLAIN: Light reactions turn sunlight into chemical energy.",
            f"QUOTE: {source_id} | {quote}",
            "EXAMPLE: A leaf in the sun makes ATP.",
            f"PRACTICE: {PRACTICE_PROMPT} | {RIGHT_ANSWER} | {WRONG_ANSWER}",
            f"CHECK: {concept_id} | {CHECK_QUESTION} | {RIGHT_ANSWER} | {WRONG_ANSWER}",
        ]
    )


def lesson_requests(requests: list[RecordedRequest]) -> list[dict[str, Any]]:
    """The lesson requests sent to the model, as parsed request objects, in order."""
    bodies = [json.loads(r.body) for r in requests if r.body]
    return [
        _request_json(b)
        for b in bodies
        if "lesson_title" in json.dumps(b["messages"][0]["content"])
    ]


class Course:
    """The panel with the goal's course: the helpers that drive the steps of a course."""

    def __init__(self, driver: Any, panel: Any, db: ScratchDatabase, user_id: int) -> None:
        self.driver = driver
        self.panel = panel
        self.db = db
        self.user_id = user_id

    def generate(self) -> None:
        driver = self.driver
        driver.switch_to.window(self.panel)
        wait_until(driver, WAIT_SECONDS, lambda d: _present(d, TAB_TRACKS))
        _click(driver, TAB_TRACKS)
        wait_until(driver, WAIT_SECONDS, lambda d: _count(d, TRACK_ROW) == 1)
        _click(driver, TRACK_ROW)
        wait_until(driver, WAIT_SECONDS, lambda d: _present(d, TRACK_DETAIL))
        _click(driver, GENERATE_COURSE)
        wait_until(driver, WAIT_SECONDS, lambda d: _count(d, OUTLINE_LESSON) == 2)

    def start(self) -> None:
        _click_text(self.driver, "button", START_COURSE)
        wait_until(self.driver, WAIT_SECONDS, lambda d: _count(d, LESSON_ROW) == 2)

    def open_lesson(self, row: int) -> None:
        _click_text(self.driver, "button", OPEN_LESSON, f"{LESSON_ROW}:nth-child({row + 1})")

    def answer(self, text: str) -> None:
        driver = self.driver
        wait_until(
            driver, MODEL_WAIT_SECONDS, lambda d: _count(d, ".lesson-check input[type=radio]") == 2
        )
        _click_text(driver, ".lesson-check label", text)
        _click_text(driver, ".lesson-check button", ANSWER)

    def reopen(self) -> None:
        """Opens the panel again (a fresh load of the panel page) and the course from the Goals tab's list."""
        driver = self.driver
        driver.switch_to.window(self.panel)
        driver.refresh()
        wait_until(driver, WAIT_SECONDS, lambda d: _present(d, TAB_TRACKS))
        _click(driver, TAB_TRACKS)
        wait_until(
            driver, WAIT_SECONDS, lambda d: OPEN_COURSE in _texts(d, "ul.course-list button")
        )
        _click_text(driver, "button", OPEN_COURSE)
        wait_until(driver, WAIT_SECONDS, lambda d: _count(d, LESSON_ROW) == 2)

    def today(self) -> None:
        self.driver.switch_to.window(self.panel)
        _click(self.driver, TAB_TODAY)


def _open_course(
    driver: Any,
    browser_name: str,
    page_server: str,
    oidc_core: str,
    fake_idp: FakeIdp,
    anthropic: str,
    db: ScratchDatabase,
) -> tuple[Course, dict[str, int]]:
    """Signs in, seeds the goal and generates the outline. Returns the course and the concept ids."""
    _page, panel = open_page_and_signed_in_panel(
        driver, browser_name, page_server, oidc_core, fake_idp, anthropic, PAGE_PATH
    )
    user_id = _user_id(db)
    ids = seed_track_with_goal(db, user_id)
    course = Course(driver, panel, db, user_id)
    course.generate()
    return course, ids


@pytest.mark.browser
def test_generate_course_shows_the_outline_with_the_required_concept_first(
    browser_name: str,
    driver: Any,
    page_server: str,
    db: ScratchDatabase,
    fake_idp: FakeIdp,
    oidc_core: str,
    worker: threading.Thread,
) -> None:
    requests: list[RecordedRequest] = []
    with fake_anthropic(requests) as anthropic:
        _open_course(driver, browser_name, page_server, oidc_core, fake_idp, anthropic, db)

        assert _texts(driver, OUTLINE_CONCEPT) == [LIGHT_REACTIONS, PHOTOSYNTHESIS, CALVIN_CYCLE]
        assert requests == [], requests


@pytest.mark.browser
def test_renamed_and_moved_lesson_keeps_its_title_and_place_after_reopen(
    browser_name: str,
    driver: Any,
    page_server: str,
    db: ScratchDatabase,
    fake_idp: FakeIdp,
    oidc_core: str,
    worker: threading.Thread,
) -> None:
    requests: list[RecordedRequest] = []
    with fake_anthropic(requests) as anthropic:
        course, _ids = _open_course(
            driver, browser_name, page_server, oidc_core, fake_idp, anthropic, db
        )
        _set_value(driver, OUTLINE_TITLE_INPUT, RENAMED_TITLE)
        _click_text(driver, "button", MOVE_DOWN, f"{OUTLINE_LESSON}:nth-child(1)")
        wait_until(
            driver, WAIT_SECONDS, lambda d: _values(d, OUTLINE_TITLE_INPUT)[1] == RENAMED_TITLE
        )
        outline = _values(driver, OUTLINE_TITLE_INPUT)

        course.start()
        assert _texts(driver, LESSON_NAME) == outline
        course.reopen()
        assert _texts(driver, LESSON_NAME) == outline
        assert requests == [], requests


@pytest.mark.browser
def test_open_lesson_sends_one_request_for_that_lesson_only(
    browser_name: str,
    driver: Any,
    page_server: str,
    db: ScratchDatabase,
    fake_idp: FakeIdp,
    oidc_core: str,
    worker: threading.Thread,
) -> None:
    requests: list[RecordedRequest] = []
    quote = [GOOD_QUOTE]
    with fake_anthropic(
        requests, answer_for=lambda body: lesson_reply(body, quote[0])
    ) as anthropic:
        course, ids = _open_course(
            driver, browser_name, page_server, oidc_core, fake_idp, anthropic, db
        )
        course.start()
        course.open_lesson(0)
        wait_until(
            driver, MODEL_WAIT_SECONDS, lambda d: _count(d, ".path-lessons .lesson-check") == 1
        )

        sent = lesson_requests(requests)
        assert len(sent) == 1, sent
        assert sorted(c["label"] for c in sent[0]["concepts"]) == sorted(
            [LIGHT_REACTIONS, PHOTOSYNTHESIS]
        )
        assert [s["text"] for s in sent[0]["sources"]] == [SOURCE_TEXT]
        assert _texts(driver, LESSON_STATUS)[0] == "Ready"
        assert _texts(driver, LESSON_STATUS)[1] == "Not written yet"
        assert str(ids[CALVIN_CYCLE]) not in [c["id"] for c in sent[0]["concepts"]]


@pytest.mark.browser
def test_right_answer_is_course_evidence_and_moves_the_concept_to_learning(
    browser_name: str,
    driver: Any,
    page_server: str,
    db: ScratchDatabase,
    fake_idp: FakeIdp,
    oidc_core: str,
    worker: threading.Thread,
) -> None:
    requests: list[RecordedRequest] = []
    with fake_anthropic(
        requests, answer_for=lambda body: lesson_reply(body, GOOD_QUOTE)
    ) as anthropic:
        course, ids = _open_course(
            driver, browser_name, page_server, oidc_core, fake_idp, anthropic, db
        )
        course.start()
        course.open_lesson(0)
        wait_until(
            driver, MODEL_WAIT_SECONDS, lambda d: _count(d, ".path-lessons .lesson-check") == 1
        )
        course.answer(RIGHT_ANSWER)
        wait_until(driver, WAIT_SECONDS, lambda d: _texts(d, CHECK_VERDICT) == ["Right"])

        assert _course_evidence(db, course.user_id, ids[LIGHT_REACTIONS]) == 1
        assert _study_state(db, course.user_id, ids[LIGHT_REACTIONS]) == "learning"


@pytest.mark.browser
def test_wrong_answer_on_a_known_concept_keeps_it_known_until_move_to_learning(
    browser_name: str,
    driver: Any,
    page_server: str,
    db: ScratchDatabase,
    fake_idp: FakeIdp,
    oidc_core: str,
    worker: threading.Thread,
) -> None:
    requests: list[RecordedRequest] = []
    with fake_anthropic(
        requests, answer_for=lambda body: lesson_reply(body, GOOD_QUOTE)
    ) as anthropic:
        course, ids = _open_course(
            driver, browser_name, page_server, oidc_core, fake_idp, anthropic, db
        )
        seed_known(db, course.user_id, ids[LIGHT_REACTIONS])
        course.start()
        course.open_lesson(0)
        wait_until(
            driver, MODEL_WAIT_SECONDS, lambda d: _count(d, ".path-lessons .lesson-check") == 1
        )
        course.answer(WRONG_ANSWER)
        wait_until(driver, WAIT_SECONDS, lambda d: _texts(d, CHECK_VERDICT) == ["Wrong"])
        assert _study_state(db, course.user_id, ids[LIGHT_REACTIONS]) == "known"

        course.today()
        wait_until(driver, WAIT_SECONDS, lambda d: _present(d, LOWER_CARD))
        card = driver.execute_script(
            "return document.querySelector(arguments[0]).textContent", LOWER_CARD
        )
        assert CHECK_QUESTION in card and WRONG_ANSWER in card, card
        _click_text(driver, LOWER_CARD + " button", MOVE_TO_LEARNING)
        wait_until(
            driver,
            WAIT_SECONDS,
            lambda _d: _study_state(db, course.user_id, ids[LIGHT_REACTIONS]) == "learning",
        )


@pytest.mark.browser
def test_today_names_the_next_lesson_after_the_last_answer(
    browser_name: str,
    driver: Any,
    page_server: str,
    db: ScratchDatabase,
    fake_idp: FakeIdp,
    oidc_core: str,
    worker: threading.Thread,
) -> None:
    requests: list[RecordedRequest] = []
    with fake_anthropic(
        requests, answer_for=lambda body: lesson_reply(body, GOOD_QUOTE)
    ) as anthropic:
        course, _ids = _open_course(
            driver, browser_name, page_server, oidc_core, fake_idp, anthropic, db
        )
        course.start()
        next_name = _texts(driver, LESSON_NAME)[1]
        course.open_lesson(0)
        wait_until(
            driver, MODEL_WAIT_SECONDS, lambda d: _count(d, ".path-lessons .lesson-check") == 1
        )
        course.answer(RIGHT_ANSWER)
        wait_until(driver, WAIT_SECONDS, lambda d: _present(d, NEXT_MARK))

        course.today()
        wait_until(
            driver, WAIT_SECONDS, lambda d: any(next_name in text for text in _texts(d, TODAY_TEXT))
        )
        today = _texts(driver, TODAY_TEXT)
        assert any(next_name in text for text in today), today


@pytest.mark.browser
def test_bad_quote_leaves_the_lesson_unwritten_and_try_again_writes_it(
    browser_name: str,
    driver: Any,
    page_server: str,
    db: ScratchDatabase,
    fake_idp: FakeIdp,
    oidc_core: str,
    worker: threading.Thread,
) -> None:
    requests: list[RecordedRequest] = []
    quote = [BAD_QUOTE]
    with fake_anthropic(
        requests, answer_for=lambda body: lesson_reply(body, quote[0])
    ) as anthropic:
        course, _ids = _open_course(
            driver, browser_name, page_server, oidc_core, fake_idp, anthropic, db
        )
        course.start()
        course.open_lesson(1)
        wait_until(
            driver,
            MODEL_WAIT_SECONDS,
            lambda d: _texts(d, LESSON_STATUS)[1] == "Could not be written",
        )

        quote[0] = GOOD_QUOTE
        _click_text(driver, "button", TRY_AGAIN, f"{LESSON_ROW}:nth-child(2)")
        wait_until(driver, MODEL_WAIT_SECONDS, lambda d: _texts(d, LESSON_STATUS)[1] == "Ready")
        assert len(lesson_requests(requests)) == 2
