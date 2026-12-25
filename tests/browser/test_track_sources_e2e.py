"""End-to-end browser proof: one goals request serves the Tracks tab, and a pasted source reaches the stub core.

The panel is signed in against the stub core, the same way test_panel_screens_layout.py signs it in. Runs once per
browser (browser_name param, see conftest.py). Nothing here reaches beyond 127.0.0.1.
"""

from __future__ import annotations

import json
from typing import Any
from urllib.parse import parse_qs

from browser.panel_page import open_panel, panel_url, wait_for_signed_in_panel
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import source_read_routes, stub_core
from browser.waits import wait_until

WAIT_SECONDS = 10
TRACK_IDS = [1, 2, 3]
TRACK_ID = 1
GOAL_ID = 10
SOURCE_TEXT = "hello world"
TRACKS_PATH = "/v1/tracks"
BATCH_GOALS_PATH = "/v1/tracks/goals"
BATCH_GOALS_REQUEST = f"GET {BATCH_GOALS_PATH}"
SOURCES_PATH = f"/v1/tracks/{TRACK_ID}/goals/{GOAL_ID}/sources"
SOURCE_POST = f"POST {SOURCES_PATH}"
TAB_TRACKS = "nav.tabs wa-tab.tab-tracks"
TRACK_ROW = "section.tracks-tab button.open-track"
TRACK_DETAIL = "section.track-detail"
DETAIL_ADD_SOURCE = "section.track-detail button.add-source"
PASTE_TEXT_BUTTON = "section.source-add wa-button.paste-text"
PASTE_TEXT_BOX = "section.source-add textarea.paste-text-input"
ADD_SOURCE_BUTTON = "section.source-add wa-button.add-source"
CONFIRM_SCREEN = "section.source-confirm"
CONFIRM_ADD_TO_TRACK_BUTTON = "section.source-confirm wa-button.add-to-track"
TAB_BAR_SELECTOR = "nav.tabs"
TAB_BAR_READY_JS = "return !!document.querySelector(arguments[0]);"
STUB_TRACKS = {
    "items": [
        {
            "id": track_id,
            "name": f"Track {track_id}",
            "deadline": None,
            "priority": 0,
            "status": "active",
            "items": [],
            "created_at": "2026-01-01T00:00:00Z",
            "updated_at": "2026-01-01T00:00:00Z",
        }
        for track_id in TRACK_IDS
    ],
    "next_before_id": None,
}
# Only track 1 has a goal: the batch reply omits tracks 2 and 3.
STUB_GOAL = {
    "id": GOAL_ID,
    "track_id": TRACK_ID,
    "name": "Learn sums",
    "deadline": None,
    "created_at": "2026-01-01T00:00:00Z",
    "known": 2,
    "total": 5,
    "progress": 0.4,
    "velocity_per_day": 0.2,
    "pace": "slow",
    "projected_finish": None,
}
STUB_BATCH_GOALS = {"goals": {str(TRACK_ID): [STUB_GOAL]}}


def _open_signed_in(driver: Any, browser_name: str, base_url: str) -> None:
    """Sign the panel in against the stub core, then wait until its tab bar is drawn."""
    open_panel(driver, browser_name)
    seed_session(driver, base_url)
    grant_host_permission(driver, base_url)
    driver.get(panel_url(browser_name))
    wait_until(driver, WAIT_SECONDS, lambda d: d.execute_script(TAB_BAR_READY_JS, TAB_BAR_SELECTOR))


def _click(driver: Any, selector: str) -> None:
    driver.execute_script(f"document.querySelector('{selector}').click()")


def _count(driver: Any, selector: str) -> int:
    return int(driver.execute_script(f"return document.querySelectorAll('{selector}').length"))


def _present(driver: Any, selector: str) -> bool:
    return bool(driver.execute_script(f"return !!document.querySelector('{selector}')"))


def test_tracks_tab_loads_goals_in_one_request(browser_name: str, driver: Any) -> None:
    received: list[str] = []
    queries: list[str] = []
    routes: dict[str, Any] = {TRACKS_PATH: STUB_TRACKS, BATCH_GOALS_PATH: STUB_BATCH_GOALS}
    with stub_core(routes, received, queries=queries) as base_url:
        _open_signed_in(driver, browser_name, base_url)
        _click(driver, TAB_TRACKS)
        wait_until(driver, WAIT_SECONDS, lambda d: _count(d, TRACK_ROW) == len(TRACK_IDS))

    batch = [index for index, entry in enumerate(received) if entry == BATCH_GOALS_REQUEST]
    assert len(batch) == 1, received
    assert parse_qs(queries[batch[0]]).get("track_ids") == ["1,2,3"], queries[batch[0]]
    per_track = [f"GET {TRACKS_PATH}/{track_id}/goals" for track_id in TRACK_IDS]
    assert not any(entry in received for entry in per_track), received


def test_pasted_source_reaches_the_goal_route(browser_name: str, driver: Any) -> None:
    received: list[str] = []
    bodies: list[str] = []
    routes: dict[str, Any] = {
        TRACKS_PATH: STUB_TRACKS,
        BATCH_GOALS_PATH: STUB_BATCH_GOALS,
        SOURCES_PATH: [],
    }
    routes.update(source_read_routes(TRACK_ID, []))
    with stub_core(routes, received, bodies) as base_url:
        _open_signed_in(driver, browser_name, base_url)
        wait_for_signed_in_panel(driver, WAIT_SECONDS)
        _click(driver, TAB_TRACKS)
        wait_until(driver, WAIT_SECONDS, lambda d: _count(d, TRACK_ROW) == len(TRACK_IDS))
        _click(driver, TRACK_ROW)
        wait_until(driver, WAIT_SECONDS, lambda d: _present(d, TRACK_DETAIL))
        _click(driver, DETAIL_ADD_SOURCE)
        wait_until(driver, WAIT_SECONDS, lambda d: _present(d, PASTE_TEXT_BUTTON))
        _click(driver, PASTE_TEXT_BUTTON)
        wait_until(driver, WAIT_SECONDS, lambda d: _present(d, PASTE_TEXT_BOX))
        driver.find_element("css selector", PASTE_TEXT_BOX).send_keys(SOURCE_TEXT)
        _click(driver, ADD_SOURCE_BUTTON)
        wait_until(driver, WAIT_SECONDS, lambda d: _present(d, CONFIRM_SCREEN))
        _click(driver, CONFIRM_ADD_TO_TRACK_BUTTON)
        wait_until(driver, WAIT_SECONDS, lambda _: SOURCE_POST in received)

    assert received.count(SOURCE_POST) == 1, received
    body = json.loads(bodies[received.index(SOURCE_POST)])
    assert body["kind"] == "text", body
    assert body["body"] == SOURCE_TEXT, body
