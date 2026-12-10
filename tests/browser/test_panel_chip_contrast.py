"""Browser a11y: WCAG 2.x contrast of the concept row state chip (wa-badge) in each scheme.

The scan-results screen is reached the same way as test_panel_scan_rows: the lesson tab is made active,
the Scan page button is clicked, and the stub core answers one concept in the state under test. For each
chip the visible part is the badge's shadow base part; its text colour and the effective background
behind it are read as computed CSS colours. Every state a row can show (new, learning, known) must reach
MIN_RATIO in both schemes.
"""

from __future__ import annotations

from typing import Any

import pytest

from browser.panel_page import PANEL_WAIT_SECONDS, force_scheme, open_panel, panel_url
from browser.signed_in import grant_host_permission, seed_session
from browser.stub_core import stub_core

# WCAG 2.x AA minimum contrast ratio for normal text (same bar as test_panel_contrast).
MIN_RATIO = 4.5
LESSON_PATH = "/lesson.html"
SCAN_BUTTON_SELECTOR = "section.scan-results button.scan-page"
ROW_LABEL_SELECTOR = "section.scan-results li.rrow span.nm"
CHIP_SELECTOR = "section.scan-results li.rrow wa-badge"
# Every state a concept row can show: the concept state the stub core returns.
CHIP_STATES = ("new", "learning", "known")
LABEL = "pan"
# Makes the lesson tab active (the background scans the active tab), then clicks the Scan page button.
ACTIVATE_LESSON_AND_SCAN = """
const done = arguments[arguments.length - 1];
const lessonPath = arguments[0];
const scanSelector = arguments[1];
(async () => {
  const tabs = await chrome.tabs.query({});
  const lesson = tabs.find((tab) => tab.url && tab.url.endsWith(lessonPath));
  if (!lesson) throw new Error("lesson tab not found");
  await chrome.tabs.update(lesson.id, { active: true });
  document.querySelector(scanSelector).click();
  return true;
})().then(() => done({ ok: true }), (err) => done({ error: String(err) }));
"""
# Per chip: the computed text colour of its visible base part and the effective background behind it.
CHIP_COLOURS = """
const selector = arguments[0];
// The canvas colour of the current scheme: the background of an element with no painted ancestor.
const probe = document.createElement('div');
probe.style.backgroundColor = 'Canvas';
document.body.append(probe);
const canvas = getComputedStyle(probe).backgroundColor;
probe.remove();
function alphaOf(css) {
  const parts = css.slice(css.indexOf('(') + 1, -1).split(',');
  return parts.length === 4 ? parseFloat(parts[3]) : 1;
}
// The first non-transparent background from the visible part up through the host and its ancestors.
function effectiveBackground(el) {
  for (let node = el; node; node = node.parentElement || (node.getRootNode().host ?? null)) {
    const bg = getComputedStyle(node).backgroundColor;
    if (alphaOf(bg) > 0) return bg;
  }
  return canvas;
}
return [...document.querySelectorAll(selector)].map((host) => {
  const base = host.shadowRoot && host.shadowRoot.querySelector('[part~="base"]');
  const el = base || host;
  return { text: getComputedStyle(el).color, background: effectiveBackground(el) };
});
"""


def _channel(value: float) -> float:
    """sRGB channel 0-255 to linear light, per WCAG 2.x."""
    srgb = value / 255
    return srgb / 12.92 if srgb <= 0.03928 else ((srgb + 0.055) / 1.055) ** 2.4


def _luminance(rgb: tuple[float, float, float]) -> float:
    red, green, blue = (_channel(c) for c in rgb)
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue


def _contrast(css_text: str, css_background: str) -> float:
    """WCAG 2.x ratio of two computed 'rgb(...)' or 'rgba(...)' colour strings."""

    def rgb(css: str) -> tuple[float, float, float]:
        parts = [float(part) for part in css[css.index("(") + 1 : -1].split(",")]
        return parts[0], parts[1], parts[2]

    lighter, darker = sorted(
        (_luminance(rgb(css_text)), _luminance(rgb(css_background))), reverse=True
    )
    return (lighter + 0.05) / (darker + 0.05)


def _stub_routes(state: str) -> dict[str, Any]:
    concept = {
        "word": LABEL,
        "conceptId": 7,
        "label": LABEL,
        "definition": "a cooking pan",
        "state": state,
        "candidates": [],
    }
    return {
        "/scan/classification": {
            "area_id": 1,
            "topic_id": 1,
            "area": "cooking",
            "topic": LABEL,
            "candidates": [],
        },
        "/jobs": {"id": 1},
        "/jobs/1": {
            "status": "done",
            "output": {"blocks": [{"blockId": 0, "concepts": [concept]}]},
        },
    }


def _chip_failures(
    browser_name: str, driver: Any, page_server: str, color_scheme: str, state: str
) -> list[str]:
    """Runs the scan with one concept in state and returns the chips whose contrast is under MIN_RATIO."""
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    driver.get(f"{page_server}{LESSON_PATH}")
    driver.switch_to.new_window("tab")
    force_scheme(driver, browser_name, color_scheme)
    open_panel(driver, browser_name)
    with stub_core(_stub_routes(state)) as base_url:
        seed_session(driver, base_url)
        grant_host_permission(driver, base_url)
        driver.get(panel_url(browser_name))
        wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
        wait.until(
            lambda d: d.execute_script(f"return !!document.querySelector('{SCAN_BUTTON_SELECTOR}')")
        )
        reply = driver.execute_async_script(
            ACTIVATE_LESSON_AND_SCAN, LESSON_PATH, SCAN_BUTTON_SELECTOR
        )
        assert not (isinstance(reply, dict) and "error" in reply), reply
        wait.until(
            lambda d: d.execute_script(
                "return [...document.querySelectorAll(arguments[0])].some((n) => n.textContent === arguments[1]);",
                ROW_LABEL_SELECTOR,
                LABEL,
            )
        )
        chips = driver.execute_script(CHIP_COLOURS, CHIP_SELECTOR)
    assert chips, f"no chip shown for state {state}"
    failures: list[str] = []
    for chip in chips:
        ratio = _contrast(chip["text"], chip["background"])
        if ratio < MIN_RATIO:
            failures.append(f"{state}: {chip['text']} on {chip['background']} = {ratio:.2f}")
    return failures


@pytest.mark.parametrize("chip_state", CHIP_STATES)
@pytest.mark.parametrize("color_scheme", ["light"], indirect=True)
def test_state_chip_contrast_light(
    browser_name: str, color_scheme: str, chip_state: str, driver: Any, page_server: str
) -> None:
    assert not _chip_failures(browser_name, driver, page_server, color_scheme, chip_state)


@pytest.mark.parametrize("chip_state", CHIP_STATES)
@pytest.mark.parametrize("color_scheme", ["dark"], indirect=True)
def test_state_chip_contrast_dark(
    browser_name: str, color_scheme: str, chip_state: str, driver: Any, page_server: str
) -> None:
    assert not _chip_failures(browser_name, driver, page_server, color_scheme, chip_state)
