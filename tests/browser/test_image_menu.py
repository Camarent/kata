"""Browser proof: hovering a page image shows its pin, and hovering the pin opens the image menu.

The built content.js runs on sample.html (no stub core, no harness bundle). Hovering the image
(`#pic`) shows the image pin (`.kata-image-pin`, overlayImageMenu.ts attachImageMenu); hovering the pin opens the
image menu (ui/overlay/imageMenu.tsx) with its heading. Runs once per browser (browser_name param, see
conftest.py); a missing browser, driver or selenium skips that case, and nothing here reaches beyond
127.0.0.1.
"""

from __future__ import annotations

from typing import Any

from browser.panel_page import deep_find

SAMPLE_PATH = "/sample.html"
IMAGE_SELECTOR = "#pic"
PIN_SELECTOR = ".kata-image-pin"
MENU_SELECTOR = ".kata-image-pin-menu"
MENU_HEADER_SELECTOR = ".kata-image-pin-menu h2"
# TEXT_IMAGE_PIN_MENU[3] in extension/src/ui/strings.ts (the menu heading).
MENU_HEADER_TEXT = "Concepts in this image"
MENU_STATUS_SELECTOR = ".kata-image-pin-menu .menu-status"
# IMAGE_PIN_PENDING_COPY.notRead in extension/src/ui/strings.ts (the empty-state line of an image menu).
MENU_STATUS_TEXT = "Concepts are not read from images yet."
# REVIEW_TEXT.noConcepts in extension/src/ui/strings.ts: the block menu's empty line, never shown on an image.
BLOCK_EMPTY_TEXT = "No concepts yet. Scan a page first."
WAIT_SECONDS = 10
EXISTS_SCRIPT = "return !!document.querySelector(arguments[0])"


def test_image_pin_opens_image_menu_on_hover(driver: Any, page_server: str) -> None:
    # The driver fixture skips first when selenium is missing, so these imports are reached only with it.
    from selenium.webdriver.common.action_chains import ActionChains
    from selenium.webdriver.support.ui import WebDriverWait

    driver.get(f"{page_server}{SAMPLE_PATH}")
    wait = WebDriverWait(driver, WAIT_SECONDS)
    wait.until(lambda d: d.execute_script(EXISTS_SCRIPT, IMAGE_SELECTOR))

    # Hovering the image shows its pin; hovering the pin opens the menu under the image. Geckodriver's
    # synthesized pointer can end on the pin itself, so the menu may already be open when the pin is
    # first seen: accept either order.
    # The pin and the menu live in the overlay shadow root, so they are found with deep_find.
    image = driver.find_element("css selector", IMAGE_SELECTOR)
    ActionChains(driver).move_to_element(image).perform()
    wait.until(lambda d: deep_find(d, PIN_SELECTOR) or deep_find(d, MENU_SELECTOR))
    pin = deep_find(driver, PIN_SELECTOR)
    if pin is not None:
        ActionChains(driver).move_to_element(pin).perform()
    wait.until(lambda d: deep_find(d, MENU_SELECTOR))
    header = deep_find(driver, MENU_HEADER_SELECTOR)
    assert header is not None
    assert header.text == MENU_HEADER_TEXT
    # The image menu says images are not read yet, and never shows the block menu's empty line.
    status = deep_find(driver, MENU_STATUS_SELECTOR)
    assert status is not None
    assert status.text == MENU_STATUS_TEXT
    assert status.text != BLOCK_EMPTY_TEXT
