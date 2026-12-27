"""Browser proof: the card's block-menu state buttons are one group of three, one pressed, at 390 px and desktop.

The built extension runs against the stub core: the one block of hover.html carries one concept, "kata",
in state "new". Hovering the scanned block opens the block menu; its state row (renderStateMenu, tag
button) must hold three state buttons in New, Learning, Known order with exactly one aria-pressed
"true" (New). The computed background and text colour of each state button is read at two window
widths; a state keeps the same colour at both widths. The panel leg opens the review tab, whose one row
draws the same group with the wa-button tag; at each width its three buttons keep the order, the one
pressed state, and the computed colours of the card's buttons per label.

Runs once per browser (browser_name param, see conftest.py); a missing browser, driver or selenium
skips that case, and nothing here reaches beyond 127.0.0.1.
"""

from __future__ import annotations

from typing import Any

from browser.panel_page import (
    deep_click,
    deep_click_collapsed_icon,
    deep_exists,
    deep_find,
    open_panel,
    panel_url,
)
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import stub_core

SAMPLE_PATH = "/hover.html"
WAIT_SECONDS = 10
PIN_BUTTON_SELECTOR = ".kata-float .pinbtn"
SCAN_BUTTON_SELECTOR = "button.scan"
HL_SELECTOR = "span.hl"
BLOCK_SELECTOR = "[data-kata-block]"
STATE_ROW_SELECTOR = ".kata-block-menu .state-menu"
STATE_BUTTON_SELECTOR = ".kata-block-menu .state-menu .state-button"
PANEL_TAB_SELECTOR = "nav.tabs wa-tab.tab-review"
PANEL_STATE_BUTTON_SELECTOR = ".review-row .review-menu .state-menu .state-button"
CONCEPT_ID = 7
CONCEPT_LABEL = "Kata"
BLOCK_IDS = [0]
STATE_ORDER = ["New", "Learning", "Known"]
# Window widths in CSS pixels: the side panel width and a desktop width.
WIDTHS = {"390 px": 390, "desktop": 1280}
WINDOW_HEIGHT = 900

# Collects every state button of the block menu, walking into open shadow roots (the overlay is one).
# Returns label, pressed flag, text colour and background colour per button, in document order.
STATE_BUTTONS_JS = """
const sel = arguments[0];
const found = [];
function walk(root) {
  root.querySelectorAll(sel).forEach((el) => found.push(el));
  root.querySelectorAll('*').forEach((el) => { if (el.shadowRoot) walk(el.shadowRoot); });
}
walk(document);
return found.map((el) => {
  const cs = getComputedStyle(el);
  return {
    label: el.getAttribute('aria-label'),
    pressed: el.getAttribute('aria-pressed'),
    color: cs.color,
    background: cs.backgroundColor,
  };
});
"""


def open_card(driver: Any, pin_selector: str) -> bool:
    """Click the collapsed pin icon, then report whether the card's Scan button is there."""
    deep_click_collapsed_icon(driver, pin_selector)
    return deep_exists(driver, SCAN_BUTTON_SELECTOR)


def _concept() -> dict[str, Any]:
    return {
        "word": "kata",
        "conceptId": CONCEPT_ID,
        "label": CONCEPT_LABEL,
        "definition": "a practised form",
        "state": "new",
        "candidates": [],
    }


def _stub_routes() -> dict[str, Any]:
    blocks = [{"blockId": block_id, "concepts": [_concept()]} for block_id in BLOCK_IDS]
    done = {"status": "done", "topic": {"id": 3, "category": "net", "label": "tcp"}, "known": False}
    # The concept calls use unprefixed paths and snake_case JSON, as in test_block_menu.py.
    # The panel's review tab reads the marks and the core's concept list; one concept gives one row.
    mark = {
        "concept_id": CONCEPT_ID,
        "label": CONCEPT_LABEL,
        "state": "new",
        "created_at": "",
        "updated_at": "",
        "evidence": "",
    }
    concept = {
        "concept_id": CONCEPT_ID,
        "label": CONCEPT_LABEL,
        "state": "new",
        "added_at": "",
        "last_viewed_at": None,
        "relevance": 0,
    }
    return {
        "/v1/health/deep": {"status": "ok", "checks": {}},
        "/concepts/marks": [mark],
        "/v1/review/concepts": [concept],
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


# The pressed New button: tint fill and solid text colour from tokens.ts, light or dark theme.
NEW_TINT_RGB = {"rgb(228, 231, 236)", "rgb(42, 48, 56)"}
NEW_SOLID_RGB = {"rgb(86, 96, 107)", "rgb(164, 173, 184)"}


def _assert_new_pressed_tokens(buttons: list[dict[str, Any]], where: str) -> None:
    pressed = next(b for b in buttons if b["pressed"] == "true")
    assert pressed["background"] in NEW_TINT_RGB, where
    assert pressed["color"] in NEW_SOLID_RGB, where


def _state_buttons(driver: Any, selector: str = STATE_BUTTON_SELECTOR) -> list[dict[str, Any]]:
    return list(driver.execute_script(STATE_BUTTONS_JS, selector))


def test_card_state_buttons_one_group_one_pressed_at_both_widths(
    browser_name: str, driver: Any, page_server: str
) -> None:
    # The driver fixture skips first when selenium is missing, so these imports are reached only with it.
    from selenium.webdriver.common.action_chains import ActionChains
    from selenium.webdriver.support.ui import WebDriverWait

    open_panel(driver, browser_name)
    with stub_core(_stub_routes(), []) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(f"{page_server}{SAMPLE_PATH}")
        wait = WebDriverWait(driver, WAIT_SECONDS)
        wait.until(lambda d: open_card(d, PIN_BUTTON_SELECTOR))
        wait.until(lambda d: deep_click(d, SCAN_BUTTON_SELECTOR))
        wait.until(
            lambda d: d.execute_script("return !!document.querySelector(arguments[0])", HL_SELECTOR)
        )

        block = deep_find(driver, BLOCK_SELECTOR)
        assert block is not None
        colours: dict[str, dict[str, tuple[str, str]]] = {}
        for width_name, width in WIDTHS.items():
            driver.set_window_size(width, WINDOW_HEIGHT)
            ActionChains(driver).move_to_element(block).perform()
            wait.until(lambda d: len(_state_buttons(d)) == len(STATE_ORDER))
            buttons = _state_buttons(driver)
            assert [b["label"] for b in buttons] == STATE_ORDER, width_name
            pressed = [b["label"] for b in buttons if b["pressed"] == "true"]
            assert pressed == ["New"], width_name
            _assert_new_pressed_tokens(buttons, width_name)
            colours[width_name] = {b["label"]: (b["color"], b["background"]) for b in buttons}

        # Equal computed colours per state at 390 px and at desktop width.
        assert colours["390 px"] == colours["desktop"]

        # The panel leg: its review row at each width, with the card's colour per label.
        driver.get(panel_url(browser_name))
        wait.until(
            lambda d: d.execute_script(
                "return !!document.querySelector(arguments[0])", PANEL_TAB_SELECTOR
            )
        )
        driver.execute_script("document.querySelector(arguments[0]).click()", PANEL_TAB_SELECTOR)
        for width_name, width in WIDTHS.items():
            driver.set_window_size(width, WINDOW_HEIGHT)
            wait.until(
                lambda d: len(_state_buttons(d, PANEL_STATE_BUTTON_SELECTOR)) == len(STATE_ORDER)
            )
            buttons = _state_buttons(driver, PANEL_STATE_BUTTON_SELECTOR)
            assert [b["label"] for b in buttons] == STATE_ORDER, width_name
            assert [b["label"] for b in buttons if b["pressed"] == "true"] == ["New"], width_name
            _assert_new_pressed_tokens(buttons, f"panel {width_name}")
            panel = {b["label"]: (b["color"], b["background"]) for b in buttons}
            assert panel == colours[width_name], width_name
