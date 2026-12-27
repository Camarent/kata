"""Screenshots of the account screens of the side panel, in the prototype's inventory ids.

Five ids: signed-out, conn-detail, offline-queue, settings-connection, settings-allowlist. Each id is either
in SCREEN_SETUPS (a setup drives the real built extension to the screen) or in UNREACHABLE (with the reason
its caller chain ends). Set KATA_BROWSER_SHOTS_DIR to write the PNGs (see browser/shots.py); unset, the cases
only drive the panel.
"""

from __future__ import annotations

import threading
from collections.abc import Callable
from typing import Any

import pytest

from browser.panel_page import panel_url
from browser.signed_in import OIDC_KEY, seed_session
from browser.stub_core import NO_CONTENT, HeldReply
from tests.browser.proto_shots import assert_group_ids_covered, shoot_widths, signed_in_panel
from tests.browser.shots import load_shot_plan

PLAN = load_shot_plan()

HEALTH_PATH = "/v1/health/deep"
HEALTH_OK = {"status": "ok", "checks": {}}
# A deep health that is not "ok": the link probe marks the server down, so the conn-detail block shows its
# own children (the off-note and Retry now) that no other view renders.
HEALTH_DOWN = {"status": "down", "checks": {}}
SETTINGS_BUTTON_SELECTOR = ".panel-head wa-button.open-settings"
# The Review tab's load starts with GET /concepts/marks (backend.review in backgroundBackend.ts). The stub's
# answer for it waits on MARKS_GATE, so the signed-out setup can drop the session tokens first: the failed
# review reply then lands on a cleared panel and sets the error status the signed-out screen needs.
# clearPanelSession resets status to idle, so an error set before the tokens go is wiped and shows the plain
# sign-in form instead. /v1/review/concepts is never reached: the chain stops at the first failed call.
MARKS_PATH = "/concepts/marks"
MARKS_GATE = threading.Event()
MARKS_GATE_TIMEOUT_SECONDS = 30
REVIEW_TAB_SELECTOR = "nav.tabs wa-tab.tab-review"
SIGNIN_FORM_SELECTOR = "form.signin"
REMOVE_STORAGE_SCRIPT = """
const done = arguments[arguments.length - 1];
chrome.storage.local.remove(arguments[0])
  .then(() => done({ ok: true }), (err) => done({ error: String(err) }));
"""
SET_STORAGE_SCRIPT = """
const done = arguments[arguments.length - 1];
chrome.storage.local.set({ [arguments[0]]: arguments[1] })
  .then(() => done({ ok: true }), (err) => done({ error: String(err) }));
"""
# The offline queue's storage key (extension/src/offlineQueue.ts QUEUE_KEY) and one queued topic mark.
QUEUE_KEY = "kata.markQueue"
QUEUED_MARK = {"kind": "topic", "id": 1, "state": "known"}
# The panel sends queued marks once the server answers its probe, and drops one answered 404. The stub
# holds the send until the test ends, so the mark stays queued. The hold outlasts every size of a case.
MARK_SEND_PATH = f"/marks/{QUEUED_MARK['id']}"
MARK_HOLD_SECONDS = 120
CONN_SHOW_QUEUE_SELECTOR = ".conn-detail .show-queue"
# The allowlist page loads GET /quiz/sources (listAllowedSources): one trusted and one pending host.
ALLOWLIST_PATH = "/quiz/sources"
STUB_ALLOWLIST = [
    {"id": 1, "host": "docs.example.test", "tier": 1, "status": "trusted"},
    {"id": 2, "host": "wiki.example.test", "tier": 2, "status": "pending"},
]
# The ids the prototype inventory lists for the account screens (extension/src/ui/panel/screens.ts SCREENS).
GROUP_IDS = frozenset(
    {"signed-out", "conn-detail", "offline-queue", "settings-connection", "settings-allowlist"}
)


def _click(driver: Any, selector: str) -> None:
    driver.execute_script(f"document.querySelector('{selector}').click()")


def _wait_present(wait: Any, selector: str) -> None:
    wait.until(lambda d: d.execute_script(f"return !!document.querySelector('{selector}')"))


def _open_settings_page(driver: Any, wait: Any, page: str, shown_selector: str) -> None:
    """Open the settings home from the panel header, then the settings page named by its row class (open-<page>)."""
    _click(driver, SETTINGS_BUTTON_SELECTOR)
    _wait_present(wait, "section.settings-home")
    _click(driver, f"section.settings-home wa-button.open-{page}")
    _wait_present(wait, shown_selector)


def _gated_marks() -> Any:
    """The stub's /concepts/marks answer: hold until the test opens MARKS_GATE, then answer 204.

    204 makes the core client resolve undefined, so backend.review throws on marks.length and the panel:review
    reply is not ok — the error status the signed-out screen needs.
    """
    MARKS_GATE.wait(MARKS_GATE_TIMEOUT_SECONDS)
    return NO_CONTENT


def _signed_out(driver: Any, wait: Any, browser_name: str, received: list[str]) -> None:
    """Session tokens go first, then the failed review load sets the error status: the panel shows signed-out.

    clearPanelSession resets status to idle, so the error must land after the tokens are removed. The stub holds
    the review load's first answer (/concepts/marks) on MARKS_GATE until the sign-in form shows, then lets the
    failed reply through.
    """
    MARKS_GATE.clear()
    # `received` is shared across sizes, so wait for a new MARKS_PATH hit, not for any hit.
    marks_seen = sum(MARKS_PATH in path for path in received)
    _click(driver, REVIEW_TAB_SELECTOR)
    wait.until(lambda _d: sum(MARKS_PATH in path for path in received) > marks_seen)
    reply = driver.execute_async_script(REMOVE_STORAGE_SCRIPT, OIDC_KEY)
    assert reply == {"ok": True}, reply
    _wait_present(wait, SIGNIN_FORM_SELECTOR)
    MARKS_GATE.set()
    _wait_present(wait, ".signed-out")


def _conn_detail(driver: Any, wait: Any, browser_name: str, received: list[str]) -> None:
    """The conn-detail block draws on every signed-in view, so wait on its server-down child instead.

    The conn-detail shot serves HEALTH_DOWN, so the link probe marks the server down and connection.tsx
    renders `.conn-note` (and Retry now) inside `.conn-detail` — a child no other view draws.
    """
    _wait_present(wait, ".conn-detail .conn-note")


def _settings_connection(driver: Any, wait: Any, browser_name: str, received: list[str]) -> None:
    _open_settings_page(driver, wait, "connection", "section.settings-connection")


def _settings_allowlist(driver: Any, wait: Any, browser_name: str, received: list[str]) -> None:
    """Settings home, then the allowlist row: the page loads the stub's source list and shows its rows."""
    _open_settings_page(driver, wait, "allowlist", "section.settings-allowlist")
    _wait_present(wait, "section.settings-allowlist .allowlist-trusted")


def _offline_queue(driver: Any, wait: Any, browser_name: str, received: list[str]) -> None:
    """Connection detail with one queued mark: its show-queue button opens the offline-queue section.

    The queue lives in chrome.storage.local (OfflineQueue reads QUEUE_KEY), so the mark is written first and the
    panel reloads to read it. The show-queue button draws only when the unsynced count is above zero.
    """
    reply = driver.execute_async_script(SET_STORAGE_SCRIPT, QUEUE_KEY, [QUEUED_MARK])
    assert reply == {"ok": True}, reply
    driver.get(panel_url(browser_name))
    _wait_present(wait, "nav.tabs")
    _wait_present(wait, CONN_SHOW_QUEUE_SELECTOR)
    _click(driver, CONN_SHOW_QUEUE_SELECTOR)
    _wait_present(wait, "section.offline-queue")


# One setup per reachable id: it runs after the panel loads signed in, and returns once the screen's own element shows.
SCREEN_SETUPS: dict[str, Callable[[Any, Any, str, list[str]], None]] = {
    "signed-out": _signed_out,
    "conn-detail": _conn_detail,
    "offline-queue": _offline_queue,
    "settings-connection": _settings_connection,
    "settings-allowlist": _settings_allowlist,
}
# An id with no setup: the reason names the missing route or handler, traced from the screen's caller chain.
UNREACHABLE: dict[str, str] = {}

assert not (set(SCREEN_SETUPS) & set(UNREACHABLE)), "an id is both reachable and unreachable"
assert set(SCREEN_SETUPS) | set(UNREACHABLE) == GROUP_IDS, (
    f"ids without a setup or reason: {sorted(GROUP_IDS - set(SCREEN_SETUPS) - set(UNREACHABLE))}"
)


def test_group_ids_are_covered() -> None:
    assert_group_ids_covered(SCREEN_SETUPS, UNREACHABLE, GROUP_IDS)


@pytest.mark.parametrize("color_scheme", PLAN.schemes, indirect=True)
@pytest.mark.parametrize("screen", sorted(SCREEN_SETUPS))
def test_proto_account_shot(browser_name: str, color_scheme: str, screen: str, driver: Any) -> None:
    routes: dict[str, Any] = {HEALTH_PATH: HEALTH_OK}
    if screen == "signed-out":
        routes[MARKS_PATH] = _gated_marks
    elif screen == "conn-detail":
        # Server down: the link probe sets state.link.serverUp false, so the conn-detail block renders its
        # own `.conn-note` child, which the setup waits on.
        routes[HEALTH_PATH] = HEALTH_DOWN
    elif screen == "settings-allowlist":
        routes[ALLOWLIST_PATH] = STUB_ALLOWLIST
    release_mark = threading.Event()
    routes[MARK_SEND_PATH] = HeldReply(release_mark, MARK_HOLD_SECONDS, NO_CONTENT)
    prepared: list[str] = []
    with signed_in_panel(driver, browser_name, color_scheme, routes) as (base_url, wait, received):

        def prepare() -> None:
            # Re-seed the session each size: the signed-out setup removes the tokens, and a reload must start signed in.
            seed_session(driver, base_url)
            driver.get(panel_url(browser_name))
            _wait_present(wait, "nav.tabs")
            SCREEN_SETUPS[screen](driver, wait, browser_name, received)
            prepared.append(screen)

        try:
            shoot_widths(driver, screen, color_scheme, browser_name, prepare)
        finally:
            release_mark.set()
    assert prepared == [screen] * len(PLAN.sizes), f"{screen}: setup ran {len(prepared)} times"
