"""Screenshot helper for browser tests: one PNG per screen, written only when a directory is configured.

The directory comes from the environment variable named by SHOTS_DIR_ENV. When it is unset or empty,
shoot() writes nothing and returns None, so a normal browser run leaves no files behind.
"""

from __future__ import annotations

import json
import os
from contextlib import suppress
from dataclasses import dataclass
from pathlib import Path
from typing import Any

SHOTS_DIR_ENV = "KATA_BROWSER_SHOTS_DIR"
SHOT_PLAN_PATH = Path(__file__).resolve().parent / "shot_screens.json"
VIEWPORT_RESIZE_ROUNDS = 3
# Upper bound for a set_window_size to take effect on the page viewport, and how often it is read.
VIEWPORT_WAIT_SECONDS = 5.0
VIEWPORT_POLL_SECONDS = 0.05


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


def _resize_window(driver: Any, outer: tuple[int, int], target: tuple[int, int]) -> tuple[int, int]:
    """Set the outer window size and return the viewport size once the resize has taken effect.

    It has taken effect when the viewport reaches target or differs from its size before the call. The wait
    is bounded by VIEWPORT_WAIT_SECONDS; a window that already has the outer size is not waited for.
    """
    # Imported here: scripts/dev/shots-report.py imports this module for the shot plan, with only the
    # repo root on sys.path (no `browser` package) and no need for selenium.
    from selenium.common.exceptions import TimeoutException
    from selenium.webdriver.support.ui import WebDriverWait

    window = driver.get_window_size()
    before = _inner_size(driver)
    driver.set_window_size(*outer)
    if outer != (window["width"], window["height"]):
        with suppress(TimeoutException):
            WebDriverWait(
                driver, VIEWPORT_WAIT_SECONDS, poll_frequency=VIEWPORT_POLL_SECONDS
            ).until(lambda d: _inner_size(d) == target or _inner_size(d) != before)
    return _inner_size(driver)


def set_viewport(driver: Any, width: int, height: int) -> None:
    """Make the page viewport (innerWidth x innerHeight) exactly width x height.

    set_window_size sets the outer window, and the viewport is smaller or a different width than that,
    so the outer size is corrected by the difference until the viewport matches. Each resize is followed by
    a bounded wait for it to take effect before the next correction. Raises AssertionError naming both
    sizes when it still differs after VIEWPORT_RESIZE_ROUNDS corrections.
    """
    target = (width, height)
    if _inner_size(driver) == target:
        return
    inner_width, inner_height = _resize_window(driver, target, target)
    for _ in range(VIEWPORT_RESIZE_ROUNDS):
        if (inner_width, inner_height) == target:
            return
        outer = driver.get_window_size()
        corrected = (
            outer["width"] + width - inner_width,
            outer["height"] + height - inner_height,
        )
        inner_width, inner_height = _resize_window(driver, corrected, target)
    if (inner_width, inner_height) != target:
        raise AssertionError(
            f"viewport is {inner_width}x{inner_height}, requested {width}x{height} "
            f"after {VIEWPORT_RESIZE_ROUNDS} resize rounds"
        )


def shoot(driver: Any, screen: str, browser_name: str, width: int) -> Path | None:
    """Save the driver's current page as <screen>-<browser>-<width>.png and return its path.

    Returns None without touching the driver when SHOTS_DIR_ENV is unset or empty.
    """
    return save_shot(driver, f"{screen}-{browser_name}-{width}")
