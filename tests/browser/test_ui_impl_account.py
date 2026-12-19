"""Browser proof of the account and settings edges of the side panel against a stub core.

Offline: the link probe marks a stopped server down, so Scan page, Quiz me and Generate course are
disabled and each tab shows a plain reason. Sign-out: the Settings page clears the session and the
panel shows the sign-in form. Courses sort: the sort control reorders two courses. Sites remove: a
site leaves the auto-scan list.

Runs once per browser (browser_name param, see conftest.py); nothing here reaches beyond 127.0.0.1,
and the stub core is stopped at the end of each test.
"""

from __future__ import annotations

from typing import Any

import pytest

from browser.panel_page import PANEL_WAIT_SECONDS, open_panel, panel_url
from browser.signed_in import SESSION_KEY, grant_host_permission, seed_session
from browser.stub_core import stub_core
from browser.waits import wait_until

HEALTH_PATH = "/v1/health/deep"
HEALTH_OK = {"status": "ok", "checks": {}}
# A deep health that is not "ok": the link probe marks the server down.
HEALTH_DOWN = {"status": "down", "checks": {}}
# The Review tab reads the concept marks and the lesson check as it loads; it lists one row, or no
# Quiz me button shows.
REVIEW_ROUTES: dict[str, Any] = {
    "/concepts/marks": [
        {
            "concept_id": 7,
            "label": "Heat",
            "state": "known",
            "evidence": "",
            "created_at": "",
            "updated_at": "",
        }
    ],
    "/lesson-check": {
        "results": [
            {"concept_id": 7, "label": "Heat", "state": "known", "source": "", "evidence": ""}
        ]
    },
    "/v1/review/concepts": [
        {
            "concept_id": 7,
            "label": "Heat",
            "state": "known",
            "added_at": "",
            "last_viewed_at": None,
            "relevance": 0,
        }
    ],
}

TAB_SELECTOR = "nav.tabs wa-tab.tab-{name}"
SETTINGS_BUTTON_SELECTOR = ".panel-head wa-button.open-settings"
SCAN_BUTTON_SELECTOR = "section.scan-results button.scan-page"
SCAN_REASON_SELECTOR = "section.scan-results .scan-page-hint"
QUIZ_BUTTON_SELECTOR = "button.quiz"
REVIEW_REASON_SELECTOR = "p.server-down"
GENERATE_BUTTON_SELECTOR = "section.courses-tab .row > button.primary"
COURSES_REASON_SELECTOR = "section.courses-tab p.notice"

OPEN_CONNECTION_SELECTOR = "section.settings-home .open-connection"
SIGN_OUT_SELECTOR = "section.settings-connection .sign-out"
CONFIRM_SIGN_OUT_SELECTOR = ".confirm-sign-out"
SIGNIN_FORM_SELECTOR = "form.signin"

OPEN_SITES_SELECTOR = "section.settings-home .open-sites"
SITE_ROW_SELECTOR = "section.settings-sites li.site-row"
REMOVE_SITE_SELECTOR = "section.settings-sites li.site-row .remove-site"
# Storage key of the auto-scan origin list (extension/src/settingsStore.ts SETTINGS_KEYS.autoScanSites).
AUTO_SCAN_SITES_KEY = "kata.autoScanSites"
SITES = ["https://alpha.example", "https://beta.example"]

SORT_ORDER_SELECTOR = "section.courses-tab select.sort-order"
COURSE_TITLES_SCRIPT = (
    "return [...document.querySelectorAll('section.courses-tab ul.course-list li wa-card span:first-child')]"
    ".map((node) => node.textContent);"
)
# Served in this order; the tab sorts by name, direct.
COURSES = {
    "items": [
        {"id": 1, "title": "Zeta", "status": "ready", "version": 1, "concept_ids": []},
        {"id": 2, "title": "Alpha", "status": "ready", "version": 1, "concept_ids": []},
    ],
    "limit": 5,
    "total": 2,
}

SEED_STORAGE_SCRIPT = """
const done = arguments[arguments.length - 1];
chrome.storage.local.set({ [arguments[0]]: arguments[1] })
  .then(() => done({ ok: true }), (err) => done({ error: String(err) }));
"""
READ_STORAGE_SCRIPT = """
const done = arguments[arguments.length - 1];
chrome.storage.local.get(arguments[0]).then((items) => done(items[arguments[0]] ?? null));
"""
# Clicks the panel element `selector` and tells whether it exists.
CLICK_SCRIPT = """
const node = document.querySelector(arguments[0]);
if (!node) return false;
node.click();
return true;
"""
STATE_SCRIPT = (
    "const n = document.querySelector(arguments[0]);"
    "return n === null ? null : {disabled: n.disabled === true || n.hasAttribute('disabled'),"
    " text: n.textContent};"
)


def _present(selector: str) -> Any:
    return lambda d: d.execute_script(f"return !!document.querySelector('{selector}')")


def _click_when_present(driver: Any, selector: str) -> None:
    wait_until(driver, PANEL_WAIT_SECONDS, lambda d: d.execute_script(CLICK_SCRIPT, selector))


def _open_tab(driver: Any, name: str) -> None:
    _click_when_present(driver, TAB_SELECTOR.format(name=name))


def _is_disabled(selector: str) -> Any:
    def check(driver: Any) -> bool:
        state = driver.execute_script(STATE_SCRIPT, selector)
        return state is not None and state["disabled"]

    return check


def _is_enabled(selector: str) -> Any:
    def check(driver: Any) -> bool:
        state = driver.execute_script(STATE_SCRIPT, selector)
        return state is not None and not state["disabled"]

    return check


def _has_reason(selector: str) -> Any:
    def check(driver: Any) -> bool:
        state = driver.execute_script(STATE_SCRIPT, selector)
        return state is not None and state["text"].strip() != ""

    return check


def _sign_in(driver: Any, browser_name: str, base_url: str) -> None:
    """Seed the session, grant the stub origin and open the signed-in panel."""
    open_panel(driver, browser_name)
    seed_session(driver, base_url)
    grant_host_permission(driver, base_url)
    driver.get(panel_url(browser_name))
    wait_until(driver, PANEL_WAIT_SECONDS, _present("nav.tabs"))


def test_offline_probe_disables_server_actions_and_shows_the_reason(
    browser_name: str, driver: Any
) -> None:
    # The health route answers from `link`, so the test can make the probe fail while the stub still
    # serves the Review and Courses data that a tab needs.
    link: dict[str, Any] = {"health": HEALTH_OK}
    routes: dict[str, Any] = {
        HEALTH_PATH: lambda: link["health"],
        "/v1/courses": COURSES,
        **REVIEW_ROUTES,
    }
    with stub_core(routes) as base_url:
        _sign_in(driver, browser_name, base_url)
        wait_until(driver, PANEL_WAIT_SECONDS, _is_enabled(SCAN_BUTTON_SELECTOR))
        assert driver.execute_script(STATE_SCRIPT, SCAN_REASON_SELECTOR) is None
        # Opening Review and Courses needs the server, so load them now while it is up.
        _open_tab(driver, "courses")
        wait_until(driver, PANEL_WAIT_SECONDS, _is_enabled(GENERATE_BUTTON_SELECTOR))
        _open_tab(driver, "review")
        wait_until(driver, PANEL_WAIT_SECONDS, _is_enabled(QUIZ_BUTTON_SELECTOR))
        # Make the deep health fail, then reload the panel: its boot runs one link probe at once, so
        # the probe result is in place without waiting for the repeat timer.
        link["health"] = HEALTH_DOWN
        driver.refresh()
        wait_until(driver, PANEL_WAIT_SECONDS, _present("nav.tabs"))
        # The boot probe redraws the panel: wait for its result on the Scan tab before clicking other tabs.
        wait_until(driver, PANEL_WAIT_SECONDS, _is_disabled(SCAN_BUTTON_SELECTOR))
        wait_until(driver, PANEL_WAIT_SECONDS, _has_reason(SCAN_REASON_SELECTOR))
        _open_tab(driver, "review")
        wait_until(driver, PANEL_WAIT_SECONDS, _is_disabled(QUIZ_BUTTON_SELECTOR))
        wait_until(driver, PANEL_WAIT_SECONDS, _has_reason(REVIEW_REASON_SELECTOR))
        _open_tab(driver, "courses")
        wait_until(driver, PANEL_WAIT_SECONDS, _is_disabled(GENERATE_BUTTON_SELECTOR))
        wait_until(driver, PANEL_WAIT_SECONDS, _has_reason(COURSES_REASON_SELECTOR))


def test_sign_out_clears_the_session_and_shows_the_sign_in_form(
    browser_name: str, driver: Any
) -> None:
    with stub_core({HEALTH_PATH: HEALTH_OK}) as base_url:
        _sign_in(driver, browser_name, base_url)
        _click_when_present(driver, SETTINGS_BUTTON_SELECTOR)
        _click_when_present(driver, OPEN_CONNECTION_SELECTOR)
        _click_when_present(driver, SIGN_OUT_SELECTOR)
        _click_when_present(driver, CONFIRM_SIGN_OUT_SELECTOR)
        wait_until(driver, PANEL_WAIT_SECONDS, _present(SIGNIN_FORM_SELECTOR))
        assert driver.execute_async_script(READ_STORAGE_SCRIPT, SESSION_KEY) is None


def _course_titles(driver: Any) -> list[str]:
    return list(driver.execute_script(COURSE_TITLES_SCRIPT))


def test_courses_sort_control_reorders_the_courses(browser_name: str, driver: Any) -> None:
    select_support = pytest.importorskip("selenium.webdriver.support.select")
    routes: dict[str, Any] = {HEALTH_PATH: HEALTH_OK, "/v1/courses": COURSES}
    with stub_core(routes) as base_url:
        _sign_in(driver, browser_name, base_url)
        _open_tab(driver, "courses")
        wait_until(
            driver, PANEL_WAIT_SECONDS, lambda d: len(_course_titles(d)) == len(COURSES["items"])
        )
        assert _course_titles(driver) == ["Alpha", "Zeta"]
        wait_until(driver, PANEL_WAIT_SECONDS, _present(SORT_ORDER_SELECTOR))
        select_support.Select(driver.find_element("css selector", SORT_ORDER_SELECTOR)).select_by_value(
            "inverse"
        )
        wait_until(driver, PANEL_WAIT_SECONDS, lambda d: _course_titles(d) == ["Zeta", "Alpha"])


def _site_texts(driver: Any) -> list[str]:
    return list(
        driver.execute_script(
            "return [...document.querySelectorAll('section.settings-sites li.site-row .site')]"
            ".map((node) => node.textContent);"
        )
    )


def test_settings_sites_remove_drops_the_entry(browser_name: str, driver: Any) -> None:
    with stub_core({HEALTH_PATH: HEALTH_OK}) as base_url:
        _sign_in(driver, browser_name, base_url)
        reply = driver.execute_async_script(SEED_STORAGE_SCRIPT, AUTO_SCAN_SITES_KEY, SITES)
        assert reply == {"ok": True}, reply
        _click_when_present(driver, SETTINGS_BUTTON_SELECTOR)
        _click_when_present(driver, OPEN_SITES_SELECTOR)
        wait_until(driver, PANEL_WAIT_SECONDS, lambda d: _site_texts(d) == SITES)
        _click_when_present(driver, REMOVE_SITE_SELECTOR)
        wait_until(driver, PANEL_WAIT_SECONDS, lambda d: _site_texts(d) == SITES[1:])
        assert driver.execute_async_script(READ_STORAGE_SCRIPT, AUTO_SCAN_SITES_KEY) == SITES[1:]
