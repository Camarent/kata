from __future__ import annotations

import sys
import threading
from functools import partial
from pathlib import Path
from typing import Any

import pytest

from support.fake_idp import FakeIdp
from support.scratch_db import ScratchDatabase

from browser import oidc_harness
from browser.fake_anthropic import (
    CLASSIFY_MARKER,
    EXTRACT_MARKER,
    GRAPH_MARKER,
    MATCH_MARKER,
    RecordedRequest,
    fake_anthropic,
    line_reply,
)
from browser.oidc_harness import ACTIVATE_PAGE_AND_CLICK
from browser.panel_page import PANEL_WAIT_SECONDS, deep_find_all
from browser.scan_e2e_support import (
    CONCEPT_TEXTS_SCRIPT,
    PAGE_CHANGE_SCRIPT,
    PAGE_PATH,
    PLAN,
    QUIET_WAIT_SECONDS,
    SCAN_BUTTON_SELECTOR,
    SCAN_KINDS,
    SCAN_WAIT_SECONDS,
    CONCEPT_NAMES,
    STRIP_STATE_SCRIPT,
    jobs_rows,
    open_page_and_signed_in_panel,
    quiet_condition,
)
from browser import scan_e2e_support
from browser.waits import wait_until

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "worker"))

# Re-exported so pytest registers the harness and scan fixtures for this module.
cfg = oidc_harness.cfg
db = oidc_harness.db
fake_idp = oidc_harness.fake_idp
oidc_core = oidc_harness.oidc_core
dev_db_env = oidc_harness.dev_db_env
browser_name = scan_e2e_support.browser_name
granted_hosts = scan_e2e_support.granted_hosts
worker = scan_e2e_support.worker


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
        page, panel = open_page_and_signed_in_panel(
            driver, browser_name, page_server, oidc_core, fake_idp, anthropic
        )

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
        # The background scans the active tab, and the graph read fetches the active tab too. The driver is
        # still on the panel handle and the page tab is the active one. switch_to.window would make the panel
        # tab active, so poll the panel without switching until the scan is done.
        wait_until(
            driver,
            SCAN_WAIT_SECONDS,
            lambda _d: set(CONCEPT_NAMES) <= scan_e2e_support.stored_concept_names(db),
        )

        def results_shown(d: Any) -> bool:
            texts = " ".join(d.execute_script(CONCEPT_TEXTS_SCRIPT))
            return all(name in texts for name in CONCEPT_NAMES)

        wait_until(driver, SCAN_WAIT_SECONDS, results_shown)
        wait_until(
            driver,
            SCAN_WAIT_SECONDS,
            lambda d: "done" in d.execute_script(STRIP_STATE_SCRIPT).lower(),
        )

        # C3: after Done, wait past the debounce, hover a marked block, wait past it again.
        wait_until(driver, QUIET_WAIT_SECONDS, quiet_condition(db))
        after_done = jobs_rows(db)
        driver.switch_to.window(page)
        wait_until(driver, PANEL_WAIT_SECONDS, lambda d: d.find_elements("css selector", "span.hl"))
        mark = driver.find_element("css selector", "span.hl")
        ActionChains(driver).move_to_element(mark).perform()
        # The hover alone changes no page node: change the DOM, not the text, so a rescan really runs.
        driver.execute_script(PAGE_CHANGE_SCRIPT)
        wait_until(driver, QUIET_WAIT_SECONDS, quiet_condition(db))

        rows = jobs_rows(db)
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
