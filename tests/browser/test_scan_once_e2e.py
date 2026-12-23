"""Browser proof: one page scan from the panel shows its concepts and queues no further scan job.

Nothing is stubbed between the browser and the model: the built extension signs in against a real core
(oidc_harness.py) with a fake identity provider, the real worker loop runs in a thread with its own
client-credentials token, and the add-on answers the worker's relay calls through the user's cloud key,
pointed at the fake Anthropic server. Everything stays on 127.0.0.1. Chrome only: the sign-in runs in
the background worker, reached over CDP.
"""

from __future__ import annotations

import sys
import threading
import time
from collections.abc import Iterator
from functools import partial
from pathlib import Path
from typing import Any

import pytest
from kata_core.config import load_config, process_config
from support.fake_idp import FakeIdp
from support.scratch_db import ScratchDatabase

from browser import oidc_harness
from browser.conftest import LOOPBACK_HOST_PATTERN
from browser.fake_anthropic import (
    CLASSIFY_MARKER,
    EXTRACT_MARKER,
    GRAPH_MARKER,
    MATCH_MARKER,
    LinePlan,
    RecordedRequest,
    fake_anthropic,
    line_reply,
)
from browser.oidc_harness import install_identity_stub
from browser.panel_page import (
    PANEL_INPUT_SELECTOR,
    PANEL_WAIT_SECONDS,
    deep_find_all,
    open_panel,
)
from browser.signed_in import SEED_SCRIPT, grant_host_permission
from browser.test_match_question import _dev_db_env  # noqa: F401 - registers the database env fixture
from browser.waits import wait_until

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "worker"))

from kata_worker.loop import run_forever

# Re-exported so pytest registers the harness fixtures for this module.
cfg = oidc_harness.cfg
db = oidc_harness.db
fake_idp = oidc_harness.fake_idp
oidc_core = oidc_harness.oidc_core

PAGE_PATH = "/scan_once.html"
SUBMIT_SELECTOR = "form.signin wa-button"
SCAN_BUTTON_SELECTOR = "section.scan-results button.scan-page"
CONCEPT_NAMES = ("Photosynthesis", "Chlorophyll")
# The cloud key the add-on reads (extension/src/cloudKey.ts), pointed at the fake.
CLOUD_KEY_STORAGE_KEY = "cloudKey"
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
SCAN_KINDS = ("scan.classify", "scan.extract", "scan.graph")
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
ACTIVATE_PAGE_AND_CLICK = """
const done = arguments[arguments.length - 1];
const [pagePath, selector] = arguments;
(async () => {
  const tabs = await chrome.tabs.query({});
  const page = tabs.find((tab) => tab.url && tab.url.endsWith(pagePath));
  if (!page) throw new Error("scan page tab not found");
  await chrome.tabs.update(page.id, { active: true });
  const node = document.querySelector(selector);
  if (!node) throw new Error(`no element ${selector}`);
  node.click();
  return true;
})().then(() => done({ ok: true }), (err) => done({ error: String(err) }));
"""
CONCEPT_TEXTS_SCRIPT = "return [...document.querySelectorAll('section.scan-results li.graph-concept')].map((n) => n.textContent);"
PAGE_CHANGE_SCRIPT = "document.querySelector('#lesson').appendChild(document.createElement('div'));"
STRIP_STATE_SCRIPT = "return document.querySelector('.scan-strip-state')?.textContent ?? '';"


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
    process_config.cache_clear()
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
        assert not thread.is_alive(), "worker thread did not stop"


def _jobs(db: ScratchDatabase) -> list[tuple[int, str, str]]:
    """Every job row except the relay calls, as (id, kind, status)."""
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT id, kind, status FROM jobs WHERE kind NOT LIKE 'relay.%' ORDER BY id"
        ).fetchall()
    return [(int(row[0]), str(row[1]), str(row[2])) for row in rows]


def _quiet(db: ScratchDatabase) -> Any:
    """Wait condition: the job rows are all finished and unchanged for QUIET_SECONDS."""
    state: dict[str, Any] = {"rows": None, "since": 0.0}

    def condition(_driver: Any) -> bool:
        rows = _jobs(db)
        now = time.monotonic()
        if rows != state["rows"]:
            state.update(rows=rows, since=now)
        finished = all(status in ("done", "failed") for _, _, status in rows)
        return finished and now - state["since"] >= QUIET_SECONDS

    return condition


def _sign_in(driver: Any, core: str, issuer: str) -> None:
    grant_host_permission(driver, core)
    install_identity_stub(driver, issuer)
    host = driver.find_element("css selector", PANEL_INPUT_SELECTOR)
    server = host.shadow_root.find_element("css selector", "input")
    server.clear()
    server.send_keys(core)
    driver.find_element("css selector", SUBMIT_SELECTOR).click()
    wait_until(driver, PANEL_WAIT_SECONDS, lambda d: d.find_elements("css selector", "nav.tabs"))


def _in_window(driver: Any, handle: str, script: str) -> Any:
    driver.switch_to.window(handle)
    return driver.execute_script(script)


@pytest.mark.browser
def test_one_scan_shows_concepts_and_queues_no_further_scan_job(
    browser_name: str,
    driver: Any,
    page_server: str,
    db: ScratchDatabase,
    fake_idp: FakeIdp,
    oidc_core: str,
    worker: threading.Thread,
) -> None:
    from selenium.webdriver.common.action_chains import ActionChains

    requests: list[RecordedRequest] = []
    with fake_anthropic(requests, answer_for=partial(line_reply, plan=PLAN)) as anthropic:
        driver.get(f"{page_server}{PAGE_PATH}")
        page = driver.current_window_handle
        driver.switch_to.new_window("tab")
        panel = driver.current_window_handle
        open_panel(driver, browser_name)
        _sign_in(driver, oidc_core, fake_idp.issuer)
        reply = driver.execute_async_script(
            SEED_SCRIPT, CLOUD_KEY_STORAGE_KEY, {**CLOUD_KEY, "baseUrl": anthropic}
        )
        assert reply == {"ok": True}, reply
        # The page's content script reads the session at load.
        driver.switch_to.window(page)
        driver.refresh()

        # C2: one scan from the panel.
        driver.switch_to.window(panel)
        wait_until(
            driver,
            PANEL_WAIT_SECONDS,
            lambda d: d.find_elements("css selector", SCAN_BUTTON_SELECTOR),
        )
        reply = driver.execute_async_script(
            ACTIVATE_PAGE_AND_CLICK, PAGE_PATH, SCAN_BUTTON_SELECTOR
        )
        assert reply == {"ok": True}, reply
        # The background scans the active tab, and the panel queues the graph job for the active tab too.
        # Every switch_to.window makes the panel tab active again: stay off it until the graph job exists.
        wait_until(
            driver,
            SCAN_WAIT_SECONDS,
            lambda _d: any(kind == "scan.graph" for _, kind, _ in _jobs(db)),
        )

        def results_shown(d: Any) -> bool:
            texts = " ".join(_in_window(d, panel, CONCEPT_TEXTS_SCRIPT))
            return all(name in texts for name in CONCEPT_NAMES)

        wait_until(driver, SCAN_WAIT_SECONDS, results_shown)
        wait_until(
            driver,
            SCAN_WAIT_SECONDS,
            lambda d: "done" in _in_window(d, panel, STRIP_STATE_SCRIPT).lower(),
        )

        # C3: after Done, wait past the debounce, hover a marked block, wait past it again.
        wait_until(driver, QUIET_WAIT_SECONDS, _quiet(db))
        after_done = _jobs(db)
        driver.switch_to.window(page)
        wait_until(driver, PANEL_WAIT_SECONDS, lambda d: d.find_elements("css selector", "span.hl"))
        mark = driver.find_element("css selector", "span.hl")
        ActionChains(driver).move_to_element(mark).perform()
        # The hover alone changes no page node: change the DOM, not the text, so a rescan really runs.
        driver.execute_script(PAGE_CHANGE_SCRIPT)
        wait_until(driver, QUIET_WAIT_SECONDS, _quiet(db))

        rows = _jobs(db)
        new_scans = [row for row in rows if row not in after_done and row[1] in SCAN_KINDS]
        assert new_scans == [], new_scans
        assert sorted({kind for _, kind, _ in rows} & set(SCAN_KINDS)) == list(SCAN_KINDS), rows
        assert [row for row in rows if row[2] != "done"] == [], rows
        with db.connect() as conn:
            leased = conn.execute("SELECT kind FROM jobs WHERE status = 'leased'").fetchall()
            questions = conn.execute("SELECT count(*) FROM kg_match_questions").fetchone()
        assert leased == [], leased
        assert questions is not None and questions[0] == 0, questions
        driver.switch_to.window(panel)
        assert deep_find_all(driver, ".match-question-text") == []

    # C1: the fake Anthropic answered all four scan prompts.
    for marker in (CLASSIFY_MARKER, EXTRACT_MARKER, GRAPH_MARKER, MATCH_MARKER):
        assert any(marker in request.body for request in requests), marker
