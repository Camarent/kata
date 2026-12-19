"""Browser flow: at 390 px the Local model buttons (Start, Measure, Status) stay inside the panel.

Runs once per browser (browser_name param, see conftest.py). A missing browser, driver or selenium
skips that case; nothing here reaches beyond 127.0.0.1 (the stub core, extension pages).
"""

from __future__ import annotations

from typing import Any

import pytest

from browser.panel_page import deep_find, open_panel, panel_url, wait_for_signed_in_panel
from browser.shots import set_viewport
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import stub_core
from browser.waits import wait_until

PANEL_WIDTH = 390
WINDOW_HEIGHT = 800
WAIT_SECONDS = 10
# Gutter the buttons keep from the right edge of the viewport, in CSS px.
GUTTER_PX = 8
SETTINGS_TAB_SELECTOR = ".panel-head wa-button.open-settings"
# The Local model buttons live on the Models page, opened from its settings home button (settingsHome.tsx).
MODELS_BUTTON_SELECTOR = "section.settings-home wa-button.open-models"
LOCAL_MODEL_SELECTOR = "section.local-model"
# The three modelhost buttons sit directly under the Local model section (sidepanelLocalModel.ts).
LOCAL_MODEL_BUTTON_SELECTOR = "section.local-model > button.btn"
EXPECTED_BUTTON_LABELS = ["Start", "Measure", "Status"]
# A very wide font makes the labels overflow their button and the panel width at 390 px unless the buttons wrap.
WIDE_FONT_PX = 160
WIDE_FONT_JS = """
const style = document.createElement('style');
style.id = 'wide-font-probe';
style.textContent = `section.local-model > button.btn { font-size: ${arguments[0]}px; }`;
document.head.append(style);
"""
# Right edge of every Local model button and of its label text in CSS px, with the viewport width.
BUTTON_EDGES_JS = """
const out = [];
for (const el of document.querySelectorAll('section.local-model > button.btn')) {
  const box = el.getBoundingClientRect();
  const text = document.createRange();
  text.selectNodeContents(el);
  const ink = text.getBoundingClientRect();
  out.push({ label: el.textContent.trim(), top: box.top, right: Math.max(box.right, ink.right) });
}
return { width: window.innerWidth, buttons: out };
"""


def _open_settings(driver: Any, browser_name: str, base_url: str) -> None:
    """Sign the panel in against the stub core, open Settings and wait for the Local model section."""
    open_panel(driver, browser_name)
    seed_session(driver, base_url)
    grant_host_permission(driver, base_url)
    driver.get(panel_url(browser_name))
    wait_for_signed_in_panel(driver, WAIT_SECONDS)
    driver.find_element("css selector", SETTINGS_TAB_SELECTOR).click()
    wait_until(driver, WAIT_SECONDS, lambda d: deep_find(d, MODELS_BUTTON_SELECTOR) is not None)
    driver.find_element("css selector", MODELS_BUTTON_SELECTOR).click()
    wait_until(driver, WAIT_SECONDS, lambda d: deep_find(d, LOCAL_MODEL_SELECTOR) is not None)


def test_local_model_buttons_inside_viewport_at_390(browser_name: str, driver: Any) -> None:
    pytest.importorskip("selenium.webdriver.support.ui")
    set_viewport(driver, PANEL_WIDTH, WINDOW_HEIGHT)
    with stub_core({}) as base_url:
        _open_settings(driver, browser_name, base_url)
        driver.execute_script(WIDE_FONT_JS, WIDE_FONT_PX)
        measured = driver.execute_script(BUTTON_EDGES_JS)
    labels = [button["label"] for button in measured["buttons"]]
    assert labels == EXPECTED_BUTTON_LABELS, f"Local model buttons: {labels}"
    limit = measured["width"] - GUTTER_PX
    crowded = [button for button in measured["buttons"] if button["right"] > limit]
    assert crowded == [], f"Local model buttons past the right gutter ({limit} px): {crowded}"
    rows = {button["top"] for button in measured["buttons"]}
    assert len(rows) > 1, f"Local model buttons do not wrap onto a second row at {PANEL_WIDTH} px"
