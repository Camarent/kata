"""Prototype shots of the floating card screens: focus-confirm, joke-cloud and failure-pending.

Each screen is driven through the real built extension on float.html against the stub core (no injected
DOM). The card opens from the mascot of the pin, and each screen is reached by its real control or by a
scan the stub answers. Every case is saved through proto_shots.shoot_widths as <screen>-<scheme>-<browser>-<width>.png,
so a screen name is its inventory id. Nothing here reaches beyond 127.0.0.1.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

import pytest

from browser.panel_page import deep_exists, deep_find, panel_url
from browser.signed_in import SEED_SCRIPT
from tests.browser.proto_seed import JOKES
from tests.browser.proto_shots import shoot_widths, signed_in_panel
from tests.browser.shots import load_shot_plan

PLAN = load_shot_plan()
FLOAT_PATH = "/float.html"
# Storage key of the last joke shown time (extension settingsStore, SETTINGS_KEYS.jokeShownAt).
JOKE_SHOWN_KEY = "kata.jokeShownAt"
PIN_EXPANDED_SELECTOR = ".kata-float[data-screen='pin']"
MASCOT_SELECTOR = ".kata-float .pinwrap .pinbtn"
CARD_SELECTOR = ".card-main"
SCAN_BUTTON_SELECTOR = ".card-main .scan"
FOCUS_BUTTON_SELECTOR = ".card-main .focus"
# Screen-only elements: the focus confirm card, the joke cloud, and the scan card's failed status.
FOCUS_CONFIRM_SELECTOR = ".focus-confirm"
JOKE_CLOUD_SELECTOR = ".joke-cloud"
FAILED_STATUS_SELECTOR = ".card-scan .status.error"
# The joke the stub core serves for the next joke request (proto_seed joke bank).
JOKE_ROUTE = "/jokes/next"
JOKE_REPLY: dict[str, str] = {
    "text": JOKES[0],
    "source_id": "proto-bank",
    "attribution": "Prototype joke bank",
    "licence_name": "CC0",
    "licence_url": "https://creativecommons.org/publicdomain/zero/1.0/",
}
RUNNING_ROUTES: dict[str, Any] = {"/jobs": {"id": 1}, "/jobs/1": {"status": "running"}}
FAILED_ROUTES: dict[str, Any] = {"/jobs": {"id": 1}, "/jobs/1": {"status": "failed"}}


@dataclass(frozen=True)
class ScreenSetup:
    """Stub routes one screen needs, and the steps (driver, page_server, wait) that bring the screen up."""

    routes: dict[str, Any]
    drive: Callable[[Any, str, str, Any], None]


def _click_when_present(driver: Any, selector: str) -> bool:
    """Click the deep-found element; False while it is not in the page yet."""
    element = deep_find(driver, selector)
    if element is None:
        return False
    element.click()
    return True


def _open_float(driver: Any, page_server: str, wait: Any) -> None:
    driver.get(f"{page_server}{FLOAT_PATH}")
    wait.until(lambda d: deep_exists(d, PIN_EXPANDED_SELECTOR))


def _open_card(driver: Any, wait: Any) -> None:
    # The card is closed at first: the mascot opens the main card.
    wait.until(lambda d: _click_when_present(d, MASCOT_SELECTOR))
    wait.until(lambda d: deep_exists(d, CARD_SELECTOR))


def _start_scan(driver: Any, wait: Any) -> None:
    _open_card(driver, wait)
    wait.until(lambda d: _click_when_present(d, SCAN_BUTTON_SELECTOR))


def _drive_focus_confirm(driver: Any, page_server: str, browser_name: str, wait: Any) -> None:
    _open_float(driver, page_server, wait)
    _open_card(driver, wait)
    wait.until(lambda d: _click_when_present(d, FOCUS_BUTTON_SELECTOR))
    wait.until(lambda d: deep_exists(d, FOCUS_CONFIRM_SELECTOR))


def _reset_joke_schedule(driver: Any, browser_name: str) -> None:
    # A joke is due once its interval has passed since the last shown one (settingsStore jokeShownAt).
    # Every width re-runs the screen, so the schedule is reset to epoch 0 from the panel page each time.
    driver.get(panel_url(browser_name))
    reply = driver.execute_async_script(SEED_SCRIPT, JOKE_SHOWN_KEY, 0)
    assert reply == {"ok": True}, reply


def _drive_joke_cloud(driver: Any, page_server: str, browser_name: str, wait: Any) -> None:
    _reset_joke_schedule(driver, browser_name)
    _open_float(driver, page_server, wait)
    _start_scan(driver, wait)
    # The joke cloud shows beside the running scan; its joke arrives from the stub core.
    wait.until(lambda d: deep_exists(d, JOKE_CLOUD_SELECTOR))


def _drive_failure_pending(driver: Any, page_server: str, browser_name: str, wait: Any) -> None:
    _open_float(driver, page_server, wait)
    _start_scan(driver, wait)
    # The failed scan shows its failure message on the scan card.
    wait.until(lambda d: deep_exists(d, FAILED_STATUS_SELECTOR))


SCREEN_SETUPS: dict[str, ScreenSetup] = {
    "focus-confirm": ScreenSetup(routes={}, drive=_drive_focus_confirm),
    "joke-cloud": ScreenSetup(
        routes={**RUNNING_ROUTES, JOKE_ROUTE: JOKE_REPLY}, drive=_drive_joke_cloud
    ),
    "failure-pending": ScreenSetup(routes=FAILED_ROUTES, drive=_drive_failure_pending),
}
# Screens with no reachable route: each reason names the missing route, handler or browser support.
UNREACHABLE: dict[str, str] = {}
GROUP_IDS = frozenset({"focus-confirm", "joke-cloud", "failure-pending"})


def test_group_ids_are_covered() -> None:
    covered = set(SCREEN_SETUPS)
    unreachable = set(UNREACHABLE)
    assert covered.isdisjoint(unreachable)
    assert covered | unreachable == GROUP_IDS


@pytest.mark.parametrize("color_scheme", PLAN.schemes, indirect=True)
@pytest.mark.parametrize("screen", sorted(SCREEN_SETUPS))
def test_proto_float_shot(
    driver: Any, page_server: str, browser_name: str, color_scheme: str, screen: str
) -> None:
    setup = SCREEN_SETUPS[screen]
    with signed_in_panel(driver, browser_name, color_scheme, setup.routes) as (
        _base_url,
        wait,
        _received,
    ):
        prepared: list[str] = []

        def prepare() -> None:
            setup.drive(driver, page_server, browser_name, wait)
            prepared.append(screen)

        shoot_widths(driver, screen, color_scheme, browser_name, prepare)
        # One prepare per shot size: every width brought the screen up and was shot.
        assert len(prepared) == len(load_shot_plan().sizes)
