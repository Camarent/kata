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
from browser.panel_page import PANEL_WAIT_SECONDS, deep_exists
from browser.scan_e2e_support import (
    CONCEPT_NAMES,
    PLAN,
    SCAN_BUTTON_SELECTOR,
    SCAN_WAIT_SECONDS,
    in_window,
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

# The page whose paragraphs hold the concept words: a heading, then paragraphs with a link and bold text.
PAGE_MARKS_PATH = "/page_marks.html"
# The word menu of a mark (content overlay), shown while the mark is hovered.
WORD_MENU_SELECTOR = ".hl-hover-menu"
# Every mark of the page's paragraphs, in document order.
PARAGRAPH_MARKS_SCRIPT = """
return [...document.querySelectorAll('p span.hl')].map((n) => n.textContent);
"""


@pytest.mark.browser
def test_scan_marks_paragraph_words_and_hover_opens_the_menu(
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
            driver,
            browser_name,
            page_server,
            oidc_core,
            fake_idp,
            anthropic,
            path=PAGE_MARKS_PATH,
        )

        driver.switch_to.window(panel)
        wait_until(
            driver,
            PANEL_WAIT_SECONDS,
            lambda d: d.find_elements("css selector", SCAN_BUTTON_SELECTOR),
        )
        reply = driver.execute_async_script(ACTIVATE_PAGE_AND_CLICK, PAGE_MARKS_PATH, SCAN_BUTTON_SELECTOR)
        assert reply == {"ok": True}, reply
        wait_until(
            driver,
            SCAN_WAIT_SECONDS,
            lambda _d: any(kind == "scan.extract" and status == "done" for _, kind, status in jobs_rows(db)),
        )

        # Both concept words sit in the body paragraphs, not only in the heading.
        driver.switch_to.window(page)
        wait_until(
            driver,
            SCAN_WAIT_SECONDS,
            lambda d: set(d.execute_script(PARAGRAPH_MARKS_SCRIPT)) >= set(CONCEPT_NAMES),
        )

        # Hovering a paragraph mark opens its word menu.
        mark = driver.find_element("css selector", "p span.hl")
        ActionChains(driver).move_to_element(mark).perform()
        wait_until(driver, PANEL_WAIT_SECONDS, lambda d: deep_exists(d, WORD_MENU_SELECTOR))
        assert set(in_window(driver, page, PARAGRAPH_MARKS_SCRIPT)) >= set(CONCEPT_NAMES)
