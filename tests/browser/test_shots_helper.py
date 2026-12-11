"""Checks for the screenshot helper: file name, opt-out when unset, no stray files, and in a real browser
that set_viewport makes the viewport and the saved PNG match the width in the shot name."""

from __future__ import annotations

import json
import struct
import tempfile
from pathlib import Path
from typing import Any

import pytest

from tests.browser import test_shots_float, test_shots_panel_learn, test_shots_panel_scan
from tests.browser.shots import SHOT_PLAN_PATH, SHOTS_DIR_ENV, load_shot_plan, set_viewport, shoot

PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
# IHDR follows the 8-byte signature and the 8-byte chunk length and type; width is its first 4 bytes.
PNG_WIDTH_OFFSET = 16
VIEWPORT_CASES = ((390, 844), (1280, 800))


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
    covered = set(test_shots_panel_scan.SCREEN_SETUPS) | set(test_shots_panel_learn._NAVIGATE)
    without_setup = [screen for screen in panel_screens if screen not in covered]
    assert without_setup == [], f"panel screens with no shot setup: {', '.join(without_setup)}"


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
