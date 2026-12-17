"""Prototype shots: the course-generate screen of the Courses tab, in both browsers.

Each setup opens the real built extension signed in against the stub core, drives the panel to one screen and
waits for an element only that screen has. The screens that the panel cannot reach are listed in UNREACHABLE with
the reason the caller chain was traced to. Names are inventory ids (shot_screens.json). Without KATA_BROWSER_SHOTS_DIR
the shoot call writes nothing. Nothing here reaches beyond 127.0.0.1 (the stub core and the extension pages).
"""

from __future__ import annotations

import json
from collections.abc import Callable
from typing import Any

import pytest

from browser.panel_page import panel_url
from tests.browser.proto_shots import assert_group_ids_covered, shoot_widths, signed_in_panel
from tests.browser.shots import load_shot_plan

PLAN = load_shot_plan()

# The five inventory screens this file covers.
GROUP_IDS: frozenset[str] = frozenset(
    {"list-detail", "list-edit", "list-delete", "course-generate", "course-regenerate"}
)

# Button text of the Courses tab (extension/src/ui/strings.ts TEXT_COURSES_TAB).
GENERATE_TEXT = "Generate course"

COURSES_TAB_SELECTOR = "nav.tabs wa-tab.tab-courses"
COURSES_SECTION_SELECTOR = "section.courses-tab"
COURSE_GENERATE_SELECTOR = "form.course-generate"

# A course list with no courses: the Courses tab still draws its generate button.
STUB_COURSES = {"items": [], "limit": 5, "total": 0}


def _present(selector: str) -> str:
    return f"return !!document.querySelector('{selector}')"


def _click(driver: Any, selector: str) -> None:
    driver.execute_script(f"document.querySelector('{selector}').click()")


def _click_text(driver: Any, selector: str, text: str) -> None:
    """Click the first element matching selector whose text is text (the text is json-quoted into the script)."""
    script = (
        f"const want = {_quoted(text)};"
        f"const hit = Array.from(document.querySelectorAll({_quoted(selector)}))"
        ".find((el) => el.textContent.trim() === want);"
        "if (!hit) throw new Error('no element with text ' + want);"
        "hit.click();"
    )
    driver.execute_script(script)


def _quoted(value: str) -> str:
    """A JS string literal for value (json strings are valid JS string literals)."""
    return json.dumps(value)


def _open_course_generate(driver: Any, wait: Any) -> None:
    """Show the Courses tab, then open the Generate course form."""
    _click(driver, COURSES_TAB_SELECTOR)
    wait.until(lambda d: d.execute_script(_present(COURSES_SECTION_SELECTOR)))
    _click_text(driver, f"{COURSES_SECTION_SELECTOR} button", GENERATE_TEXT)
    wait.until(lambda d: d.execute_script(_present(COURSE_GENERATE_SELECTOR)))


# Each reachable inventory screen: the function that drives the real panel to it.
SCREEN_SETUPS: dict[str, Callable[[Any, Any], None]] = {
    "course-generate": _open_course_generate,
}

# Screens the panel cannot show in this harness. Each reason names the missing route, handler or load.
UNREACHABLE: dict[str, str] = {
    "list-detail": (
        "no load on a warm panel: the Lists section gets its lists only at sign-in (sidepanelSignIn calls "
        "loadCourses, which also loads lists); boot, create, regenerate and delete load courses alone, so no "
        "Open list button exists unless the sign-in form ran first"
    ),
    "list-edit": (
        "no route: the list-detail screen is routed with only onBack (sidepanelCoursesView), so its Rename "
        "button has no handler that opens listEdit"
    ),
    "list-delete": (
        "no route: nothing in the sidepanel opens listDelete; list-detail gets no onDelete handler"
    ),
    "course-regenerate": (
        "no route: renderCourseDetail and renderCourseRegenerate are called only from the screens registry; "
        "no sidepanel state opens course-detail, so the Regenerate button is never drawn"
    ),
}


def test_group_ids_are_covered() -> None:
    assert_group_ids_covered(SCREEN_SETUPS, UNREACHABLE, GROUP_IDS)


@pytest.mark.parametrize("color_scheme", PLAN.schemes, indirect=True)
@pytest.mark.parametrize("screen", sorted(SCREEN_SETUPS))
def test_proto_lists_shot(browser_name: str, color_scheme: str, screen: str, driver: Any) -> None:
    routes: dict[str, Any] = {
        # The panel probes the server on open; an unanswered probe disables the server actions (Generate course).
        "/v1/health/deep": {"status": "ok", "checks": {}},
        "/v1/courses": STUB_COURSES,
    }
    with signed_in_panel(driver, browser_name, color_scheme, routes) as (_, wait, _):

        def prepare() -> None:
            driver.get(panel_url(browser_name))
            wait.until(lambda d: d.execute_script(_present("nav.tabs")))
            SCREEN_SETUPS[screen](driver, wait)

        results = shoot_widths(driver, screen, color_scheme, browser_name, prepare)
        assert len(results) == len(PLAN.sizes), (
            f"{screen}: {len(results)} shoots for {len(PLAN.sizes)} sizes"
        )
