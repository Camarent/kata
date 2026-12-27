"""Checks for the screenshot helper: file name, opt-out when unset, no stray files, and in a real browser
that set_viewport makes the viewport and the saved PNG match the width in the shot name."""

from __future__ import annotations

import json
import struct
import tempfile
from pathlib import Path
from typing import Any

import pytest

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
from tests.browser.proto_shots import INVENTORY_ALIASES
from tests.browser.shots import SHOT_PLAN_PATH, SHOTS_DIR_ENV, load_shot_plan, set_viewport, shoot

PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
# IHDR follows the 8-byte signature and the 8-byte chunk length and type; width is its first 4 bytes.
PNG_WIDTH_OFFSET = 16
VIEWPORT_CASES = ((390, 844), (1280, 800))
# The eight prototype shot files, each with SCREEN_SETUPS and UNREACHABLE.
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
INVENTORY_PATH = (
    Path(__file__).resolve().parents[2]
    / "extension"
    / "tests"
    / "fixtures"
    / "screen-inventory.json"
)


class FakeDriver:
    """Records each save and writes a placeholder file at the path it was given."""

    def __init__(self) -> None:
        self.saved: list[str] = []

    def save_screenshot(self, filename: str) -> bool:
        self.saved.append(filename)
        Path(filename).write_bytes(b"png")
        return True


def test_shoot_writes_nothing_when_env_unset(monkeypatch: pytest.MonkeyPatch) -> None:
    driver: Any = FakeDriver()
    monkeypatch.delenv(SHOTS_DIR_ENV, raising=False)
    result = shoot(driver, "panel", "firefox", 1280)
    assert result is None
    assert driver.saved == []


def test_shoot_writes_nothing_when_env_empty(monkeypatch: pytest.MonkeyPatch) -> None:
    driver = FakeDriver()
    monkeypatch.setenv(SHOTS_DIR_ENV, "")
    result = shoot(driver, "panel", "firefox", 1280)
    assert result is None
    assert driver.saved == []


def _png_width(path: Path) -> int:
    header = path.read_bytes()[: PNG_WIDTH_OFFSET + 4]
    if header[:8] != PNG_SIGNATURE:
        raise AssertionError(f"not a PNG file: {path}")
    (width,) = struct.unpack(">I", header[PNG_WIDTH_OFFSET:])
    return width


@pytest.mark.parametrize("width,height", VIEWPORT_CASES)
def test_set_viewport_sets_inner_width_and_shot_png_width(
    driver: Any, browser_name: str, monkeypatch: pytest.MonkeyPatch, width: int, height: int
) -> None:
    # Public behaviour: shoot names the PNG after the browser and width, and the PNG is that wide.
    with tempfile.TemporaryDirectory() as shots_dir:
        monkeypatch.setenv(SHOTS_DIR_ENV, shots_dir)
        set_viewport(driver, width, height)
        inner_width = driver.execute_script("return window.innerWidth;")
        path = shoot(driver, "viewport", browser_name, width)
        assert path is not None
        png_width = _png_width(path)
        names = sorted(p.name for p in Path(shots_dir).iterdir())
    assert path.name == f"viewport-{browser_name}-{width}.png"
    assert names == [path.name]
    assert inner_width == width
    assert png_width == width


def test_every_panel_screen_in_plan_has_a_shot_setup() -> None:
    # A panel screen listed in shot_screens.json but set up in neither panel shot file is shot nowhere,
    # and no test would fail for it. The float screens have their setups in test_shots_float.
    panel_screens = [
        screen
        for screen in load_shot_plan().screens
        if screen not in test_shots_float.FLOAT_SCREENS
    ]
    covered = (
        set(test_shots_panel_scan.SCREEN_SETUPS)
        | set(test_shots_panel_learn._NAVIGATE)
        | set(test_shots_states_scan.SCAN_CASES)
    )
    for module in PROTO_MODULES:
        covered |= set(module.SCREEN_SETUPS)
    without_setup = [screen for screen in panel_screens if screen not in covered]
    assert without_setup == [], f"panel screens with no shot setup: {', '.join(without_setup)}"


def test_shot_plan_screen_names_are_unique() -> None:
    screens = load_shot_plan().screens
    duplicates = sorted({screen for screen in screens if screens.count(screen) > 1})
    assert duplicates == [], f"screens listed twice in shot_screens.json: {', '.join(duplicates)}"


def test_every_proto_setup_id_is_in_shot_plan() -> None:
    plan = set(load_shot_plan().screens)
    missing = sorted(
        screen for module in PROTO_MODULES for screen in module.SCREEN_SETUPS if screen not in plan
    )
    assert missing == [], f"proto setups missing from shot_screens.json: {', '.join(missing)}"


def test_every_inventory_id_is_in_plan_or_unreachable_exactly_once() -> None:
    # Each prototype screen id (after INVENTORY_ALIASES) is shot, or named unreachable with a reason, not both.
    plan = set(load_shot_plan().screens)
    unreachable: set[str] = set()
    for module in PROTO_MODULES:
        unreachable |= set(module.UNREACHABLE)
    inventory = json.loads(INVENTORY_PATH.read_text(encoding="utf-8"))
    uncovered: list[str] = []
    for entry in inventory:
        screen = INVENTORY_ALIASES.get(entry["id"], entry["id"])
        if (screen in plan) == (screen in unreachable):
            uncovered.append(screen)
    assert uncovered == [], (
        f"inventory ids neither shot nor unreachable (or both): {', '.join(uncovered)}"
    )


def test_load_shot_plan_sizes_are_int_tuples_matching_json() -> None:
    raw = json.loads(SHOT_PLAN_PATH.read_text(encoding="utf-8"))
    plan = load_shot_plan()
    assert all(
        isinstance(size, tuple) and all(isinstance(v, int) for v in size) for size in plan.sizes
    )
    assert plan.sizes == [(width, height) for width, height in raw["sizes"]]
    assert plan.schemes == raw["schemes"]
    assert plan.schemes
    assert plan.screens == raw["screens"]
    assert plan.browsers == ["firefox", "chrome"]
