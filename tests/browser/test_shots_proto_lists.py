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
from tests.browser.proto_seed import CONCEPT_BY_ID, COURSE_TITLE, COURSE_VERSION
from tests.browser.proto_shots import assert_group_ids_covered, shoot_widths, signed_in_panel
from tests.browser.shots import load_shot_plan

PLAN = load_shot_plan()

# The five inventory screens this file covers.
GROUP_IDS: frozenset[str] = frozenset(
    {"list-detail", "list-edit", "list-delete", "course-generate", "course-regenerate"}
)

# Button text of the Courses tab (extension/src/ui/strings.ts TEXT_COURSES_TAB).
GENERATE_TEXT = "Generate course"

# Goals tab holds the courses; the Library tab holds the lists (extension/src/ui/panel/TabBar.tsx TABS).
COURSES_TAB_SELECTOR = "nav.tabs wa-tab.tab-tracks"
LIBRARY_TAB_SELECTOR = "nav.tabs wa-tab.tab-review"
COURSES_SECTION_SELECTOR = "section.courses-tab"
LISTS_SECTION_SELECTOR = "section.lists-section"
LISTS_TAB_SELECTOR = "section.lists-tab"
COURSE_GENERATE_SELECTOR = "form.course-generate"

# A course list with no courses: the Courses tab still draws its generate button.
STUB_COURSES = {"items": [], "limit": 5, "total": 0}

# Lists: one named list with two items (the list-detail rows; the list name is its open button).
LIST_ID = 3
LIST_NAME = "Week 1"
STUB_LISTS = [{"id": LIST_ID, "name": LIST_NAME, "item_count": 2}]
STUB_ITEMS = {
    "items": [
        {"concept_id": 1, "label": "Vectors", "topic_label": "Algebra"},
        {"concept_id": 2, "label": "Matrices", "topic_label": "Algebra"},
    ]
}

# One ready course row (the course-detail preview opens from it) and its regenerate preview.
COURSE_ID = 4
STUB_COURSE_ROWS = {
    "items": [
        {
            "id": COURSE_ID,
            "title": COURSE_TITLE,
            "status": "ready",
            "version": COURSE_VERSION,
            "concept_ids": [],
        }
    ],
    "limit": 5,
    "total": 1,
}
COURSE_PREVIEW = {
    "carried": [{"id": 11, "label": CONCEPT_BY_ID["seq"].label, "state": "known", "mastery": 0.6}],
    "added": [],
    "dropped": [],
}

# Button text of the Courses tab New list button and of the course detail Regenerate button.
NEW_LIST_TEXT = "New list"
REGENERATE_TEXT = "Regenerate"

LIST_TITLE_SELECTOR = "section.lists-section button.list-title"
LIST_DETAIL_SELECTOR = "section.list-detail"
LIST_DETAIL_DELETE_SELECTOR = "section.list-detail wa-button.delete"
LIST_EDIT_SELECTOR = "section.list-edit"
LIST_DELETE_SELECTOR = "section.list-delete"
COURSE_ROW_SELECTOR = f"{COURSES_SECTION_SELECTOR} li button"
COURSE_DETAIL_SELECTOR = "section.course-detail"
COURSE_REGENERATE_SELECTOR = "form.course-regenerate"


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


def _open_courses_tab(driver: Any, wait: Any) -> None:
    """Show the Courses tab and wait for its section."""
    _click(driver, COURSES_TAB_SELECTOR)
    wait.until(lambda d: d.execute_script(_present(COURSES_SECTION_SELECTOR)))


def _open_library_tab(driver: Any, wait: Any) -> None:
    """Show the Library tab and wait for its lists section."""
    _click(driver, LIBRARY_TAB_SELECTOR)
    wait.until(lambda d: d.execute_script(_present(LISTS_SECTION_SELECTOR)))


def _open_list_detail(driver: Any, wait: Any) -> None:
    """Library tab, the list name opens the list detail screen."""
    _open_library_tab(driver, wait)
    wait.until(lambda d: d.execute_script(_present(LIST_TITLE_SELECTOR)))
    _click(driver, LIST_TITLE_SELECTOR)
    wait.until(lambda d: d.execute_script(_present(LIST_DETAIL_SELECTOR)))


def _open_list_edit(driver: Any, wait: Any) -> None:
    """Library tab, the New list button opens the list edit form."""
    _open_library_tab(driver, wait)
    _click_text(driver, f"{LISTS_TAB_SELECTOR} button", NEW_LIST_TEXT)
    wait.until(lambda d: d.execute_script(_present(LIST_EDIT_SELECTOR)))


def _open_list_delete(driver: Any, wait: Any) -> None:
    """List detail Delete button opens the delete screen."""
    _open_list_detail(driver, wait)
    _click(driver, LIST_DETAIL_DELETE_SELECTOR)
    wait.until(lambda d: d.execute_script(_present(LIST_DELETE_SELECTOR)))


def _open_course_regenerate(driver: Any, wait: Any) -> None:
    """Courses tab, the course row opens the preview, its Regenerate button opens the regenerate form."""
    _open_courses_tab(driver, wait)
    wait.until(lambda d: d.execute_script(_present(COURSE_ROW_SELECTOR)))
    _click(driver, COURSE_ROW_SELECTOR)
    wait.until(lambda d: d.execute_script(_present(COURSE_DETAIL_SELECTOR)))
    _click_text(driver, f"{COURSE_DETAIL_SELECTOR} button", REGENERATE_TEXT)
    wait.until(lambda d: d.execute_script(_present(COURSE_REGENERATE_SELECTOR)))


# Each reachable inventory screen: the function that drives the real panel to it.
SCREEN_SETUPS: dict[str, Callable[[Any, Any], None]] = {
    "course-generate": _open_course_generate,
    "list-detail": _open_list_detail,
    "list-edit": _open_list_edit,
    "list-delete": _open_list_delete,
    "course-regenerate": _open_course_regenerate,
}

# Routes each screen needs on top of the signed-in defaults (the lists and the course preview it opens).
LIST_ROUTES: dict[str, Any] = {
    "/v1/lists": STUB_LISTS,
    f"/v1/lists/{LIST_ID}/items": STUB_ITEMS,
}
COURSE_REGENERATE_ROUTES: dict[str, Any] = {
    "/v1/courses": STUB_COURSE_ROWS,
    f"/v1/courses/{COURSE_ID}/regenerate-preview": COURSE_PREVIEW,
}
SCREEN_ROUTES: dict[str, dict[str, Any]] = {
    "list-detail": LIST_ROUTES,
    "list-edit": LIST_ROUTES,
    "list-delete": LIST_ROUTES,
    "course-regenerate": COURSE_REGENERATE_ROUTES,
}

# Screens the panel cannot show in this harness. Each reason names the missing route, handler or load.
UNREACHABLE: dict[str, str] = {}


def test_group_ids_are_covered() -> None:
    assert_group_ids_covered(SCREEN_SETUPS, UNREACHABLE, GROUP_IDS)


@pytest.mark.parametrize("color_scheme", PLAN.schemes, indirect=True)
@pytest.mark.parametrize("screen", sorted(SCREEN_SETUPS))
def test_proto_lists_shot(browser_name: str, color_scheme: str, screen: str, driver: Any) -> None:
    routes: dict[str, Any] = {
        # The panel probes the server on open; an unanswered probe disables the server actions (Generate course).
        "/v1/health/deep": {"status": "ok", "checks": {}},
        "/v1/courses": STUB_COURSES,
        # The Library tab's load starts with GET /concepts/marks; a 404 there fails the whole review load and the tab
        # never switches. The review rows come from /v1/review/concepts, empty here: the lists are the screen under test.
        "/concepts/marks": [],
        "/v1/review/concepts": [],
    }
    routes.update(SCREEN_ROUTES.get(screen, {}))
    with signed_in_panel(driver, browser_name, color_scheme, routes) as (_, wait, _):

        def prepare() -> None:
            driver.get(panel_url(browser_name))
            wait.until(lambda d: d.execute_script(_present("nav.tabs")))
            SCREEN_SETUPS[screen](driver, wait)

        results = shoot_widths(driver, screen, color_scheme, browser_name, prepare)
        assert len(results) == len(PLAN.sizes), (
            f"{screen}: {len(results)} shoots for {len(PLAN.sizes)} sizes"
        )
