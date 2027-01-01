"""Shared parts of the end-to-end scan tests: the worker thread, the signed-in panel, the scan and the waits.

The tests that import this module re-export the harness fixtures (cfg, db, fake_idp, oidc_core, dev_db_env)
themselves, so pytest registers them for each test module.
"""

from __future__ import annotations

import sys
import threading
import time
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest

from kata_core.config import load_config, process_config
from support.concepts import concept_names
from support.fake_idp import FakeIdp
from support.scratch_db import ScratchDatabase

from browser.conftest import LOOPBACK_HOST_PATTERN
from browser.fake_anthropic import LinePlan
from browser.oidc_harness import ACTIVATE_PAGE_AND_CLICK, sign_in_panel
from browser.panel_page import PANEL_WAIT_SECONDS, open_panel
from browser.signed_in import SEED_SCRIPT
from browser.waits import wait_until

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "worker"))

from kata_worker.config import worker_config
from kata_worker.loop import run_forever

PAGE_PATH = "/scan_once.html"
SCAN_BUTTON_SELECTOR = "section.scan-results button.scan-page"
SCAN_TAB_SELECTOR = "nav.tabs wa-tab.tab-scan"
CONCEPT_NAMES = ("Photosynthesis", "Chlorophyll")
# The cloud setups the add-on reads (extension/src/cloudSetups.ts), pointed at the fake: one setup in both level lists.
CLOUD_SETUPS_STORAGE_KEY = "cloudSetups"
CLOUD_KEY = {
    "apiKey": "sk-ant-api03-browser-test",
    "kind": "anthropic",
    "model": "claude-haiku-5-5",
}
ANTHROPIC_HOST_PATTERN = "https://api.anthropic.com/*"
# A whole scan: four worker job kinds, each behind relay polls of a few seconds.
SCAN_WAIT_SECONDS = 120
# No new or unfinished job for this long: well past the rescan debounce (RESCAN_DEBOUNCE_MS, 1.5 s,
# extension/src/backgroundRescan.ts) plus the classification read a rescan makes before it queues.
QUIET_SECONDS = 6.0
QUIET_WAIT_SECONDS = 60
THREAD_JOIN_TIMEOUT_SECONDS = 30.0
SCAN_KINDS = ("scan.classify", "scan.extract", "scan.match")
PLAN = LinePlan(
    classify_area="Biology",
    classify_topic="Plant energy",
    extract_concepts={name: name for name in CONCEPT_NAMES},
    graph_reply="\n".join(
        [
            "TOPIC: Biology > Plant energy",
            "CONCEPT: Photosynthesis",
            "POINT: What does photosynthesis convert? | Light energy into chemical energy"
            " | Photosynthesis converts light energy into chemical energy | core",
            "CONCEPT: Chlorophyll",
            "POINT: Which light does chlorophyll absorb? | Red and blue light"
            " | Chlorophyll absorbs red and blue light | core",
        ]
    ),
    match_reply="ANSWER: new | confidence: high | reason: They are different concepts.",
)
CONCEPT_TEXTS_SCRIPT = "return [...document.querySelectorAll('section.scan-results li.graph-concept')].map((n) => n.textContent);"
PAGE_CHANGE_SCRIPT = "document.querySelector('#lesson').appendChild(document.createElement('div'));"
STRIP_STATE_SCRIPT = "return document.querySelector('.scan-strip-state')?.textContent ?? '';"


def cloud_setups(base_url):
    setup = {
        "id": "setup-main",
        "name": "Main",
        "kind": CLOUD_KEY["kind"],
        "baseUrl": base_url,
        "apiKey": CLOUD_KEY["apiKey"],
    }
    entry = {
        "setupId": "setup-main",
        "model": CLOUD_KEY["model"],
        "limitField": "max_tokens",
        "readsImages": None,
    }
    return {"setups": [setup], "levels": {"quick": [entry], "strong": [entry]}}


@pytest.fixture
def browser_name() -> str:
    """Chrome only: the sign-in runs in the background worker (see the module docstring)."""
    return "chrome"


@pytest.fixture
def granted_hosts() -> list[str]:
    """A browser of its own (not the shared one), so its relay loop ends with this test."""
    return [LOOPBACK_HOST_PATTERN, ANTHROPIC_HOST_PATTERN]


@pytest.fixture
def worker(
    oidc_core: str, db: ScratchDatabase, fake_idp: FakeIdp, monkeypatch: pytest.MonkeyPatch
) -> Iterator[threading.Thread]:
    """The real worker loop in a thread; stopped by its stop_event and joined at teardown.

    Set through the environment because the handlers load their own config (worker_config).
    """
    for name, value in {
        "KATA_OIDC_ISSUER": fake_idp.issuer,
        "KATA_WORKER_CLIENT_ID": "browser-worker",
        "KATA_WORKER_CLIENT_SECRET": "browser-worker-secret",
        "KATA_WORKER_CORE_URL": oidc_core,
        "KATA_WORKER_POLL_INTERVAL_SECONDS": "1",
        # scan.match reads and writes the database itself.
        "KATA_DATABASE_NAME": db.name,
    }.items():
        monkeypatch.setenv(name, value)
    # The handlers cache their config: without this scan.match opens an earlier test's dropped database.
    process_config.cache_clear()
    worker_config.cache_clear()
    stop_event = threading.Event()
    thread = threading.Thread(
        target=run_forever, args=(load_config(), stop_event), name="browser-worker", daemon=True
    )
    thread.start()
    try:
        yield thread
    finally:
        stop_event.set()
        thread.join(THREAD_JOIN_TIMEOUT_SECONDS)
        process_config.cache_clear()
        worker_config.cache_clear()
        assert not thread.is_alive(), "worker thread did not stop"


def jobs_rows(db: ScratchDatabase) -> list[tuple[int, str, str]]:
    """Every job row except the relay calls, as (id, kind, status)."""
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT id, kind, status FROM jobs WHERE kind NOT LIKE 'relay.%' ORDER BY id"
        ).fetchall()
    return [(int(row[0]), str(row[1]), str(row[2])) for row in rows]


def stored_concept_names(db: ScratchDatabase) -> set[str]:
    """The concept names the graph store has written to concepts."""
    with db.connect() as conn:
        return set(concept_names(conn))


def quiet_condition(db: ScratchDatabase, ignore: tuple[str, ...] = ()) -> Any:
    """Wait condition: the job rows are all finished and unchanged for QUIET_SECONDS.

    Jobs of a kind in `ignore` are left out.
    """
    state: dict[str, Any] = {"rows": None, "since": 0.0}

    def condition(_driver: Any) -> bool:
        rows = [row for row in jobs_rows(db) if row[1] not in ignore]
        now = time.monotonic()
        if rows != state["rows"]:
            state.update(rows=rows, since=now)
        finished = all(status in ("done", "failed") for _, _, status in rows)
        return finished and now - state["since"] >= QUIET_SECONDS

    return condition


def in_window(driver: Any, handle: str, script: str) -> Any:
    driver.switch_to.window(handle)
    return driver.execute_script(script)


def start_panel_scan(driver: Any, panel: str, page_path: str) -> None:
    """Make the page tab active and click the panel's Scan page button."""
    driver.switch_to.window(panel)
    wait_until(
        driver,
        PANEL_WAIT_SECONDS,
        lambda d: d.find_elements("css selector", SCAN_BUTTON_SELECTOR),
    )
    reply = driver.execute_async_script(ACTIVATE_PAGE_AND_CLICK, page_path, SCAN_BUTTON_SELECTOR)
    assert reply == {"ok": True}, reply


def open_page_and_signed_in_panel(
    driver: Any,
    browser_name: str,
    page_base: str,
    oidc_core: str,
    fake_idp: FakeIdp,
    anthropic: str,
    path: str = PAGE_PATH,
) -> tuple[str, str]:
    """Open the scan page (or `path`), then the panel in a window of its own, sign in and seed the cloud key.

    Returns (page handle, panel handle). The page is reloaded last: its content script reads the session at load.
    """
    driver.get(f"{page_base}{path}")
    page = driver.current_window_handle
    driver.switch_to.new_window("tab")
    panel = driver.current_window_handle
    open_panel(driver, browser_name)
    sign_in_panel(driver, oidc_core, fake_idp.issuer)
    wait_until(driver, PANEL_WAIT_SECONDS, lambda d: d.find_elements("css selector", "nav.tabs"))
    # A new account has no tracks, so the panel opens on Today with the first-run card. Wait for that card
    # first: its switch would undo a tab click made before it.
    wait_until(
        driver, PANEL_WAIT_SECONDS, lambda d: d.find_elements("css selector", ".today-first-run")
    )
    driver.execute_script(f"document.querySelector('{SCAN_TAB_SELECTOR}').click()")
    wait_until(
        driver, PANEL_WAIT_SECONDS, lambda d: d.find_elements("css selector", SCAN_BUTTON_SELECTOR)
    )
    reply = driver.execute_async_script(
        SEED_SCRIPT, CLOUD_SETUPS_STORAGE_KEY, cloud_setups(anthropic)
    )
    assert reply == {"ok": True}, reply
    driver.switch_to.window(page)
    driver.refresh()
    return page, panel
