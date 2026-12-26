"""Browser: the side panel after a finished scan renders dark when the colour scheme is dark.

The scan runs from the lesson tab as in test_shots_scan_quality; the panel tab gets the forced scheme
(Firefox: the launch pref, Chrome: CDP emulation on that tab). The effective background of the page body
is the first non-transparent background up the ancestor chain, or the canvas colour when none is set.
Its WCAG relative luminance must be below DARK_LUMINANCE_MAX.
"""

from __future__ import annotations

from typing import Any

import pytest

from browser.panel_page import force_scheme
from tests.browser.test_panel_contrast import _luminance, _parse_css_rgb
from tests.browser.stub_core import GRAPH_CLAIM_ANSWER
from tests.browser.test_shots_panel_scan import STUB_ROUTES_DONE, _scan_screen

# A background with relative luminance below this reads as dark (white is 1.0, black is 0.0).
DARK_LUMINANCE_MAX = 0.3
# Effective background of the body, with the canvas colour as the fallback (same rule as test_panel_contrast).
BODY_BACKGROUND = """
const probe = document.createElement('div');
probe.style.backgroundColor = 'Canvas';
document.body.append(probe);
const canvas = getComputedStyle(probe).backgroundColor;
probe.remove();
function alphaOf(css) {
  const parts = css.slice(css.indexOf('(') + 1, -1).split(',');
  return parts.length === 4 ? parseFloat(parts[3]) : 1;
}
for (let node = document.body; node; node = node.parentElement) {
  const bg = getComputedStyle(node).backgroundColor;
  if (alphaOf(bg) > 0) return { scheme: matchMedia('(prefers-color-scheme: dark)').matches, background: bg };
}
return { scheme: matchMedia('(prefers-color-scheme: dark)').matches, background: canvas };
"""


@pytest.mark.parametrize("color_scheme", ["dark"], indirect=True)
def test_panel_scan_done_background_is_dark(
    browser_name: str, color_scheme: str, driver: Any, page_server: str
) -> None:
    # Chrome emulation is per tab and new_tab_keeping_scheme copies the lesson tab's scheme: force it first.
    # Chrome emulation is per tab and new_tab_keeping_scheme copies the lesson tab's scheme: force it first.
    force_scheme(driver, browser_name, color_scheme)
    with _scan_screen(driver, browser_name, page_server, STUB_ROUTES_DONE, GRAPH_CLAIM_ANSWER):
        observed = driver.execute_script(BODY_BACKGROUND)
    assert observed["scheme"], f"{browser_name} did not force prefers-color-scheme: dark"
    luminance = _luminance(_parse_css_rgb(observed["background"]))
    assert luminance < DARK_LUMINANCE_MAX, (
        f"{browser_name} panel background {observed['background']} has luminance {luminance:.3f}"
    )
