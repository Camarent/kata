"""Steps shared by the float-card browser tests: wait for the pin, open the card from it, click an
element once it is present, read a deep-found element's rect, and assert a card's box sits inside
the window and off the pin. The float pin lives in the overlay shadow root, so its elements are
found and read through the deep helpers of browser.panel_page.
"""

from __future__ import annotations

from typing import Any

from browser.panel_page import deep_exists, deep_find

PIN_ROOT_SELECTOR = ".kata-float"
MASCOT_SELECTOR = ".kata-float .pinwrap .pinbtn"
CARD_SELECTOR = ".card-main"
SCAN_BUTTON_SELECTOR = ".card-main .scan"
RECT_SCRIPT = "const r = arguments[0].getBoundingClientRect();return {left: r.left, top: r.top, right: r.right, bottom: r.bottom};"
# The card's container is the positioned box the placement sets: the card root is its only child (placeCards).
CONTAINER_RECT_SCRIPT = (
    "const r = arguments[0].parentElement.getBoundingClientRect();"
    "return {left: r.left, top: r.top, right: r.right, bottom: r.bottom};"
)


def wait_for_pin(driver: Any, wait: Any, selector: str) -> None:
    wait.until(lambda d: deep_exists(d, selector))


def rect(driver: Any, selector: str) -> Any:
    # The float pin lives in the overlay shadow root, so its rect is read from the deep-found element.
    return driver.execute_script(RECT_SCRIPT, deep_find(driver, selector))


def click_when_present(driver: Any, selector: str) -> bool:
    """Click the deep-found element; False while it is not in the page yet."""
    element = deep_find(driver, selector)
    if element is None:
        return False
    element.click()
    return True


def open_card_from_pin(driver: Any, wait: Any) -> None:
    # The card is closed at first: the mascot opens the main card.
    wait.until(lambda d: click_when_present(d, MASCOT_SELECTOR))
    wait.until(lambda d: deep_exists(d, CARD_SELECTOR))


def start_scan_from_pin(driver: Any, wait: Any) -> None:
    # The card is closed at first: the mascot opens it, then its idle scan button starts the scan.
    wait.until(lambda d: click_when_present(d, MASCOT_SELECTOR))
    wait.until(lambda d: deep_exists(d, CARD_SELECTOR))
    wait.until(lambda d: click_when_present(d, SCAN_BUTTON_SELECTOR))


def _container_rect(driver: Any, selector: str) -> dict[str, float]:
    return driver.execute_script(CONTAINER_RECT_SCRIPT, deep_find(driver, selector))


def _fit_problem(driver: Any, selector: str, width: int, height: int) -> str | None:
    """Why the card's box is outside the window or on the pin; None when it is inside and off the pin."""
    card = _container_rect(driver, selector)
    pin = rect(driver, PIN_ROOT_SELECTOR)
    if card["left"] < 0 or card["top"] < 0 or card["right"] > width or card["bottom"] > height:
        return f"{selector} box {card} is outside the {width}x{height} window"
    off_pin = (
        card["right"] <= pin["left"]
        or card["left"] >= pin["right"]
        or card["bottom"] <= pin["top"]
        or card["top"] >= pin["bottom"]
    )
    return None if off_pin else f"{selector} box {card} overlaps the pin {pin}"


def assert_fits_window_off_pin(
    wait: Any, driver: Any, selector: str, width: int, height: int
) -> None:
    # The card grows after its question renders, and the placement follows on the next frame: wait for it to settle.
    from selenium.common.exceptions import TimeoutException

    try:
        wait.until(lambda d: _fit_problem(d, selector, width, height) is None)
    except TimeoutException:
        pass
    problem = _fit_problem(driver, selector, width, height)
    assert problem is None, problem
