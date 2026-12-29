"""Browser proof of the page-changed prompt after a scan: a small change shows no prompt, a large one asks and
scans only the changed parts, and a closed prompt sends nothing.

The built extension runs on a lesson page against the stub core. The rescan limit (kata.rescanAutoParts) decides
whether a change is scanned at once or waits for the person's yes; the stub counts the scan jobs it queues.
The shot of the counted prompt is written only when KATA_BROWSER_SHOTS_DIR is set (shots.py).
"""

from __future__ import annotations

import time
from typing import Any

import pytest

from browser.panel_page import deep_click, deep_exists, open_panel
from browser.signed_in import grant_host_permission, seed_rescan_limit, seed_session
from browser.stub_core import stub_core
from tests.browser.shots import load_shot_plan, shoot
from tests.browser.test_shots_float import (
    LESSON_PATH,
    PAGE_CHANGED_SELECTOR,
    PAGE_CHANGE_SCRIPT,
    PIN_EXPANDED_SELECTOR,
    STUB_ROUTES_DONE,
    WAIT_SECONDS,
)
from tests.browser.float_card_steps import start_scan_from_pin, wait_for_pin

ACTION_SELECTOR = ".page-changed .page-changed-action"
CLOSE_SELECTOR = ".page-changed header .x"
# The scan job queue: POST /jobs queues one job; GET /jobs/<id> answers its status.
JOB_POST_SUFFIX = "/jobs"
# Quiet time after a change in which a wrong prompt would show: the debounce is shorter than this.
QUIET_SECONDS = 3
WIDTH = 1280
PLAN = load_shot_plan()


def _posted_jobs(received: list[str]) -> int:
    return sum(1 for request in received if request.endswith(JOB_POST_SUFFIX))


def _watched(driver: Any, page_server: str, received: list[str], limit: int) -> Any:
    """Open the lesson with the given rescan limit, scan it from the pin, and wait until the page is watched."""
    from selenium.webdriver.support.ui import WebDriverWait

    wait = WebDriverWait(driver, WAIT_SECONDS)
    seed_rescan_limit(driver, limit)
    driver.get(f"{page_server}{LESSON_PATH}")
    wait_for_pin(driver, wait, PIN_EXPANDED_SELECTOR)
    start_scan_from_pin(driver, wait)
    # The page is watched once its scan job is answered.
    wait.until(lambda _: any(request.endswith("/jobs/1") for request in received))
    return wait


def test_small_change_shows_no_prompt(driver: Any, page_server: str, browser_name: str) -> None:
    open_panel(driver, browser_name)
    received: list[str] = []
    with stub_core(STUB_ROUTES_DONE, received) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        wait = _watched(driver, page_server, received, limit=5)
        before = _posted_jobs(received)
        driver.execute_script(PAGE_CHANGE_SCRIPT)
        # A one-part change within the limit is scanned at once: a job is queued and no prompt shows.
        wait.until(lambda _: _posted_jobs(received) > before)
        time.sleep(QUIET_SECONDS)
        assert deep_exists(driver, PAGE_CHANGED_SELECTOR) is False


@pytest.mark.parametrize("color_scheme", PLAN.schemes, indirect=True)
def test_large_change_asks_and_scans_only_the_changed_parts(
    driver: Any, page_server: str, browser_name: str, color_scheme: str
) -> None:
    open_panel(driver, browser_name)
    received: list[str] = []
    with stub_core(STUB_ROUTES_DONE, received) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        wait = _watched(driver, page_server, received, limit=0)
        before = _posted_jobs(received)
        driver.execute_script(PAGE_CHANGE_SCRIPT)
        wait.until(lambda d: deep_exists(d, PAGE_CHANGED_SELECTOR))
        assert _posted_jobs(received) == before, "the prompt waits: no job is queued before the yes"
        shoot(driver, f"page-changed-counted-{color_scheme}", browser_name, WIDTH)
        # The yes scans the changed parts only: the extract jobs of the changed part are queued, once.
        wait.until(lambda d: deep_exists(d, ACTION_SELECTOR))
        wait.until(lambda d: deep_click(d, ACTION_SELECTOR))
        wait.until(lambda _: _posted_jobs(received) > before)
        assert _posted_jobs(received) - before == 1, "only the one changed part is queued"


def test_closed_prompt_sends_nothing(driver: Any, page_server: str, browser_name: str) -> None:
    open_panel(driver, browser_name)
    received: list[str] = []
    with stub_core(STUB_ROUTES_DONE, received) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        wait = _watched(driver, page_server, received, limit=0)
        before = _posted_jobs(received)
        driver.execute_script(PAGE_CHANGE_SCRIPT)
        wait.until(lambda d: deep_exists(d, PAGE_CHANGED_SELECTOR))
        wait.until(lambda d: deep_click(d, CLOSE_SELECTOR))
        wait.until(lambda d: deep_exists(d, PAGE_CHANGED_SELECTOR) is False)
        time.sleep(QUIET_SECONDS)
        assert _posted_jobs(received) == before, "a closed prompt queues no scan"
