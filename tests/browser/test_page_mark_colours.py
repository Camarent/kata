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
from browser.fake_anthropic import RecordedRequest, fake_anthropic, line_reply
from browser.oidc_harness import ACTIVATE_PAGE_AND_CLICK
from browser.panel_page import PANEL_WAIT_SECONDS
from browser.scan_e2e_support import (
    CONCEPT_NAMES,
    PLAN,
    SCAN_BUTTON_SELECTOR,
    SCAN_WAIT_SECONDS,
    jobs_rows,
    open_page_and_signed_in_panel,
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

# The page whose paragraphs hold the concept words, as in the page marks test.
PAGE_MARK_COLOURS_PATH = "/page_marks.html"
# Every mark of the page's paragraphs has been wrapped once the scan ends.
PARAGRAPH_MARKS_SCRIPT = """
return [...document.querySelectorAll('p span.hl')].map((n) => n.textContent);
"""
# Adds one probe span per state to the first paragraph, reads each computed background, then removes it.
# The probes sit in the page, so the highlight sheet the scan adopted styles them as it styles a mark.
STATE_BACKGROUNDS_SCRIPT = """
const paragraph = document.querySelector('p');
return ['known', 'new'].map((state) => {
  const probe = document.createElement('span');
  probe.className = 'hl';
  probe.setAttribute('data-state', state);
  probe.textContent = 'probe';
  paragraph.append(probe);
  const background = getComputedStyle(probe).backgroundColor;
  probe.remove();
  return background;
});
"""
# Computed backgrounds that mean no colour at all.
TRANSPARENT_BACKGROUNDS = ("", "transparent", "rgba(0, 0, 0, 0)")


@pytest.mark.browser
def test_scanned_marks_have_a_background_and_known_differs_from_new(
    browser_name: str,
    driver: Any,
    page_server: str,
    db: ScratchDatabase,
    fake_idp: FakeIdp,
    oidc_core: str,
    worker: threading.Thread,
) -> None:
    requests: list[RecordedRequest] = []
    with fake_anthropic(requests, answer_for=partial(line_reply, plan=PLAN)) as anthropic:
        page, panel = open_page_and_signed_in_panel(
            driver,
            browser_name,
            page_server,
            oidc_core,
            fake_idp,
            anthropic,
            path=PAGE_MARK_COLOURS_PATH,
        )

        driver.switch_to.window(panel)
        wait_until(
            driver,
            PANEL_WAIT_SECONDS,
            lambda d: d.find_elements("css selector", SCAN_BUTTON_SELECTOR),
        )
        reply = driver.execute_async_script(ACTIVATE_PAGE_AND_CLICK, PAGE_MARK_COLOURS_PATH, SCAN_BUTTON_SELECTOR)
        assert reply == {"ok": True}, reply
        wait_until(
            driver,
            SCAN_WAIT_SECONDS,
            lambda _d: any(kind == "scan.extract" and status == "done" for _, kind, status in jobs_rows(db)),
        )

        driver.switch_to.window(page)
        wait_until(
            driver,
            SCAN_WAIT_SECONDS,
            lambda d: set(d.execute_script(PARAGRAPH_MARKS_SCRIPT)) >= set(CONCEPT_NAMES),
        )

        known_background, new_background = driver.execute_script(STATE_BACKGROUNDS_SCRIPT)
        assert known_background not in TRANSPARENT_BACKGROUNDS, known_background
        assert new_background not in TRANSPARENT_BACKGROUNDS, new_background
        assert known_background != new_background
