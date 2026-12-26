"""Screenshots of the track screens of the side panel: track create, add source, source confirm, exam result entry.

Each setup drives the real built extension from the Tracks tab (no injected DOM) and waits for an element only
that screen has. Screen ids are the inventory ids of extension/tests/fixtures/screen-inventory.json. Ids with no
live route in the panel are listed in UNREACHABLE with the reason from the caller trace.
Set KATA_BROWSER_SHOTS_DIR to write the PNGs (see browser/shots.py); unset, the cases only drive the panel.
"""

from __future__ import annotations

import os
from collections.abc import Callable
from typing import Any

import pytest

from browser.panel_page import panel_url
from browser.stub_core import source_read_routes
from tests.browser.proto_seed import TRACK_DEADLINE, TRACK_NAME
from tests.browser.proto_shots import assert_group_ids_covered, shoot_widths, signed_in_panel
from tests.browser.shots import SHOTS_DIR_ENV, load_shot_plan

PLAN = load_shot_plan()

TRACK_ID = 1
STUB_TRACKS = {
    "items": [
        {
            "id": TRACK_ID,
            "name": TRACK_NAME,
            "deadline": TRACK_DEADLINE,
            "priority": 0,
            "status": "active",
            "items": [],
            "created_at": "2026-01-01T00:00:00Z",
            "updated_at": "2026-01-01T00:00:00Z",
        }
    ],
    "next_before_id": None,
}
HEALTH_PATH = "/v1/health/deep"
HEALTH_OK = {"status": "ok", "checks": {}}
BATCH_GOALS_PATH = "/v1/tracks/goals"
GOAL_ID = 10
STUB_BATCH_GOALS = {
    "goals": {
        str(TRACK_ID): [
            {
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
        ]
    }
}
# The source the add-source screen submits, and the rows the stub's source read answers with.
SOURCE_TEXT = "hello world"
FAKE_ROWS = [
    {"id": 5, "label": "Sum rule", "topic": "Calculus", "area": "Maths"},
    {"id": 6, "label": "Product rule", "topic": "Calculus", "area": "Maths"},
]
PASTE_TEXT_BUTTON = "section.source-add wa-button.paste-text"
PASTE_TEXT_BOX = "section.source-add textarea.paste-text-input"
ADD_SOURCE_BUTTON = "section.source-add wa-button.add-source"
TREE_LABEL = "section.source-confirm ul.tree span.label"
# Every track-screen inventory id: each is in SCREEN_SETUPS or UNREACHABLE, never both.
GROUP_IDS = frozenset(
    {
        "track-create",
        "source-add",
        "source-confirm-tree",
        "exam-result-entry",
        "exam-result-proposals",
    }
)


def _click(driver: Any, selector: str) -> None:
    driver.execute_script(f"document.querySelector('{selector}').click()")


def _wait_present(wait: Any, selector: str) -> None:
    wait.until(lambda d: d.execute_script(f"return !!document.querySelector('{selector}')"))


def _open_tracks(driver: Any, wait: Any) -> None:
    _click(driver, "nav.tabs wa-tab.tab-tracks")
    _wait_present(wait, "section.tracks-tab button.open-track")


def _open_track_detail(driver: Any, wait: Any) -> None:
    _open_tracks(driver, wait)
    _click(driver, "section.tracks-tab button.open-track")
    _wait_present(wait, "section.track-detail button.add-source")


def _open_track_create(driver: Any, wait: Any) -> None:
    _open_tracks(driver, wait)
    _click(driver, "section.tracks-tab button.new-track")
    _wait_present(wait, "form.track-create")


def _open_source_add(driver: Any, wait: Any) -> None:
    _open_track_detail(driver, wait)
    _click(driver, "section.track-detail button.add-source")
    _wait_present(wait, "section.source-add wa-button.add-source")


def _open_exam_entry(driver: Any, wait: Any) -> None:
    _open_track_detail(driver, wait)
    _click(driver, "section.track-detail button.open-exam-entry")
    _wait_present(wait, "section.exam-entry")


def _open_source_confirm(driver: Any, wait: Any) -> None:
    """Add-source screen, paste SOURCE_TEXT and submit: the confirm screen draws the tree of the stub's source read."""
    _open_source_add(driver, wait)
    _click(driver, PASTE_TEXT_BUTTON)
    _wait_present(wait, PASTE_TEXT_BOX)
    driver.find_element("css selector", PASTE_TEXT_BOX).send_keys(SOURCE_TEXT)
    _click(driver, ADD_SOURCE_BUTTON)
    _wait_present(wait, TREE_LABEL)


def _source_confirm_routes() -> dict[str, Any]:
    """Health, the goals that let the submit read the source, and the stub's source read (job 1 with FAKE_ROWS)."""
    return {
        HEALTH_PATH: HEALTH_OK,
        BATCH_GOALS_PATH: STUB_BATCH_GOALS,
        **source_read_routes(TRACK_ID, FAKE_ROWS),
    }


SCREEN_SETUPS: dict[str, Callable[[Any, Any], None]] = {
    "track-create": _open_track_create,
    "source-add": _open_source_add,
    "source-confirm-tree": _open_source_confirm,
    "exam-result-entry": _open_exam_entry,
}
# Caller trace: exam-result-proposals is registered in screens.ts only; the exam-mode proposals screen draws em-proposals instead.
UNREACHABLE: dict[str, str] = {
    "exam-result-proposals": "no route: renderExamProposals has no caller, so the panel never mounts exam-result-proposals",
}


def test_group_ids_are_covered() -> None:
    assert_group_ids_covered(SCREEN_SETUPS, UNREACHABLE, GROUP_IDS)


@pytest.mark.parametrize("color_scheme", PLAN.schemes, indirect=True)
@pytest.mark.parametrize("screen", sorted(SCREEN_SETUPS))
def test_proto_tracks_shot(browser_name: str, color_scheme: str, screen: str, driver: Any) -> None:
    routes: dict[str, Any] = {"/v1/tracks": STUB_TRACKS}
    if screen == "source-confirm-tree":
        routes.update(_source_confirm_routes())
    with signed_in_panel(driver, browser_name, color_scheme, routes) as (
        _base_url,
        wait,
        _received,
    ):

        def prepare() -> None:
            driver.get(panel_url(browser_name))
            _wait_present(wait, "nav.tabs")
            SCREEN_SETUPS[screen](driver, wait)

        found = shoot_widths(driver, screen, color_scheme, browser_name, prepare)
        # One result per size; a PNG exists for each size exactly when KATA_BROWSER_SHOTS_DIR is set.
        expected = bool(os.environ.get(SHOTS_DIR_ENV))
        assert found == [expected] * len(PLAN.sizes)
