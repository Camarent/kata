"""Screenshot helper for browser tests: one PNG per screen, written only when a directory is configured.

The directory comes from the environment variable named by SHOTS_DIR_ENV. When it is unset or empty,
shoot() writes nothing and returns None, so a normal browser run leaves no files behind.
"""

from __future__ import annotations

import json
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any

SHOTS_DIR_ENV = "KATA_BROWSER_SHOTS_DIR"
SHOT_PLAN_PATH = Path(__file__).resolve().parent / "shot_screens.json"
VIEWPORT_RESIZE_ROUNDS = 3


@dataclass(frozen=True, slots=True)
class ShotPlan:
    """The shot plan read from shot_screens.json: screen ids, browser names, (width, height) sizes, colour schemes,
    and the scan-quality states and surfaces named scan-quality-<state>-<browser>-<scheme>-<surface>.png."""

    screens: list[str]
    browsers: list[str]
    sizes: list[tuple[int, int]]
    schemes: list[str]
    scan_quality_states: list[str]
    scan_quality_surfaces: list[str]


def load_shot_plan() -> ShotPlan:
    """Read shot_screens.json beside this module. Raises KeyError or ValueError when a key or size is malformed."""
    data = json.loads(SHOT_PLAN_PATH.read_text(encoding="utf-8"))
    scan_quality = data["scan_quality"]
    return ShotPlan(
        screens=list(data["screens"]),
        browsers=list(data["browsers"]),
        sizes=[(int(width), int(height)) for width, height in data["sizes"]],
        schemes=list(data["schemes"]),
        scan_quality_states=list(scan_quality["states"]),
        scan_quality_surfaces=list(scan_quality["surfaces"]),
    )


def save_shot(driver: Any, name: str) -> Path | None:
    """Save the driver's current page as <name>.png in the shots directory and return its path.

    Returns None without touching the driver when SHOTS_DIR_ENV is unset or empty.
    """
    directory = os.environ.get(SHOTS_DIR_ENV)
    if not directory:
        return None
    path = Path(directory) / f"{name}.png"
    # The driver's save_screenshot returns False without raising when the directory is missing.
    path.parent.mkdir(parents=True, exist_ok=True)
    driver.save_screenshot(str(path))
    return path


def _inner_size(driver: Any) -> tuple[int, int]:
    width, height = driver.execute_script("return [window.innerWidth, window.innerHeight];")
    return int(width), int(height)


def set_viewport(driver: Any, width: int, height: int) -> None:
    """Make the page viewport (innerWidth x innerHeight) exactly width x height.

    set_window_size sets the outer window, and Firefox headless leaves the viewport at a different width,
    so the outer size is corrected by the difference until the viewport matches. Raises AssertionError
    naming both sizes when it still differs after VIEWPORT_RESIZE_ROUNDS corrections.
    """
    driver.set_window_size(width, height)
    for _ in range(VIEWPORT_RESIZE_ROUNDS):
        inner_width, inner_height = _inner_size(driver)
        if (inner_width, inner_height) == (width, height):
            return
        outer = driver.get_window_size()
        driver.set_window_size(
            outer["width"] + width - inner_width, outer["height"] + height - inner_height
        )
    inner_width, inner_height = _inner_size(driver)
    if (inner_width, inner_height) != (width, height):
        raise AssertionError(
            f"viewport is {inner_width}x{inner_height}, requested {width}x{height} "
            f"after {VIEWPORT_RESIZE_ROUNDS} resize rounds"
        )


def shoot(driver: Any, screen: str, browser_name: str, width: int) -> Path | None:
    """Save the driver's current page as <screen>-<browser>-<width>.png and return its path.

    Returns None without touching the driver when SHOTS_DIR_ENV is unset or empty.
    """
    return save_shot(driver, f"{screen}-{browser_name}-{width}")
