"""Browser proof of the list remove actions: the list name is the open button (no Open list button), a concept row
has Remove, and a list has Delete behind an inline confirm and its undo window. Checked at a 390 px wide window.

Runs once per browser (browser_name param, see conftest.py). A missing browser, driver or selenium
skips that case; nothing here reaches beyond 127.0.0.1 (the stub core and the extension pages).
"""

from __future__ import annotations

from typing import Any

import pytest

from browser.panel_page import PANEL_WAIT_SECONDS, open_panel, panel_url
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import NO_CONTENT, stub_core

NARROW_WIDTH_PX = 390
LIST_ID = 3
LIST_NAME = "Week 1"
STUB_LISTS = [{"id": LIST_ID, "name": LIST_NAME, "item_count": 2}]
STUB_ITEMS = {
    "items": [
        {"concept_id": 1, "label": "Vectors", "topic_label": "Algebra"},
        {"concept_id": 2, "label": "Matrices", "topic_label": "Algebra"},
    ]
}
REMOVED_LINE = f"DELETE /v1/lists/{LIST_ID}/concepts/2"
DELETED_LINE = f"DELETE /v1/lists/{LIST_ID}"


def _click(driver: Any, selector: str) -> None:
    driver.execute_script(f"document.querySelector('{selector}').click()")


def _button_texts(driver: Any) -> list[str]:
    return driver.execute_script(
        "return Array.from(document.querySelectorAll('section.lists-tab button'), (b) => b.textContent.trim());"
    )


def test_panel_list_remove_item_and_list(browser_name: str, driver: Any) -> None:
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    open_panel(driver, browser_name)
    driver.set_window_size(NARROW_WIDTH_PX, 800)
    received: list[str] = []
    routes: dict[str, Any] = {
        "/v1/health/deep": {"status": "ok", "checks": {}},
        "/v1/lists": STUB_LISTS,
        # The Library tab's load starts with GET /concepts/marks; a 404 there fails the whole review load.
        "/concepts/marks": [],
        "/v1/review/concepts": [],
        f"/v1/lists/{LIST_ID}/items": STUB_ITEMS,
        f"/v1/lists/{LIST_ID}/concepts/2": NO_CONTENT,
        f"/v1/lists/{LIST_ID}": NO_CONTENT,
    }
    with stub_core(routes, received) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(panel_url(browser_name))
        wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)

        def present(selector: str) -> Any:
            return lambda d: d.execute_script(f"return !!document.querySelector('{selector}')")

        wait.until(present("nav.tabs"))
        _click(driver, "nav.tabs wa-tab.tab-review")
        wait.until(present("section.lists-section button.list-title"))
        # The list name is the open button; no separate Open list button remains.
        title = driver.execute_script(
            "return document.querySelector('section.lists-section button.list-title').textContent.trim()"
        )
        assert title == LIST_NAME
        assert "Open list" not in _button_texts(driver)
        _click(driver, "section.lists-section button.list-title")
        wait.until(present("ul.concepts li.concept"))
        assert driver.execute_script("return document.querySelectorAll('ul.concepts li.concept .remove').length") == 2
        # Remove the second concept: the core gets the DELETE for its id.
        _click(driver, "ul.concepts li.concept:nth-child(2) .remove")
        wait.until(lambda _: REMOVED_LINE in received)
        # Delete the list: Delete opens the delete screen; the inline confirm then the undo window commit it.
        _click(driver, "section.list-detail wa-button.delete")
        wait.until(present("section.list-delete"))
        _click(driver, "section.list-delete wa-button.delete")
        wait.until(present("wa-button.confirm-yes"))
        _click(driver, "wa-button.confirm-yes")
        wait.until(lambda _: DELETED_LINE in received)
    assert REMOVED_LINE in received
    assert DELETED_LINE in received
