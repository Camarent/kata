"""Screenshots of the track screens of the side panel: track create, add source, exam result entry.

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
from tests.browser.proto_seed import TRACK_DEADLINE, TRACK_NAME
from tests.browser.proto_shots import shoot_widths, signed_in_panel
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


SCREEN_SETUPS: dict[str, Callable[[Any, Any], None]] = {
    "track-create": _open_track_create,
    "source-add": _open_source_add,
    "exam-result-entry": _open_exam_entry,
}
# Caller trace: source-confirm-tree is registered in ui/panel/screens.ts only; no panel route or handler draws it.
# exam-result-proposals is registered in screens.ts only; the exam-mode proposals screen draws em-proposals instead.
UNREACHABLE: dict[str, str] = {
    "source-confirm-tree": "no route: renderSourceConfirm has no caller, so the panel never mounts source-confirm-tree",
    "exam-result-proposals": "no route: renderExamProposals has no caller, so the panel never mounts exam-result-proposals",
}


def test_group_ids_are_covered() -> None:
    assert set(SCREEN_SETUPS).isdisjoint(UNREACHABLE)
    assert set(SCREEN_SETUPS) | set(UNREACHABLE) == GROUP_IDS


@pytest.mark.parametrize("color_scheme", PLAN.schemes, indirect=True)
@pytest.mark.parametrize("screen", sorted(SCREEN_SETUPS))
def test_proto_tracks_shot(browser_name: str, color_scheme: str, screen: str, driver: Any) -> None:
    routes: dict[str, Any] = {"/v1/tracks": STUB_TRACKS}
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
