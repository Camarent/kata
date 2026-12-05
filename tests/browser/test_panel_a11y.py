"""Browser a11y: keyboard order and focus indicators of the side panel sign-in view."""

from __future__ import annotations

from typing import Any

import pytest

from browser.panel_page import open_panel

# Expected Tab order from the page start: the form fields in DOM order (signin.tsx renderSignIn).
FOCUS_ORDER = [
    "wa-input[name=baseUrl]",
    "wa-button",
]
ACTIVE_MATCHES = "return document.activeElement.matches(arguments[0])"
IN_FORM = "return !!document.activeElement.closest('form.signin')"
# The ring of a Web Awesome control is drawn inside its shadow root: start at the innermost focused
# element and look at it and its ancestors up to the shadow root (the wrapper of an input draws it).
FOCUS_INDICATOR = """
let node = document.activeElement;
while (node.shadowRoot && node.shadowRoot.activeElement) node = node.shadowRoot.activeElement;
for (; node; node = node.parentElement) {
  const s = getComputedStyle(node);
  const outline = s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0;
  if (outline || s.boxShadow !== 'none') return true;
}
return false;
"""


def test_signin_tab_order_and_focus_indicator(browser_name: str, driver: Any) -> None:
    action_chains = pytest.importorskip("selenium.webdriver.common.action_chains")
    keys = pytest.importorskip("selenium.webdriver.common.keys")
    open_panel(driver, browser_name)
    driver.execute_script("document.activeElement.blur()")
    chain = action_chains.ActionChains(driver)
    for selector in FOCUS_ORDER:
        chain.send_keys(keys.Keys.TAB).perform()
        assert driver.execute_script(ACTIVE_MATCHES, selector), selector
        assert driver.execute_script(FOCUS_INDICATOR), f"no visible focus indicator on {selector}"
    chain.send_keys(keys.Keys.TAB).perform()
    assert not driver.execute_script(IN_FORM)
