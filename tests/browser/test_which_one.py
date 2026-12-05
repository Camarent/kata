"""Browser proof: the hover menu's "Not this meaning" opens the "Which one?" list and a pick reassigns.

The word "kata" has two candidate meanings besides its own concept (7). The hover menu lists its
"Not this meaning" button; the button opens the list with both candidate labels; picking one sends
the choice and then the reassign request to the stub core. Runs once per browser (browser_name param,
see conftest.py); a missing browser, driver or selenium skips that case, and nothing here reaches
beyond 127.0.0.1.
"""

from __future__ import annotations

from typing import Any

from browser.panel_page import deep_click, deep_exists, deep_find, deep_find_all, open_panel
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import stub_core
from browser.test_hover_menu import (
    BLOCK_IDS,
    HL_SELECTOR,
    MENU_SELECTOR,
    PIN_BUTTON_SELECTOR,
    SAMPLE_PATH,
    SCAN_BUTTON_SELECTOR,
    WAIT_SECONDS,
    open_card,
)

NOT_THIS_MEANING_SELECTOR = ".hl-hover-menu .not-this-meaning"
WHICH_ONE_SELECTOR = ".hl-which-one"
CANDIDATE_SELECTOR = ".hl-which-one .candidate"
CANDIDATES = [{"conceptId": 8, "label": "Form"}, {"conceptId": 9, "label": "Exercise"}]
PICKED = CANDIDATES[0]
CHOOSE_PATH = "/scan/choice"
REASSIGN_PATH = "/scan/reassign"
CANDIDATE_SELECTOR = ".hl-which-one .candidate"


def _click_candidate(driver: Any, label: str) -> bool:
    """Click the candidate button with this label in the overlay shadow root; False when there is none."""
    for button in deep_find_all(driver, CANDIDATE_SELECTOR):
        if driver.execute_script("return arguments[0].textContent", button) == label:
            driver.execute_script("arguments[0].click()", button)
            return True
    return False


def _concept() -> dict[str, Any]:
    return {
        "word": "kata",
        "conceptId": 7,
        "label": "Kata",
        "definition": "a practised form",
        "state": "new",
        "candidates": CANDIDATES,
    }


def _stub_routes() -> dict[str, Any]:
    blocks = [{"blockId": block_id, "concepts": [_concept()]} for block_id in BLOCK_IDS]
    done = {"status": "done", "topic": {"id": 3, "category": "net", "label": "tcp"}, "known": False}
    # The concept calls use unprefixed paths (coreClientConcepts.ts, coreClient.ts enqueue/jobStatus).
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
        CHOOSE_PATH: {"ok": True},
        REASSIGN_PATH: {"ok": True},
    }


def test_which_one_lists_candidates_and_reassigns(
    browser_name: str, driver: Any, page_server: str
) -> None:
    # The driver fixture skips first when selenium is missing, so these imports are reached only with it.
    from selenium.webdriver.common.action_chains import ActionChains
    from selenium.webdriver.support.ui import WebDriverWait

    open_panel(driver, browser_name)
    received: list[str] = []
    with stub_core(_stub_routes(), received) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(f"{page_server}{SAMPLE_PATH}")
        wait = WebDriverWait(driver, WAIT_SECONDS)
        wait.until(lambda d: open_card(d, PIN_BUTTON_SELECTOR))
        wait.until(lambda d: deep_click(d, SCAN_BUTTON_SELECTOR))
        wait.until(
            lambda d: d.execute_script("return !!document.querySelector(arguments[0])", HL_SELECTOR)
        )

        word = deep_find(driver, HL_SELECTOR)
        assert word is not None
        ActionChains(driver).move_to_element(word).perform()
        # The menu and the which-one list live in the overlay shadow root, so they are found piercing it.
        wait.until(lambda d: deep_exists(d, MENU_SELECTOR))
        wait.until(lambda d: deep_click(d, NOT_THIS_MEANING_SELECTOR))

        wait.until(lambda d: deep_exists(d, WHICH_ONE_SELECTOR))
        which_one = deep_find(driver, WHICH_ONE_SELECTOR)
        assert which_one is not None
        list_text = driver.execute_script("return arguments[0].textContent", which_one)
        for candidate in CANDIDATES:
            assert candidate["label"] in list_text

        wait.until(lambda d: _click_candidate(d, PICKED["label"]))
        wait.until(lambda _driver: any(line.endswith(REASSIGN_PATH) for line in received))
        assert f"POST {CHOOSE_PATH}" in received
        assert f"POST {REASSIGN_PATH}" in received
