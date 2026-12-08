"""Component tests of the page overlay pieces on a sample page: hover menu, Delete/Ignore, pin, review tree.

These are component tests, not production tests: the content script does not wire the hover menu or
the concept actions on a page yet, so the page loads a harness bundle (tests/browser/harness/entry.ts,
built here with esbuild) that mounts the real overlay modules. The built content.js is covered by
test_prod_content.py. Runs once per browser (browser_name param, see conftest.py); a missing browser
skips that case. Nothing here reaches beyond 127.0.0.1.
"""

from __future__ import annotations

import functools
import json
import shutil
import subprocess
import tempfile
import threading
from collections.abc import Iterator
from http.server import ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest

from browser.conftest import PAGES_DIR, REPO, TESTS_BROWSER, _QuietHandler
from browser.waits import wait_until
from browser.panel_page import deep_find

ESBUILD = REPO / "extension" / "node_modules" / ".bin" / "esbuild"
HARNESS_ENTRY = TESTS_BROWSER / "harness" / "entry.ts"
BUILD_TIMEOUT_SECONDS = 60
WAIT_SECONDS = 10
# Longer than the harness undo window (3 s) so a commit that was not undone has run.
COMMIT_WAIT_SECONDS = 8
SAMPLE_PATH = "/sample.html"
# The pin sits in a shadow root (createShadowHost), so every pin selector goes through deep_find.
PIN = ".kata-float"
STORAGE_KEY = "harness.storage"
POSITION_KEY = "kata.pinPosition"
DRAG_OFFSET = (-120, -80)
# Pointer start for the drag, relative to body: above the word and clear of the pin.
APPROACH_OFFSET = (300, 20)
POSITION_TOLERANCE = 2


@pytest.fixture
def sample_site() -> Iterator[str]:
    """Serve sample.html with the harness bundle from a temp dir; remove it at teardown."""
    if not ESBUILD.is_file():
        pytest.fail(f"{ESBUILD} missing: run npm ci in extension/")
    with tempfile.TemporaryDirectory(prefix="kata-ui-flow-") as tmp:
        site = Path(tmp)
        shutil.copy(PAGES_DIR / "sample.html", site / "sample.html")
        subprocess.run(
            [
                str(ESBUILD),
                str(HARNESS_ENTRY),
                "--bundle",
                "--format=iife",
                f"--outfile={site / 'harness.js'}",
            ],
            check=True,
            capture_output=True,
            timeout=BUILD_TIMEOUT_SECONDS,
        )
        handler = functools.partial(_QuietHandler, directory=str(site))
        server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        thread = threading.Thread(target=server.serve_forever, name="ui-flow-server", daemon=True)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_address[1]}"
        finally:
            server.shutdown()
            server.server_close()
            thread.join()


def _wait(driver: Any, condition: str, seconds: float = WAIT_SECONDS) -> None:
    """Wait for a JS expression to be truthy; the expression form of browser.waits.wait_until."""
    wait_until(driver, seconds, lambda d: d.execute_script(f"return !!({condition})"))


def _open(driver: Any, base: str) -> None:
    driver.get(f"{base}{SAMPLE_PATH}")
    _wait(driver, "document.querySelector('#h[data-ready]')")


def _find(driver: Any, selector: str) -> Any:
    """First element matching selector in the page or in an open shadow root; raise when there is none."""
    found = deep_find(driver, selector)
    if found is None:
        raise AssertionError(f"no element matches {selector}")
    return found


def _menu_shown(driver: Any, selector: str) -> bool:
    """True while the element is rendered (has a layout box)."""
    return bool(
        driver.execute_script(
            "return arguments[0].getClientRects().length > 0", _find(driver, selector)
        )
    )


def _pin_box(driver: Any) -> dict[str, float]:
    box: dict[str, float] = driver.execute_script(
        "const r = arguments[0].getBoundingClientRect();"
        "return {left: r.left, top: r.top, width: r.width, height: r.height};",
        _find(driver, PIN),
    )
    return box


def _stored_bag(driver: Any) -> str | None:
    """Raw harness storage string; it changes each time the pin position is saved."""
    stored: str | None = driver.execute_script(
        "return localStorage.getItem(arguments[0])", STORAGE_KEY
    )
    return stored


def _bag_settled(driver: Any, expected: str | None) -> bool:
    """True when two reads agree with the expected load-time bag, so no write is still in flight."""
    first = _stored_bag(driver)
    return first == expected and first == _stored_bag(driver)


def _actions(driver: Any) -> Any:
    from selenium.webdriver.common.action_chains import ActionChains

    return ActionChains(driver)


def test_component_hover_menu_opens_without_shift_and_changes_state(
    driver: Any, sample_site: str
) -> None:
    _open(driver, sample_site)
    # The menu body has its own shadow root inside the popover (hlMenu.ts), so a selector cannot
    # join the popover to it; the body is found with deep_find and is hidden while the popover is.
    popover = ".hl-hover-menu"
    shown = deep_find(driver, popover)
    assert shown is not None
    assert not shown.is_displayed()
    _actions(driver).move_to_element(_find(driver, "#word")).perform()
    support = pytest.importorskip("selenium.webdriver.support.ui")
    support.WebDriverWait(driver, WAIT_SECONDS).until(
        lambda d: (deep_find(d, popover) or shown).is_displayed()
    )
    learning = deep_find(driver, f"{popover} .state-learning")
    assert learning is not None
    learning.click()
    _wait(driver, "window.harnessLog.states.length === 1")
    assert driver.execute_script("return window.harnessLog.states") == ["learning"]


def test_component_page_changed_prompt_floats_bottom_right(driver: Any, sample_site: str) -> None:
    # The harness mounts the page-changed prompt only on ?prompt=1 pages.
    driver.get(f"{sample_site}{SAMPLE_PATH}?prompt=1")
    _wait(driver, "document.querySelector('#h[data-ready]')")
    prompt = deep_find(driver, ".page-changed")
    assert prompt is not None
    box = driver.execute_script(
        "const card = arguments[0]; const cs = getComputedStyle(card.parentElement);"
        "const r = card.getBoundingClientRect();"
        "return {position: cs.position, right: cs.right, bottom: cs.bottom,"
        " left: r.left, top: r.top, rightEdge: r.right, bottomEdge: r.bottom, width: r.width, height: r.height,"
        " innerWidth: window.innerWidth, innerHeight: window.innerHeight};",
        prompt,
    )
    assert box["position"] == "fixed", box
    assert box["right"] == "20px" and box["bottom"] == "20px", box
    assert box["width"] > 0 and box["height"] > 0, box
    # The box sits in the bottom right of the viewport, not in the page flow.
    assert (
        box["rightEdge"] > box["innerWidth"] / 2 and box["bottomEdge"] > box["innerHeight"] / 2
    ), box
    assert box["rightEdge"] <= box["innerWidth"] and box["bottomEdge"] <= box["innerHeight"], box


def test_component_delete_confirm_then_cancel_then_commit(driver: Any, sample_site: str) -> None:
    _open(driver, sample_site)
    _find(driver, ".concept-delete").click()
    assert driver.execute_script("return !!document.querySelector('.confirm')")
    _find(driver, ".confirm-no").click()
    assert driver.execute_script("return window.harnessLog.commits") == []
    # A confirmed Delete commits once the window has passed; the pin's Undo is the only undo.
    _find(driver, ".concept-delete").click()
    _find(driver, ".confirm-yes").click()
    _wait(driver, "window.harnessLog.commits.length === 1", COMMIT_WAIT_SECONDS)
    assert driver.execute_script("return window.harnessLog.commits") == ["delete"]


def test_component_pin_drag_is_kept_after_reload(driver: Any, sample_site: str) -> None:
    _open(driver, sample_site)
    before = _pin_box(driver)
    stored_before = _stored_bag(driver)
    # Confirm the load-time bag is settled before the drag: a load-time write landing later would
    # make the change-wait below pass on that write instead of on the drag's save.
    wait_until(driver, WAIT_SECONDS, lambda d: _bag_settled(d, stored_before))
    grip = _find(driver, f"{PIN} .drag")
    # Approach from above the word: a straight path from the page origin crosses #word, which opens the
    # hover menu over the pin grip and the press lands on the menu instead.
    (
        _actions(driver)
        .move_to_element_with_offset(_find(driver, "body"), *APPROACH_OFFSET)
        .click_and_hold(grip)
        .move_by_offset(*DRAG_OFFSET)
        .release()
        .perform()
    )
    moved = _pin_box(driver)
    assert moved["left"] < before["left"] and moved["top"] < before["top"]
    # The pin position is saved asynchronously; the harness seeds the storage key at load, so wait for the
    # bag to change from its load-time value, not for the key to exist, before the reload.
    wait_until(
        driver,
        WAIT_SECONDS,
        lambda d: _stored_bag(d) != stored_before,
    )
    driver.refresh()
    _wait(driver, "document.querySelector('#h[data-ready]')")
    again = _pin_box(driver)
    assert abs(again["left"] - moved["left"]) <= POSITION_TOLERANCE
    assert abs(again["top"] - moved["top"]) <= POSITION_TOLERANCE


def test_component_pin_position_is_clamped_to_the_viewport(driver: Any, sample_site: str) -> None:
    _open(driver, sample_site)
    far = {POSITION_KEY: {"x": 99999, "y": 99999}}
    driver.execute_script(
        "localStorage.setItem(arguments[0], arguments[1])", STORAGE_KEY, json.dumps(far)
    )
    driver.refresh()
    _wait(driver, "document.querySelector('#h[data-ready]')")
    box = _pin_box(driver)
    size = driver.execute_script("return {w: window.innerWidth, h: window.innerHeight}")
    assert box["left"] + box["width"] <= size["w"] + POSITION_TOLERANCE
    assert box["top"] + box["height"] <= size["h"] + POSITION_TOLERANCE
    assert box["left"] >= 0 and box["top"] >= 0


def test_component_pin_collapse_and_expand(driver: Any, sample_site: str) -> None:
    _open(driver, sample_site)
    assert _find(driver, PIN).get_attribute("data-screen") == "pin"
    _find(driver, f"{PIN} .x").click()
    assert _find(driver, PIN).get_attribute("data-screen") == "pin-collapsed"
    _find(driver, f"{PIN} > .pinbtn").click()
    assert _find(driver, PIN).get_attribute("data-screen") == "pin"


def test_component_escape_closes_the_pin_menu(driver: Any, sample_site: str) -> None:
    from selenium.webdriver.common.keys import Keys

    _open(driver, sample_site)
    menu = f"{PIN} .kata-popover"
    _find(driver, f"{PIN} .pinwrap .pinbtn").click()
    support = pytest.importorskip("selenium.webdriver.support.ui")
    support.WebDriverWait(driver, WAIT_SECONDS).until(lambda d: _menu_shown(d, menu))
    _actions(driver).send_keys(Keys.ESCAPE).perform()
    support.WebDriverWait(driver, WAIT_SECONDS).until(lambda d: not _menu_shown(d, menu))
    assert not _menu_shown(driver, menu)


def test_component_review_tree_is_collapsed_by_default(driver: Any, sample_site: str) -> None:
    _open(driver, sample_site)
    areas = driver.execute_script(
        "return document.querySelectorAll('#review details.review-area').length"
    )
    assert areas > 0
    assert (
        driver.execute_script(
            "return document.querySelectorAll('#review details.review-area[open]').length"
        )
        == 0
    )
