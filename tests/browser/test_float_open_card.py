"""Float open state: the pill click shows the main card with its text (item 2, F8b).

The built content.js runs on float.html as in test_float_open_panel.py: the collapsed pin icon
(`.kata-float[data-screen='pin-collapsed'] .pinhandle .pinbtn`, ui/card/pinView.tsx) opens the main
card (`.card-main`, ui/card/cardMain.tsx). The card must be visible, carry its title text, and be wider
than the pill it opened from. Runs once per browser (browser_name param, see conftest.py); nothing here
reaches beyond 127.0.0.1.
"""

from __future__ import annotations

from typing import Any

from browser.panel_page import deep_click, deep_exists, deep_find

FLOAT_PATH = "/float.html"
PIN_EXPANDED_SELECTOR = ".kata-float[data-screen='pin']"
PIN_COLLAPSED_SELECTOR = ".kata-float[data-screen='pin-collapsed']"
PILL_ICON_SELECTOR = f"{PIN_COLLAPSED_SELECTOR} .pinhandle .pinbtn"
COLLAPSE_SELECTOR = ".kata-float .pinwrap .x"
CARD_SELECTOR = ".card-main"
CARD_HEADING_SELECTOR = ".card-main .card-title"
WAIT_SECONDS = 10
VIEWPORT = (1280, 800)


def test_open_state_renders_card_text(browser_name: str, driver: Any, page_server: str) -> None:
    # Imported here: the driver fixture skips first when selenium is missing.
    from selenium.webdriver.support.ui import WebDriverWait

    driver.set_window_size(*VIEWPORT)
    driver.get(f"{page_server}{FLOAT_PATH}")
    wait = WebDriverWait(driver, WAIT_SECONDS)
    wait.until(lambda d: deep_exists(d, PIN_EXPANDED_SELECTOR))
    # The float starts expanded: collapse it so the pill icon opens the card.
    assert deep_click(driver, COLLAPSE_SELECTOR), f"collapse control not found: {COLLAPSE_SELECTOR}"
    wait.until(lambda d: deep_exists(d, PIN_COLLAPSED_SELECTOR))
    pill_icon = deep_find(driver, PILL_ICON_SELECTOR)
    assert pill_icon is not None, f"pill icon not found: {PILL_ICON_SELECTOR}"
    pill_width = driver.execute_script(
        "return arguments[0].getBoundingClientRect().width", pill_icon
    )
    pill_icon.click()
    wait.until(lambda d: deep_exists(d, CARD_SELECTOR))

    heading = deep_find(driver, CARD_HEADING_SELECTOR)
    assert heading is not None, f"card heading not found: {CARD_HEADING_SELECTOR}"
    heading_text = driver.execute_script("return arguments[0].textContent.trim()", heading)
    assert heading_text, "card heading has no text after the pill click"
    card = deep_find(driver, CARD_SELECTOR)
    assert card is not None, f"card not found: {CARD_SELECTOR}"
    card_width = driver.execute_script("return arguments[0].getBoundingClientRect().width", card)
    assert card_width > pill_width, (
        f"card is not wider than the pill: card {card_width}px, pill {pill_width}px"
    )
    heading_height = driver.execute_script(
        "return arguments[0].getBoundingClientRect().height", heading
    )
    assert heading_height > 0, "card heading is laid out with no height"
