"""Prototype shots of the exam mode screens: switch, result, proposals, error, pin dot, unreadable notice and import.

Each screen id of the extension inventory (extension/tests/fixtures/screen-inventory.json) has one setup that
drives the built extension through its real controls: the exam mode switch in the side panel, a content page
of the stub site, and the stub core. No DOM is injected: the unreadable question is a static stub page
(tests/browser/pages/exam_unreadable.html). Set KATA_BROWSER_SHOTS_DIR to write the PNGs (see browser/shots.py).
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest

from browser.panel_page import deep_exists, open_header_menu, panel_url
from browser.signed_in import seed_session
from tests.browser.proto_seed import CONCEPT_BY_ID
from tests.browser.proto_shots import assert_group_ids_covered, shoot_widths, signed_in_panel
from tests.browser.shots import load_shot_plan

PLAN = load_shot_plan()

SAMPLE_PATH = "/hover.html"
SESSION_ID = 1
# A port nothing listens on: the core call fails at the network, not with an HTTP status (errorCore path).
DEAD_CORE_URL = "http://127.0.0.1:1"
SWITCH_SELECTOR = "wa-switch.exam-mode-switch"
PIN_DOT_SELECTOR = ".pin-exam-dot"
UNREADABLE_SELECTOR = "#kata-exam-unreadable"
IMPORT_OPEN_SELECTOR = "button.em-import-open"
IMPORT_CHOOSE_SELECTOR = "section.em-import label.em-import-choose"
# Static stub page with two unlabelled radio choices: the reader cannot read it (examModeReader unreadable).
UNREADABLE_PAGE_PATH = "/exam_unreadable.html"
RESULT_HEADING_SELECTOR = "h2.em-result-title"
PASSED_RADIO_SELECTOR = 'input[name="passed"][value="passed"]'
SAVE_RESULT_SELECTOR = "button.em-result-save"
PROPOSALS_SELECTOR = "section.em-proposals"
EMPTY_PROPOSALS_SELECTOR = "p.em-prop-empty"
PROPOSALS_WHY_PATH = f"/exam-mode/sessions/{SESSION_ID}/proposals/why"
# The empty list says why: a reason the core gives for having no proposals.
EMPTY_PROPOSALS_WHY = {"reason": "pending"}
EMPTY_PROPOSALS_SCREENS = frozenset({"em-proposals-empty"})
START_REQUEST = "POST /exam-mode/sessions"
END_REQUEST = f"POST /exam-mode/sessions/{SESSION_ID}/end"
ERROR_CORE_TEXT = "Kata core is not reachable. Exam mode is off."
TEXT_SCRIPT = "return document.body.innerText.includes(arguments[0])"
PROPOSAL_CONCEPT_ID = 11
STUB_PROPOSALS = [
    {
        "key": "seq",
        "concept_id": PROPOSAL_CONCEPT_ID,
        "topic_id": None,
        "name": CONCEPT_BY_ID["seq"].label,
        "decision": None,
    }
]


def _session(ended: bool) -> dict[str, Any]:
    # Timestamps follow the clock: the extension ends a session idle past idle_timeout_seconds.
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


IMPORT_TICKET = 5
IMPORT_PREVIEW_TITLE = "stub exam"
# One choice over 80 characters, so the preview row must wrap inside the panel width.
LONG_CHOICE = (
    "a practised form of the sequence, written out in full so that the choice has to wrap "
    "onto more than one line of a narrow panel"
)
IMPORT_PREVIEW_QUESTIONS = [
    {
        "position": 1,
        "question": "Right answer question?",
        "choices": [LONG_CHOICE, "a bird"],
        "answer": LONG_CHOICE,
        "picked": LONG_CHOICE,
        "correct": True,
        "concept_ids": [],
        "proposed_names": [],
    },
    {
        "position": 2,
        "question": "Wrong answer question?",
        "choices": ["a practised form", "a bird"],
        "answer": "a practised form",
        "picked": "a bird",
        "correct": False,
        "concept_ids": [],
        "proposed_names": [],
    },
    {
        "position": 3,
        "question": "Unsure question?",
        "choices": ["a practised form", "a bird"],
        "answer": "a practised form",
        "picked": "",
        "correct": False,
        "concept_ids": [],
        "proposed_names": [],
    },
]
IMPORT_PREVIEW_TEXT = "Right answer question?\nWrong answer question?\nUnsure question?\n"
IMPORT_SECTION_SELECTOR = "section.em-import"
IMPORT_QUESTION_SELECTOR = "li.em-import-question"
IMPORT_FILE_SELECTOR = ".em-import-choose input[type=file]"
# Left and right edges of every element matching the selector, read in the page (the panel is light DOM).
EDGES_SCRIPT = (
    "return [...document.querySelectorAll(arguments[0])].map((e) => {"
    " const r = e.getBoundingClientRect(); return [r.left, r.right]; });"
)


def _stub_routes(proposals: list[dict[str, Any]] = STUB_PROPOSALS) -> dict[str, Any]:
    return {
        "/exam-mode/sessions": _session(ended=False),
        f"/exam-mode/sessions/{SESSION_ID}/signals": {
            "position": 1,
            "status": "recorded",
            "recorded": True,
        },
        f"/exam-mode/sessions/{SESSION_ID}/end": _session(ended=True),
        f"/exam-mode/sessions/{SESSION_ID}/result": _session(ended=True),
        f"/exam-mode/sessions/{SESSION_ID}/proposals": proposals,
        PROPOSALS_WHY_PATH: EMPTY_PROPOSALS_WHY,
        "/exam-mode/import": {"ticket": IMPORT_TICKET, "status": "pending"},
        f"/exam-mode/import/{IMPORT_TICKET}": {
            "ticket": IMPORT_TICKET,
            "status": "ready",
            "preview": {"title": IMPORT_PREVIEW_TITLE, "questions": IMPORT_PREVIEW_QUESTIONS},
        },
    }


@dataclass(frozen=True, slots=True)
class ShotContext:
    """What a setup drives: the panel and the stub-site page, the stub core's URL, its received requests and a scratch folder."""

    driver: Any
    browser_name: str
    wait: Any
    base_url: str
    page_server: str
    page_url: str
    received: list[str]
    scratch_dir: Path


def _wait_text(ctx: ShotContext, text: str) -> None:
    ctx.wait.until(lambda d: d.execute_script(TEXT_SCRIPT, text))


def _wait_present(ctx: ShotContext, selector: str) -> None:
    ctx.wait.until(
        lambda d: d.execute_script("return !!document.querySelector(arguments[0])", selector)
    )


def _open_panel(ctx: ShotContext) -> None:
    ctx.driver.get(panel_url(ctx.browser_name))
    _wait_present(ctx, SWITCH_SELECTOR)
    open_header_menu(ctx.driver)


def _set_exam_mode(ctx: ShotContext, on: bool) -> None:
    """Click the switch when it is in the other state, and wait for the core request the click sends."""
    _open_panel(ctx)
    is_on = ctx.driver.execute_script(
        "const s = document.querySelector(arguments[0]); return s.checked === true || s.hasAttribute('checked');",
        SWITCH_SELECTOR,
    )
    if bool(is_on) == on:
        return
    request, sent = (START_REQUEST, "start") if on else (END_REQUEST, "end")
    before = ctx.received.count(request)
    ctx.driver.execute_script("document.querySelector(arguments[0]).click()", SWITCH_SELECTOR)
    ctx.wait.until(lambda _: ctx.received.count(request) > before, f"no exam mode {sent} request")


def _setup_switch(ctx: ShotContext) -> None:
    _open_panel(ctx)


def _setup_pin(ctx: ShotContext) -> None:
    _set_exam_mode(ctx, on=True)
    ctx.driver.get(ctx.page_url)
    ctx.wait.until(lambda d: deep_exists(d, PIN_DOT_SELECTOR))


def _setup_result(ctx: ShotContext) -> None:
    _set_exam_mode(ctx, on=True)
    _set_exam_mode(ctx, on=False)
    _wait_present(ctx, RESULT_HEADING_SELECTOR)


def _setup_proposals(ctx: ShotContext) -> None:
    _setup_result(ctx)
    ctx.driver.execute_script("document.querySelector(arguments[0]).click()", PASSED_RADIO_SELECTOR)
    ctx.driver.execute_script("document.querySelector(arguments[0]).click()", SAVE_RESULT_SELECTOR)
    _wait_present(ctx, PROPOSALS_SELECTOR)


def _setup_proposals_empty(ctx: ShotContext) -> None:
    # The stub core answers an empty list, so the screen asks for and draws the reason line.
    _setup_result(ctx)
    ctx.driver.execute_script("document.querySelector(arguments[0]).click()", PASSED_RADIO_SELECTOR)
    ctx.driver.execute_script("document.querySelector(arguments[0]).click()", SAVE_RESULT_SELECTOR)
    _wait_present(ctx, EMPTY_PROPOSALS_SELECTOR)
    _assert_inside_width(ctx.driver, EMPTY_PROPOSALS_SELECTOR)


def _setup_error(ctx: ShotContext) -> None:
    # Seed the panel with a core nobody listens on, so starting exam mode fails at the network.
    seed_session(ctx.driver, DEAD_CORE_URL)
    _open_panel(ctx)
    ctx.driver.execute_script("document.querySelector(arguments[0]).click()", SWITCH_SELECTOR)
    _wait_text(ctx, ERROR_CORE_TEXT)


def _setup_unreadable(ctx: ShotContext) -> None:
    _set_exam_mode(ctx, on=True)
    ctx.driver.get(f"{ctx.page_server}{UNREADABLE_PAGE_PATH}")
    ctx.wait.until(lambda d: deep_exists(d, UNREADABLE_SELECTOR))


def _setup_import(ctx: ShotContext) -> None:
    # The import works with exam mode off: the entry button shows on the Scan tab (sidepanel drawExamControls).
    _open_panel(ctx)
    _wait_present(ctx, IMPORT_OPEN_SELECTOR)
    ctx.driver.execute_script("document.querySelector(arguments[0]).click()", IMPORT_OPEN_SELECTOR)
    _wait_present(ctx, IMPORT_CHOOSE_SELECTOR)


def _assert_inside_width(driver: Any, selector: str) -> None:
    """Assert every element matching selector lies inside the window width (left and right edges).

    Checks every match and only the width: assert_selector_inside_window checks just the first match and
    also the height, so it is not used here. Also used for the empty proposal list (p.em-prop-empty).
    """
    edges = driver.execute_script(EDGES_SCRIPT, selector)
    assert edges, f"no element matches {selector}"
    inner_width = driver.execute_script("return window.innerWidth")
    for left, right in edges:
        assert left >= 0 and right <= inner_width, (
            f"{selector} runs past the window {inner_width}: left {left}, right {right}"
        )


def _assert_preview_inside_window(driver: Any) -> None:
    """The import section and every preview row keep inside the window width (vertical scroll is allowed)."""
    _assert_inside_width(driver, IMPORT_SECTION_SELECTOR)
    _assert_inside_width(driver, IMPORT_QUESTION_SELECTOR)


def _setup_import_preview(ctx: ShotContext) -> None:
    # Fresh panel load each time: the preview of an earlier width must not stay on screen.
    from selenium.webdriver.common.by import By

    _open_panel(ctx)
    _wait_present(ctx, IMPORT_OPEN_SELECTOR)
    ctx.driver.execute_script("document.querySelector(arguments[0]).click()", IMPORT_OPEN_SELECTOR)
    _wait_present(ctx, IMPORT_FILE_SELECTOR)
    exam_file = ctx.scratch_dir / "exam.txt"
    exam_file.write_text(IMPORT_PREVIEW_TEXT, encoding="utf-8")
    ctx.driver.find_element(By.CSS_SELECTOR, IMPORT_FILE_SELECTOR).send_keys(str(exam_file))
    _wait_present(ctx, IMPORT_QUESTION_SELECTOR)
    _assert_preview_inside_window(ctx.driver)


# One setup per exam screen id; each runs before every size of the shot plan.
SCREEN_SETUPS: dict[str, Callable[[ShotContext], None]] = {
    "em-switch": _setup_switch,
    "em-pin": _setup_pin,
    "em-result": _setup_result,
    "em-proposals": _setup_proposals,
    "em-proposals-empty": _setup_proposals_empty,
    "em-error": _setup_error,
    "em-unreadable": _setup_unreadable,
    "em-import": _setup_import,
    "em-import-preview": _setup_import_preview,
}
# The seven exam screen ids of the inventory and em-import-preview, the import screen with a parsed preview.
# A screen goes in UNREACHABLE only after its caller chain was traced.
GROUP_IDS = frozenset(
    {
        "em-switch",
        "em-result",
        "em-proposals",
        "em-proposals-empty",
        "em-error",
        "em-pin",
        "em-unreadable",
        "em-import",
        "em-import-preview",
    }
)
UNREACHABLE: dict[str, str] = {}


def test_group_ids_are_covered() -> None:
    assert_group_ids_covered(SCREEN_SETUPS, UNREACHABLE, GROUP_IDS)


@pytest.mark.parametrize("color_scheme", PLAN.schemes, indirect=True)
@pytest.mark.parametrize("screen", sorted(SCREEN_SETUPS))
def test_proto_exam_mode_shot(
    browser_name: str, color_scheme: str, screen: str, driver: Any, page_server: str, tmp_path: Path
) -> None:
    proposals = [] if screen in EMPTY_PROPOSALS_SCREENS else STUB_PROPOSALS
    with signed_in_panel(driver, browser_name, color_scheme, _stub_routes(proposals)) as (
        base_url,
        wait,
        received,
    ):
        ctx = ShotContext(
            driver,
            browser_name,
            wait,
            base_url,
            page_server,
            f"{page_server}{SAMPLE_PATH}",
            received,
            tmp_path,
        )

        prepared: list[str] = []

        def prepare() -> None:
            SCREEN_SETUPS[screen](ctx)
            prepared.append(screen)

        shoot_widths(driver, screen, color_scheme, browser_name, prepare)
        # One setup run per size of the shot plan: the screen was brought up at every width.
        assert prepared == [screen] * len(PLAN.sizes), f"{screen}: setup ran {len(prepared)} times"
