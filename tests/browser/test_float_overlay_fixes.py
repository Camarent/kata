"""Floating pin: the spot holds across collapse and expand, and an opened card shows on screen.

The built content.js runs on float.html (no stub core, no harness bundle), as in
test_float_real_input.py. The pin root is `.kata-float`; the collapsed icon is the `.pinbtn` that
is visible while the pin is collapsed; the main card is `.card-main` inside the card host.
"""

from __future__ import annotations

from typing import Any

from browser.panel_page import deep_click, deep_exists, deep_find, deep_find_all, open_panel
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import stub_core

FLOAT_PATH = "/float.html"
PIN_ROOT_SELECTOR = ".kata-float"
PIN_EXPANDED_SELECTOR = ".kata-float[data-screen='pin']"
PIN_COLLAPSED_SELECTOR = ".kata-float[data-screen='pin-collapsed']"
COLLAPSE_SELECTOR = ".kata-float .pinwrap .x"
COLLAPSED_ICON_SELECTOR = f"{PIN_COLLAPSED_SELECTOR} .pinhandle .pinbtn"
CARD_SELECTOR = ".card-main"
# The wiggle rule of the new mascot (extension/src/ui/cardCss.ts): an alert icon swings unless reduced motion.
ALERT_ICON_SELECTOR = ".kata-float .pinwrap .pinbtn"
ALERT_CLASS = "alert"
WIGGLE_SVG_SCRIPT = "return getComputedStyle(arguments[0].querySelector('svg')).animationName;"
ADD_ALERT_SCRIPT = "arguments[0].classList.add(arguments[1]);"
# Reads the sheets of the pin's shadow root and reports whether a reduced-motion media rule stops the alert wiggle.
REDUCED_MOTION_RULE_SCRIPT = """
const root = arguments[0].getRootNode();
const sheets = [...(root.adoptedStyleSheets || []), ...Array.from(root.querySelectorAll('style')).map((s) => s.sheet)];
const rules = (sheet) => { try { return Array.from(sheet.cssRules); } catch (err) { return []; } };
const byRules = sheets.some((sheet) => rules(sheet).some((rule) =>
  rule.cssText.includes('prefers-reduced-motion') && rule.cssText.includes('.pinbtn.alert svg') &&
  /animation:\\s*none/.test(rule.cssText)));
if (byRules) return true;
// Firefox holds the shadow stylesheet in a <style> element whose cssRules the page cannot read
// (SecurityError); the rule text itself is readable, so match the media rule in it.
const text = Array.from(root.querySelectorAll('style')).map((s) => s.textContent || '').join('\\n');
const flat = text.replace(/\\/\\*.*?\\*\\//g, '').replace(/\\s+/g, ' ');
return /@media[^{]*prefers-reduced-motion[^{]*\\{[^}]*\\.pinbtn\\.alert svg[^}]*animation:\\s*none/.test(flat);
"""
WIGGLE_ANIMATION_NAME = "wiggle"
CDP_REDUCED_MOTION = {"features": [{"name": "prefers-reduced-motion", "value": "reduce"}]}
CDP_NO_EMULATION = {"features": []}
VISIBLE_BUTTON_SCRIPT = """
const visible = [...arguments[0].querySelectorAll('.pinbtn')].find((b) => b.offsetWidth > 0);
const r = visible.getBoundingClientRect();
return {left: r.left, top: r.top};
"""
CARD_RECT_SCRIPT = "const r = arguments[0].getBoundingClientRect();return {left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height};"
VIEWPORT_SCRIPT = "return [window.innerWidth, window.innerHeight];"
WAIT_SECONDS = 10
VIEWPORT = (1280, 800)
# Pixels of slack for the visible button's top-left between the two screens.
SPOT_TOLERANCE_PX = 2
# The quiz pin test runs on the lesson page: an h1 block with its paragraph right under it.
SAMPLE_PATH = "/lesson.html"
PIN_BUTTON_SELECTOR = ".kata-float .pinbtn"
SCAN_BUTTON_SELECTOR = "button.scan"
HL_SELECTOR = "span.hl"
QUIZ_PIN_SELECTOR = ".kata-quiz-pin"
PARAGRAPH_SELECTOR = "main p"
EXISTS_SCRIPT = "return !!document.querySelector(arguments[0])"
RECT_OF_ARG_SCRIPT = "const r = arguments[0].getBoundingClientRect(); return {left: r.left, top: r.top, right: r.right, bottom: r.bottom};"
PARAGRAPH_RECT_SCRIPT = f"const r = document.querySelector('{PARAGRAPH_SELECTOR}').getBoundingClientRect(); return {{left: r.left, top: r.top, right: r.right, bottom: r.bottom}};"
CONCEPT_ID = 7
# The core answers the chunk index as the block id; hover.html's one paragraph is chunk 0.
BLOCK_IDS = [0]


def _visible_button(driver: Any) -> dict[str, float]:
    return driver.execute_script(VISIBLE_BUTTON_SCRIPT, deep_find(driver, PIN_ROOT_SELECTOR))


# mountPin sets the pin's inline position only after its storage read resolves; that same tick is when
# mountFloatingUi attaches the collapsed icon's card-open listener. Until then the pin can still move
# and a click on the collapsed icon is lost, so "positioned and laid out" is the observable ready state.
PIN_SETTLED_SCRIPT = "return arguments[0].style.left !== '' && arguments[0].offsetWidth > 0;"


def _pin_settled(driver: Any) -> bool:
    root = deep_find(driver, PIN_ROOT_SELECTOR)
    return root is not None and bool(driver.execute_script(PIN_SETTLED_SCRIPT, root))


def _rect_inside_viewport(driver: Any, rect: dict[str, float]) -> bool:
    inner_width, inner_height = driver.execute_script(VIEWPORT_SCRIPT)
    return (
        rect["left"] >= 0
        and rect["top"] >= 0
        and rect["right"] <= inner_width
        and rect["bottom"] <= inner_height
    )


def test_pin_keeps_spot_and_card_opens(driver: Any, page_server: str) -> None:
    # Imported here: the driver fixture skips first when selenium is missing.
    from selenium.webdriver.support.ui import WebDriverWait

    driver.set_window_size(*VIEWPORT)
    driver.get(f"{page_server}{FLOAT_PATH}")
    wait = WebDriverWait(driver, WAIT_SECONDS)
    wait.until(lambda d: deep_exists(d, PIN_EXPANDED_SELECTOR))
    wait.until(
        lambda d: _rect_inside_viewport(
            d, driver.execute_script(CARD_RECT_SCRIPT, deep_find(d, PIN_ROOT_SELECTOR))
        )
    )
    # Wait for the pin's final spot before reading it: the position is applied only once the mount's
    # storage read resolves, and an earlier read can be overtaken by that placement under load.
    wait.until(_pin_settled)

    expanded_spot = _visible_button(driver)

    # Script click, not a coordinate click: the handler is attached from the first draw and the element
    # is stable once settled, so one click lands; the wait observes the collapsed screen.
    assert deep_click(driver, COLLAPSE_SELECTOR), f"collapse control not found: {COLLAPSE_SELECTOR}"
    wait.until(lambda d: deep_exists(d, PIN_COLLAPSED_SELECTOR))
    collapsed_spot = _visible_button(driver)
    assert abs(collapsed_spot["left"] - expanded_spot["left"]) <= SPOT_TOLERANCE_PX, (
        f"collapsed icon moved horizontally: {expanded_spot} -> {collapsed_spot}"
    )
    assert abs(collapsed_spot["top"] - expanded_spot["top"]) <= SPOT_TOLERANCE_PX, (
        f"collapsed icon moved vertically: {expanded_spot} -> {collapsed_spot}"
    )

    # The collapsed icon opens the main card: the card exists, has text and sits inside the viewport.
    # The icon sits in .pinhandle; the expanded mascot is also a .pinbtn but lives in .pinwrap.
    # Pointer click (selenium click), not a script click: a real click proves the icon is hit-testable,
    # so an overlay intercepting it would fail here. The settled wait above guarantees the card-open
    # listener is attached, so one click opens the card.
    collapsed_icon = deep_find(driver, COLLAPSED_ICON_SELECTOR)
    assert collapsed_icon is not None, f"collapsed icon not found: {COLLAPSED_ICON_SELECTOR}"
    collapsed_icon.click()
    wait.until(lambda d: deep_exists(d, CARD_SELECTOR))
    card = deep_find(driver, CARD_SELECTOR)
    assert (card.text or "").strip(), "opened card has no text"
    card_rect = driver.execute_script(CARD_RECT_SCRIPT, card)
    assert card_rect["width"] > 0 and card_rect["height"] > 0, (
        f"opened card has no size: {card_rect}"
    )
    assert _rect_inside_viewport(driver, card_rect), (
        f"opened card is outside the viewport: {card_rect}"
    )
    assert deep_find_all(driver, CARD_SELECTOR), "no card element after open"


def _rects_intersect(a: dict[str, float], b: dict[str, float]) -> bool:
    return (
        a["left"] < b["right"]
        and b["left"] < a["right"]
        and a["top"] < b["bottom"]
        and b["top"] < a["bottom"]
    )


def _open_card(driver: Any) -> bool:
    """Click the collapsed pin icon (not the expanded mascot in .pinwrap), then report the card's Scan button."""
    for button in deep_find_all(driver, PIN_BUTTON_SELECTOR):
        if driver.execute_script("return !arguments[0].closest('.pinwrap')", button):
            driver.execute_script("arguments[0].click()", button)
            break
    return deep_exists(driver, SCAN_BUTTON_SELECTOR)


def _click(driver: Any, css: str) -> bool:
    button = deep_find(driver, css)
    if button is None:
        return False
    driver.execute_script("arguments[0].click()", button)
    return True


def _stub_routes() -> dict[str, Any]:
    concept = {
        "word": "Lesson",
        "conceptId": CONCEPT_ID,
        "label": "Lesson",
        "definition": "a teaching unit",
        "state": "new",
        "candidates": [],
    }
    # The section quiz pin needs two new concepts (QUIZ_PIN_MIN_NEW_CONCEPTS), so the block has two.
    second = {
        "word": "sentence",
        "conceptId": CONCEPT_ID + 1,
        "label": "Sentence",
        "definition": "a line of words",
        "state": "new",
        "candidates": [],
    }
    blocks = [{"blockId": block_id, "concepts": [concept, second]} for block_id in BLOCK_IDS]
    done = {"status": "done", "topic": {"id": 3, "category": "net", "label": "tcp"}, "known": False}
    # The unprefixed paths and the snake_case JSON match the core routes (see test_quiz_pin.py).
    return {
        "/scan/classification": {
            "area_id": 2,
            "topic_id": 3,
            "area": "net",
            "topic": "tcp",
            "candidates": [],
        },
        "/jobs": {"id": 1},
        "/jobs/1": {**done, "output": {"blocks": blocks}},
    }


def test_quiz_pin_does_not_cover_page_text(
    browser_name: str, driver: Any, page_server: str
) -> None:
    # Imported here: the driver fixture skips first when selenium is missing.
    from selenium.webdriver.support.ui import WebDriverWait

    # The extension APIs exist only on an extension page: open the panel first, then seed the session.
    open_panel(driver, browser_name)
    received: list[str] = []
    with stub_core(_stub_routes(), received) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(f"{page_server}{SAMPLE_PATH}")
        wait = WebDriverWait(driver, WAIT_SECONDS)
        wait.until(lambda d: _open_card(d))
        wait.until(lambda d: _click(d, SCAN_BUTTON_SELECTOR))
        wait.until(lambda d: d.execute_script(EXISTS_SCRIPT, HL_SELECTOR))
        wait.until(lambda d: deep_find(d, QUIZ_PIN_SELECTOR))

        quiz_pin = driver.execute_script(RECT_OF_ARG_SCRIPT, deep_find(driver, QUIZ_PIN_SELECTOR))
        paragraph = driver.execute_script(PARAGRAPH_RECT_SCRIPT)
        assert quiz_pin["right"] > quiz_pin["left"] and quiz_pin["bottom"] > quiz_pin["top"], (
            f"quiz pin has no size: {quiz_pin}"
        )
        assert not _rects_intersect(quiz_pin, paragraph), (
            f"quiz pin {quiz_pin} covers page text {paragraph}"
        )


def test_alert_wiggle_stops_under_reduced_motion(
    browser_name: str, driver: Any, page_server: str
) -> None:
    # Imported here: the driver fixture skips first when selenium is missing.
    from selenium.webdriver.support.ui import WebDriverWait

    driver.set_window_size(*VIEWPORT)
    driver.get(f"{page_server}{FLOAT_PATH}")
    wait = WebDriverWait(driver, WAIT_SECONDS)
    wait.until(lambda d: deep_exists(d, PIN_EXPANDED_SELECTOR))
    wait.until(_pin_settled)
    icon = deep_find(driver, ALERT_ICON_SELECTOR)
    assert icon is not None, f"mascot not found: {ALERT_ICON_SELECTOR}"
    # The alert class is what the new-concepts count sets; forced here so the wiggle rule applies.
    driver.execute_script(ADD_ALERT_SCRIPT, icon, ALERT_CLASS)
    if browser_name == "chrome":
        # Chrome emulates reduced motion over CDP: the alert icon's animation name must read none.
        assert driver.execute_script(WIGGLE_SVG_SCRIPT, icon) == WIGGLE_ANIMATION_NAME, (
            "no wiggle without emulation"
        )
        driver.execute_cdp_cmd("Emulation.setEmulatedMedia", CDP_REDUCED_MOTION)
        try:
            name = driver.execute_script(WIGGLE_SVG_SCRIPT, icon)
        finally:
            driver.execute_cdp_cmd("Emulation.setEmulatedMedia", CDP_NO_EMULATION)
        assert name == "none", f"alert wiggle still animates under reduced motion: {name}"
    else:
        # Firefox has no emulation through the driver: the reduced-motion media rule must be in the shadow sheet.
        assert driver.execute_script(REDUCED_MOTION_RULE_SCRIPT, icon), (
            "no reduced-motion rule stops the alert wiggle in the shadow stylesheet"
        )
