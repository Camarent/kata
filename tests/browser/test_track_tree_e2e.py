"""End-to-end browser proof against the built panel: a list shows its items, and a pasted source opens the empty tree.

The list part opens a named list from the Courses tab and reads its concepts through the list items route
(GET /v1/lists/{id}/items). The track part pastes a source into a track with a goal and reaches the confirm
screen. No core route reads a source yet, so its tree is empty; Add to track stays enabled and sends the pasted
text. Each case
runs in the colour schemes of the shot plan, against the stub core. Nothing here reaches beyond 127.0.0.1.
"""

from __future__ import annotations

import json
from typing import Any

import pytest

from browser.panel_page import panel_url
from browser.stub_core import source_read_routes
from tests.browser.proto_shots import signed_in_panel
from tests.browser.shots import load_shot_plan

PLAN = load_shot_plan()

LIST_ID = 7
LIST_NAME = "Reading"
LIST_CONCEPT_LABEL = "Gradient"
LISTS_PATH = "/v1/lists"
LIST_ITEMS_PATH = f"/v1/lists/{LIST_ID}/items"
LIST_ITEMS_REQUEST = f"GET {LIST_ITEMS_PATH}"

TRACKS_PATH = "/v1/tracks"
BATCH_GOALS_PATH = "/v1/tracks/goals"
TRACK_ID = 1
GOAL_ID = 10
SOURCES_PATH = f"/v1/tracks/{TRACK_ID}/goals/{GOAL_ID}/sources"
SOURCE_POST = f"POST {SOURCES_PATH}"
SOURCE_TEXT = "hello world"

TAB_COURSES = "nav.tabs wa-tab.tab-courses"
COURSES_SECTION = "section.courses-tab"
LIST_OPEN_BUTTON = "section.lists-section ul.lists-list button.btn"
LIST_DETAIL = "section.list-detail"
LIST_CONCEPT = "section.list-detail ul.concepts li.concept span.label"
TAB_TRACKS = "nav.tabs wa-tab.tab-tracks"
TRACK_ROW = "section.tracks-tab button.open-track"
TRACK_DETAIL = "section.track-detail"
DETAIL_ADD_SOURCE = "section.track-detail button.add-source"
PASTE_TEXT_BUTTON = "section.source-add wa-button.paste-text"
PASTE_TEXT_BOX = "section.source-add textarea.paste-text-input"
ADD_SOURCE_BUTTON = "section.source-add wa-button.add-source"
CONFIRM_SCREEN = "section.source-confirm"
CONFIRM_TREE = "section.source-confirm ul.tree"
CONFIRM_TREE_ROWS = "section.source-confirm ul.tree li"
CONFIRM_ERROR = "section.source-confirm p.status.error"
ADD_TO_TRACK_BUTTON = "section.source-confirm wa-button.add-to-track"

STUB_LISTS = [{"id": LIST_ID, "name": LIST_NAME, "item_count": 1}]
STUB_LIST_ITEMS = {
    "items": [{"concept_id": 3, "label": LIST_CONCEPT_LABEL, "topic_label": "Calculus"}]
}
STAMP = "2026-01-01T00:00:00Z"
STUB_TRACKS = {
    "items": [
        {
            "id": TRACK_ID,
            "name": "Track 1",
            "deadline": None,
            "priority": 0,
            "status": "active",
            "items": [],
            "created_at": STAMP,
            "updated_at": STAMP,
        }
    ],
    "next_before_id": None,
}
# Track 1 has a goal, so the add-source submit opens the confirm screen instead of the no-goal failure.
STUB_BATCH_GOALS = {
    "goals": {
        str(TRACK_ID): [
            {
                "id": GOAL_ID,
                "track_id": TRACK_ID,
                "name": "Learn sums",
                "deadline": None,
                "created_at": STAMP,
                "known": 2,
                "total": 5,
                "progress": 0.4,
                "velocity_per_day": 0.2,
                "pace": "slow",
                "projected_finish": None,
            }
        ]
    }
}


def _present(selector: str) -> str:
    return f"return !!document.querySelector('{selector}')"


def _count(selector: str) -> str:
    return f"return document.querySelectorAll('{selector}').length"


def _click(driver: Any, selector: str) -> None:
    driver.execute_script(f"document.querySelector('{selector}').click()")


def _text(driver: Any, selector: str) -> str:
    return str(
        driver.execute_script(f"return document.querySelector('{selector}').textContent.trim()")
    )


def _disabled(driver: Any, selector: str) -> bool:
    return bool(
        driver.execute_script(
            "const el = document.querySelector(arguments[0]);"
            "return !!(el && (el.disabled || el.hasAttribute('disabled')));",
            selector,
        )
    )


@pytest.mark.parametrize("color_scheme", PLAN.schemes, indirect=True)
def test_list_shows_its_items(browser_name: str, color_scheme: str, driver: Any) -> None:
    routes: dict[str, Any] = {
        # The panel probes the server on open; an unanswered probe disables the server actions.
        "/v1/health/deep": {"status": "ok", "checks": {}},
        LISTS_PATH: STUB_LISTS,
        LIST_ITEMS_PATH: STUB_LIST_ITEMS,
    }
    with signed_in_panel(driver, browser_name, color_scheme, routes) as (_, wait, received):
        driver.get(panel_url(browser_name))
        wait.until(lambda d: d.execute_script(_present("nav.tabs")))
        _click(driver, TAB_COURSES)
        wait.until(lambda d: d.execute_script(_present(COURSES_SECTION)))
        _click(driver, LIST_OPEN_BUTTON)
        wait.until(lambda d: d.execute_script(_present(LIST_DETAIL)))
        wait.until(
            lambda d: d.execute_script(_count(LIST_CONCEPT)) == len(STUB_LIST_ITEMS["items"])
        )
        assert _text(driver, LIST_CONCEPT) == LIST_CONCEPT_LABEL
        assert _text(driver, f"{LIST_DETAIL} h3.list-name") == LIST_NAME
    assert LIST_ITEMS_REQUEST in received


@pytest.mark.parametrize("color_scheme", PLAN.schemes, indirect=True)
def test_pasted_source_empty_tree_adds_on_click(
    browser_name: str, color_scheme: str, driver: Any
) -> None:
    routes: dict[str, Any] = {
        "/v1/health/deep": {"status": "ok", "checks": {}},
        TRACKS_PATH: STUB_TRACKS,
        BATCH_GOALS_PATH: STUB_BATCH_GOALS,
        SOURCES_PATH: [],
    }
    routes.update(source_read_routes(TRACK_ID, []))
    bodies: list[str] = []
    with signed_in_panel(driver, browser_name, color_scheme, routes, bodies) as (_, wait, received):
        driver.get(panel_url(browser_name))
        wait.until(lambda d: d.execute_script(_present("nav.tabs")))
        _click(driver, TAB_TRACKS)
        wait.until(lambda d: d.execute_script(_present(TRACK_ROW)))
        _click(driver, TRACK_ROW)
        wait.until(lambda d: d.execute_script(_present(TRACK_DETAIL)))
        _click(driver, DETAIL_ADD_SOURCE)
        wait.until(lambda d: d.execute_script(_present(PASTE_TEXT_BUTTON)))
        _click(driver, PASTE_TEXT_BUTTON)
        wait.until(lambda d: d.execute_script(_present(PASTE_TEXT_BOX)))
        driver.find_element("css selector", PASTE_TEXT_BOX).send_keys(SOURCE_TEXT)
        _click(driver, ADD_SOURCE_BUTTON)
        wait.until(lambda d: d.execute_script(_present(CONFIRM_SCREEN)))
        # A failed read also shows the confirm screen, without the tree: pin the tree itself.
        assert driver.execute_script(_present(CONFIRM_TREE))
        assert not driver.execute_script(_present(CONFIRM_ERROR))
        assert driver.execute_script(_count(CONFIRM_TREE_ROWS)) == 0
        assert not _disabled(driver, ADD_TO_TRACK_BUTTON)
        # The confirm screen sends nothing: the source reaches the track only on Add to track.
        assert SOURCE_POST not in received
        _click(driver, ADD_TO_TRACK_BUTTON)
        wait.until(lambda _: SOURCE_POST in received)
    assert received.count(SOURCE_POST) == 1, received
    body = json.loads(bodies[received.index(SOURCE_POST)])
    assert body["kind"] == "text", body
    assert body["body"] == SOURCE_TEXT, body
