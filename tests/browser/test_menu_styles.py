"""Browser proof: the block menu, the collapsed pin and the word menu draw their styles on the page.

The built extension runs against the stub core on hover.html (see hover_flow.py). The word menu carries a
300 character definition and a 200+ character source URL (the page URL, kept whole): both wrap inside the
box and are not cut. The block menu and the image menu have a background, and the collapsed pin handle has
one too. Nothing here reaches beyond 127.0.0.1.
"""

from __future__ import annotations

from typing import Any

from browser.hover_flow import SAMPLE_PATH, WAIT_SECONDS, scan_and_hover, stub_routes
from browser.panel_page import deep_exists, deep_find, open_panel
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import stub_core

BLOCK_SELECTOR = "[data-kata-block]"
BLOCK_MENU_SELECTOR = ".kata-block-menu"
PINHANDLE_SELECTOR = ".pinhandle"
IMAGE_SELECTOR = "#pic"
IMAGE_PIN_SELECTOR = ".kata-image-pin"
IMAGE_MENU_SELECTOR = ".kata-image-pin-menu"
# A viewport point left of the block (body margin): outside every block and menu of hover.html.
OFF_BLOCK_POINT = (2, 400)
LONG_DEFINITION = ("practised form " * 21).strip()
# The scan stores the page URL as the concept source (conceptScan.ts), so a long query makes the source URL long.
LONG_PAGE_QUERY = "?source=" + "segment-" * 25
TRANSPARENT = ("", "transparent", "rgba(0, 0, 0, 0)")
ADD_IMAGE_SCRIPT = """
const img = document.createElement("img");
img.id = "pic";
img.src = "data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==";
img.style.width = "200px";
img.style.height = "120px";
document.querySelector("main").prepend(img);
"""


def _computed(driver: Any, element: Any, prop: str) -> str:
    return driver.execute_script(
        "return getComputedStyle(arguments[0]).getPropertyValue(arguments[1])", element, prop
    )


def _word_menu_metrics(driver: Any, menu: Any) -> dict[str, Any]:
    return driver.execute_script(
        """
        const el = arguments[0];
        const def = el.querySelector('.definition');
        return {
          menuScroll: el.scrollWidth,
          menuClient: el.clientWidth,
          textLength: def ? def.textContent.length : 0,
          defWhiteSpace: def ? getComputedStyle(def).whiteSpace : '',
          defScroll: def ? def.scrollWidth : -1,
          defClient: def ? def.clientWidth : -1,
        };
        """,
        menu,
    )


def _refs_metrics(driver: Any, menu: Any) -> dict[str, Any]:
    return driver.execute_script(
        """
        const refs = arguments[0].querySelector('.concept-tooltip-refs');
        return {
          refsScroll: refs ? refs.scrollWidth : -1,
          refsClient: refs ? refs.clientWidth : -1,
          refsText: refs ? refs.textContent : '',
        };
        """,
        menu,
    )


def test_block_menu_pin_and_word_menu_draw_their_styles(
    browser_name: str, driver: Any, page_server: str
) -> None:
    # The driver fixture skips first when selenium is missing, so these imports are reached only with it.
    from selenium.webdriver.common.action_chains import ActionChains
    from selenium.webdriver.support.ui import WebDriverWait

    open_panel(driver, browser_name)
    received: list[str] = []
    routes = stub_routes()
    concept = routes["/jobs/1"]["output"]["blocks"][0]["concepts"][0]
    concept["definition"] = LONG_DEFINITION
    with stub_core(routes, received) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(f"{page_server}{SAMPLE_PATH}{LONG_PAGE_QUERY}")
        word_menu = scan_and_hover(driver)

        metrics = _word_menu_metrics(driver, word_menu)
        assert metrics["textLength"] >= 300
        assert metrics["defWhiteSpace"] == "normal"
        assert metrics["defScroll"] <= metrics["defClient"], metrics
        assert metrics["menuScroll"] <= metrics["menuClient"], metrics

        refs = _refs_metrics(driver, word_menu)
        assert len(refs["refsText"]) >= 200, refs
        assert refs["refsScroll"] <= refs["refsClient"], refs

        pin_handle = deep_find(driver, PINHANDLE_SELECTOR)
        assert pin_handle is not None
        assert _computed(driver, pin_handle, "background-color") not in TRANSPARENT

        block = deep_find(driver, BLOCK_SELECTOR)
        assert block is not None
        ActionChains(driver).move_to_element(block).perform()
        WebDriverWait(driver, WAIT_SECONDS).until(lambda d: deep_exists(d, BLOCK_MENU_SELECTOR))
        block_menu = deep_find(driver, BLOCK_MENU_SELECTOR)
        assert block_menu is not None
        assert _computed(driver, block_menu, "background-color") not in TRANSPARENT

        # The open block menu would cover the added image: leave the block first, on the body margin.
        leave = ActionChains(driver)
        leave.w3c_actions.pointer_action.move_to_location(*OFF_BLOCK_POINT)
        leave.perform()
        WebDriverWait(driver, WAIT_SECONDS).until_not(lambda d: deep_exists(d, BLOCK_MENU_SELECTOR))

        # hover.html has no image: add one (a 1x1 GIF scaled to 200x120); attachImageMenus watches new images.
        driver.execute_script(ADD_IMAGE_SCRIPT)
        # Hovering the page image shows its pin; hovering the pin opens the image menu (imageMenu.tsx).
        image = driver.find_element("css selector", IMAGE_SELECTOR)
        ActionChains(driver).move_to_element(image).perform()
        WebDriverWait(driver, WAIT_SECONDS).until(lambda d: deep_find(d, IMAGE_PIN_SELECTOR))
        image_pin = deep_find(driver, IMAGE_PIN_SELECTOR)
        assert image_pin is not None
        ActionChains(driver).move_to_element(image_pin).perform()
        WebDriverWait(driver, WAIT_SECONDS).until(lambda d: deep_exists(d, IMAGE_MENU_SELECTOR))
        image_menu = deep_find(driver, IMAGE_MENU_SELECTOR)
        assert image_menu is not None
        assert _computed(driver, image_menu, "background-color") not in TRANSPARENT
