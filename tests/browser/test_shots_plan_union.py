"""Union check: every panel screen in shot_screens.json has a setup in the scan, scan-states or learn panel shot file.

A panel screen with no setup is shot nowhere and no other test fails for it. The float screens belong to
test_shots_float and the prototype screens to the test_shots_proto_* files; the rest must come from
test_shots_panel_scan (SCREEN_SETUPS) or test_shots_panel_learn (_NAVIGATE).
"""

from __future__ import annotations

from tests.browser import (
    test_shots_float,
    test_shots_panel_learn,
    test_shots_panel_scan,
    test_shots_proto_account,
    test_shots_proto_exam_mode,
    test_shots_proto_float,
    test_shots_proto_lists,
    test_shots_proto_overlay,
    test_shots_proto_scan,
    test_shots_proto_study,
    test_shots_proto_tracks,
    test_shots_states_scan,
)
from tests.browser.shots import load_shot_plan

PROTO_MODULES = (
    test_shots_proto_account,
    test_shots_proto_exam_mode,
    test_shots_proto_float,
    test_shots_proto_lists,
    test_shots_proto_overlay,
    test_shots_proto_scan,
    test_shots_proto_study,
    test_shots_proto_tracks,
)


def _panel_plan_screens() -> set[str]:
    proto_screens: set[str] = set()
    for module in PROTO_MODULES:
        proto_screens |= set(module.SCREEN_SETUPS)
    return {
        screen
        for screen in load_shot_plan().screens
        if screen not in test_shots_float.FLOAT_SCREENS and screen not in proto_screens
    }


def test_every_planned_panel_screen_has_a_setup() -> None:
    # The union is read at call time, so a setup removed from either module shows up here.
    planned = _panel_plan_screens()
    # SCAN_CASES also holds state pictures that the shot plan does not list, so only its planned ids count.
    setups = (
        set(test_shots_panel_scan.SCREEN_SETUPS)
        | set(test_shots_panel_learn._NAVIGATE)
        | (set(test_shots_states_scan.SCAN_CASES) & planned)
    )
    without_setup = sorted(planned - setups)
    not_planned = sorted(setups - planned)
    assert without_setup == [], f"planned panel screens with no setup: {', '.join(without_setup)}"
    assert not_planned == [], f"panel setups not in shot_screens.json: {', '.join(not_planned)}"
