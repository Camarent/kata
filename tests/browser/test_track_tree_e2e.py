"""End-to-end browser proof against the built panel: a list shows its items, and a pasted source shows its tree.

The list part opens a named list from the Library tab and reads its concepts through the list items route
(GET /v1/lists/{id}/items). The track part pastes a source into a track with a goal: the stub core queues the
source read and answers its job from a fake model reply, so the confirm screen shows the area, topic and concept
tree. Add to track sends the pasted text with the concept ids; a failed read shows its reason and blocks Add to
track. Each case runs in the colour schemes of the shot plan, against the stub core. Nothing here reaches beyond
127.0.0.1.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

import pytest

from browser.panel_page import panel_url, wait_for_signed_in_panel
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

TAB_LIBRARY = "nav.tabs wa-tab.tab-review"
LIBRARY_SECTION = "section.lists-tab"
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
CONFIRM_ERROR = "section.source-confirm p.status.error"
ADD_TO_TRACK_BUTTON = "section.source-confirm wa-button.add-to-track"
TREE_LABELS = "section.source-confirm ul.tree span.label"
CONFIRM_REASON = "section.source-confirm p.status.reason"
SOURCE_JOB_PATH = "/jobs/1"
# The fake model reply: one area, one topic and two concepts, with the ids the confirm screen sends back.
FAKE_AREA = "Maths"
FAKE_TOPIC = "Calculus"
FAKE_ROWS = [
    {"id": 5, "label": "Sum rule", "topic": FAKE_TOPIC, "area": FAKE_AREA},
    {"id": 6, "label": "Product rule", "topic": FAKE_TOPIC, "area": FAKE_AREA},
]
TREE_LABEL_TEXTS = [FAKE_AREA, FAKE_TOPIC, "Sum rule", "Product rule"]
CONCEPT_IDS = [5, 6]
PARSE_ERROR = "parse_error"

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
        # The Library tab's load starts with GET /concepts/marks; a 404 there fails the whole review load and the tab never switches.
        "/concepts/marks": [],
        "/v1/review/concepts": [],
    }
    with signed_in_panel(driver, browser_name, color_scheme, routes) as (_, wait, received):
        driver.get(panel_url(browser_name))
        wait.until(lambda d: d.execute_script(_present("nav.tabs")))
        _click(driver, TAB_LIBRARY)
        wait.until(lambda d: d.execute_script(_present(LIBRARY_SECTION)))
        _click(driver, LIST_OPEN_BUTTON)
        wait.until(lambda d: d.execute_script(_present(LIST_DETAIL)))
        wait.until(
            lambda d: d.execute_script(_count(LIST_CONCEPT)) == len(STUB_LIST_ITEMS["items"])
        )
        assert _text(driver, LIST_CONCEPT) == LIST_CONCEPT_LABEL
        assert _text(driver, f"{LIST_DETAIL} h3.list-name") == LIST_NAME
    assert LIST_ITEMS_REQUEST in received


def _labels(driver: Any, selector: str) -> list[str]:
    return [
        str(text)
        for text in driver.execute_script(
            "return Array.from(document.querySelectorAll(arguments[0])).map((el) => el.textContent.trim());",
            selector,
        )
    ]


def _paste_source_to_confirm(driver: Any, wait: Any) -> None:
    """Open the track's add-source screen, paste SOURCE_TEXT and submit it: the confirm screen opens."""
    wait_for_signed_in_panel(driver)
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


def _track_routes() -> dict[str, Any]:
    return {
        "/v1/health/deep": {"status": "ok", "checks": {}},
        TRACKS_PATH: STUB_TRACKS,
        BATCH_GOALS_PATH: STUB_BATCH_GOALS,
        SOURCES_PATH: [],
    }


@pytest.mark.parametrize("color_scheme", PLAN.schemes, indirect=True)
def test_pasted_source_tree_shows_rows_and_adds_concepts(
    browser_name: str, color_scheme: str, driver: Any
) -> None:
    routes = _track_routes()
    routes.update(source_read_routes(TRACK_ID, FAKE_ROWS))
    bodies: list[str] = []
    with signed_in_panel(driver, browser_name, color_scheme, routes, bodies) as (_, wait, received):
        driver.get(panel_url(browser_name))
        wait.until(lambda d: d.execute_script(_present("nav.tabs")))
        _paste_source_to_confirm(driver, wait)
        wait.until(lambda d: len(_labels(d, TREE_LABELS)) == len(TREE_LABEL_TEXTS))
        assert _labels(driver, TREE_LABELS) == TREE_LABEL_TEXTS
        # The labels land before the confirm state settles: wait for Add to track to enable, then read the error strip.
        wait.until(lambda d: not _disabled(d, ADD_TO_TRACK_BUTTON))
        assert not driver.execute_script(_present(CONFIRM_ERROR))
        # The confirm screen sends nothing: the source reaches the track only on Add to track.
        assert SOURCE_POST not in received
        _click(driver, ADD_TO_TRACK_BUTTON)
        wait.until(lambda _: SOURCE_POST in received)
    assert received.count(SOURCE_POST) == 1, received
    body = json.loads(bodies[received.index(SOURCE_POST)])
    assert body["kind"] == "text", body
    assert body["body"] == SOURCE_TEXT, body
    assert body["concept_ids"] == CONCEPT_IDS, body


def test_file_waits_on_events_not_fixed_sleep() -> None:
    source = Path(__file__).read_text(encoding="utf-8")
    assert re.search(r"\bsleep\s*\(", source) is None


@pytest.mark.parametrize("color_scheme", PLAN.schemes, indirect=True)
def test_pasted_source_failed_read_shows_reason_and_blocks_add(
    browser_name: str, color_scheme: str, driver: Any
) -> None:
    routes = _track_routes()
    routes.update(source_read_routes(TRACK_ID, []))
    routes[SOURCE_JOB_PATH] = {"status": "failed", "output": {"error": PARSE_ERROR}}
    bodies: list[str] = []
    with signed_in_panel(driver, browser_name, color_scheme, routes, bodies) as (_, wait, received):
        driver.get(panel_url(browser_name))
        wait.until(lambda d: d.execute_script(_present("nav.tabs")))
        _paste_source_to_confirm(driver, wait)
        wait.until(lambda d: d.execute_script(_present(CONFIRM_ERROR)))
        wait.until(lambda d: d.execute_script(_present(CONFIRM_REASON)))
        wait.until(lambda d: _disabled(d, ADD_TO_TRACK_BUTTON))
        assert _text(driver, CONFIRM_REASON) != ""
        assert SOURCE_POST not in received
    assert SOURCE_POST not in received, received
