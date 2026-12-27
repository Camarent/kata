"""Shared shot loop and signed-in panel setup for the prototype shot files (test_shots_panel_*.py).

shoot_widths runs one screen at every size of shot_screens.json; signed_in_panel opens the panel signed in
against the stub core. Both leave the shot naming to browser.shots.shoot.
"""

from __future__ import annotations

import os
from collections.abc import Callable, Generator, Iterable
from contextlib import contextmanager
from typing import Any

import pytest

from browser.panel_page import PANEL_WAIT_SECONDS, deep_find, force_scheme, open_panel
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import stub_core
from tests.browser.shots import SHOTS_DIR_ENV, load_shot_plan, set_viewport, shoot

# Prototype screen names that map to the shot-plan screen ids of shot_screens.json.
INVENTORY_ALIASES = {
    "courses-tab": "courses",
    "settings-home": "settings",
    "tracks-tab": "tracks",
    "exam-result": "exam",
    "scan-results": "results",
}


# The element's edges and the window's inner size, read in the page so scrollbars and zoom do not skew them.
RECT_IN_WINDOW_SCRIPT = (
    "const r = arguments[0].getBoundingClientRect();"
    " return [r.left, r.top, r.right, r.bottom, window.innerWidth, window.innerHeight];"
)


def assert_selector_inside_window(driver: Any, selector: str) -> None:
    """Assert the first element matching selector (light DOM or shadow root) lies inside the window."""
    element = deep_find(driver, selector)
    assert element is not None, f"no element matches {selector}"
    left, top, right, bottom, inner_width, inner_height = driver.execute_script(
        RECT_IN_WINDOW_SCRIPT, element
    )
    assert left >= 0 and top >= 0, f"{selector} starts outside the window: left {left}, top {top}"
    assert right <= inner_width and bottom <= inner_height, (
        f"{selector} ends past the window {inner_width}x{inner_height}: right {right}, bottom {bottom}"
    )


def assert_group_ids_covered(
    setups: Iterable[str], unreachable: Iterable[str], group_ids: frozenset[str]
) -> None:
    """Assert the reachable and unreachable screen ids are disjoint and together cover group_ids exactly.

    setups are the ids with a SCREEN_SETUPS entry, unreachable the ids with a reason in UNREACHABLE; a
    dict passed here contributes its keys.
    """
    setup_ids = set(setups)
    unreachable_ids = set(unreachable)
    assert setup_ids.isdisjoint(unreachable_ids)
    assert setup_ids | unreachable_ids == group_ids


def shoot_widths(
    driver: Any,
    screen: str,
    color_scheme: str,
    browser_name: str,
    prepare: Callable[[], None],
) -> list[bool]:
    """Shoot one screen at every size of the shot plan, as <screen>-<scheme>-<browser>-<width>.png.

    For each size: set the viewport, call prepare() to bring the screen up, then save it. The PNG must exist
    exactly when SHOTS_DIR_ENV is set; unset, shoot writes nothing. Returns, per size in plan order, whether
    the PNG exists.
    """
    found: list[bool] = []
    for width, height in load_shot_plan().sizes:
        set_viewport(driver, width, height)
        prepare()
        shot = shoot(driver, f"{screen}-{color_scheme}", browser_name, width)
        shots_expected = bool(os.environ.get(SHOTS_DIR_ENV))
        exists = shot is not None and shot.is_file()
        assert exists == shots_expected
        found.append(exists)
    return found


@contextmanager
def signed_in_panel(
    driver: Any,
    browser_name: str,
    color_scheme: str,
    routes: dict[str, Any],
    bodies: list[str] | None = None,
) -> Generator[tuple[str, Any, list[str]]]:
    """Open the panel in one colour scheme, signed in against the stub core started with routes.

    Yields (base_url, wait, received): the stub's base URL, a WebDriverWait on the panel, and the list of
    stub request paths. The routes dict is the one the stub serves, so a caller may add routes inside the block.
    When bodies is given, the stub appends each request body to it, in the order of received.
    """
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    force_scheme(driver, browser_name, color_scheme)
    open_panel(driver, browser_name)
    received: list[str] = []
    with stub_core(routes, received, bodies) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
        yield base_url, wait, received
