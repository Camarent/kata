"""End-to-end browser proof: the Allowed sources page lists, removes, requests and trusts hosts.

The panel is signed in against the stub core through signed_in_panel, the fixture test_known_gaps_e2e.py
uses. The stub answers the quiz source routes from a list this test owns, so a remove, a request and a trust
change what the next GET returns. Runs once per browser (browser_name param, see conftest.py); nothing here
reaches beyond 127.0.0.1.
"""

from __future__ import annotations

import json
from typing import Any

from browser.panel_page import panel_url
from browser.stub_core import NO_CONTENT
from tests.browser.proto_shots import signed_in_panel

SOURCES_PATH = "/quiz/sources"
SOURCE_POST = f"POST {SOURCES_PATH}"
TRUSTED_ROWS = [
    {"id": 1, "host": "docs.example.test", "tier": 1, "status": "trusted"},
    {"id": 2, "host": "wiki.example.test", "tier": 2, "status": "trusted"},
]
PENDING_ID = 3
UNKNOWN_HOST = "unknown-host.example.test"
UNKNOWN_URL = f"https://{UNKNOWN_HOST}/notes"
ROWS_SELECTOR = "section.settings-allowlist ul.allowlist-trusted li.allowlist-row"
PENDING_SELECTOR = "section.settings-allowlist section.allowlist-pending li.allowlist-row"


def _click(driver: Any, selector: str) -> None:
    driver.execute_script(f"document.querySelector('{selector}').click()")


def _count(driver: Any, selector: str) -> int:
    return int(driver.execute_script(f"return document.querySelectorAll('{selector}').length"))


def _text(driver: Any, selector: str) -> str:
    return driver.execute_script(f"return document.querySelector('{selector}').textContent")


def _present(driver: Any, selector: str) -> bool:
    return bool(driver.execute_script(f"return !!document.querySelector('{selector}')"))


def _waiter(wait: Any, driver: Any, selector: str) -> None:
    wait.until(lambda _: _present(driver, selector))


def _open_allowlist(driver: Any, wait: Any, browser_name: str) -> None:
    """Load the panel, open Settings, then the Allowed sources page (its list is fetched on open)."""
    driver.get(panel_url(browser_name))
    _waiter(wait, driver, "nav.tabs")
    _waiter(wait, driver, ".panel-head wa-button.open-settings")
    _click(driver, ".panel-head wa-button.open-settings")
    _waiter(wait, driver, "section.settings-home wa-button.open-allowlist")
    _click(driver, "section.settings-home wa-button.open-allowlist")
    _waiter(wait, driver, "section.settings-allowlist")


def _post_unknown_source(driver: Any, base_url: str) -> int:
    """Send a source request for an unknown https host from the panel page; return the HTTP status."""
    body = json.dumps({"url": UNKNOWN_URL})
    return int(
        driver.execute_async_script(
            "const done = arguments[arguments.length - 1];"
            "fetch(arguments[0], {method: 'POST', headers: {'content-type': 'application/json'},"
            " body: arguments[1]}).then((res) => done(res.status), () => done(0));",
            f"{base_url}{SOURCES_PATH}",
            body,
        )
    )


def test_allowed_sources_remove_request_and_trust(browser_name: str, driver: Any) -> None:
    rows = [dict(row) for row in TRUSTED_ROWS]
    inbox: list[list[str]] = []
    routes = _sources_routes(rows, inbox)
    with signed_in_panel(driver, browser_name, "light", routes) as (base_url, wait, received):
        inbox.append(received)
        _open_allowlist(driver, wait, browser_name)
        wait.until(lambda _: _count(driver, ROWS_SELECTOR) == len(TRUSTED_ROWS))
        assert TRUSTED_ROWS[0]["host"] in _text(driver, ROWS_SELECTOR)

        _click(driver, f"{ROWS_SELECTOR} wa-button.remove-domain")
        wait.until(lambda _: _count(driver, ROWS_SELECTOR) == len(TRUSTED_ROWS) - 1)
        assert TRUSTED_ROWS[0]["host"] not in _text(driver, "section.settings-allowlist")

        assert _post_unknown_source(driver, base_url) == 200
        wait.until(lambda _: SOURCE_POST in received)
        _open_allowlist(driver, wait, browser_name)
        _waiter(wait, driver, PENDING_SELECTOR)
        assert UNKNOWN_HOST in _text(driver, PENDING_SELECTOR)

        _click(driver, f"{PENDING_SELECTOR} wa-button.trust-domain")
        wait.until(lambda _: _count(driver, ROWS_SELECTOR) == len(TRUSTED_ROWS))
        assert UNKNOWN_HOST in _text(driver, "section.settings-allowlist ul.allowlist-trusted")
        assert not _present(driver, PENDING_SELECTOR)
    assert received.count(SOURCE_POST) == 1, received


def _sources_routes(rows: list[dict[str, Any]], inbox: list[list[str]]) -> dict[str, Any]:
    """The stub routes of the source list: a list that answers from `rows`.

    The reply of GET and POST on SOURCES_PATH is the same callable, so it reads the last request the stub
    logged (inbox[0] is the stub's received list, filled after the stub starts): a POST there is the source
    request, which adds the unknown host as a pending row.
    """
    routes: dict[str, Any] = {}

    def list_reply() -> list[dict[str, Any]]:
        received = inbox[0] if inbox else []
        if (
            received
            and received[-1] == SOURCE_POST
            and not any(row["id"] == PENDING_ID for row in rows)
        ):
            rows.append({"id": PENDING_ID, "host": UNKNOWN_HOST, "tier": 2, "status": "pending"})
        return [dict(row) for row in rows]

    def remove_row(row_id: int) -> Any:
        rows[:] = [row for row in rows if row["id"] != row_id]
        return NO_CONTENT

    def trust_row(row_id: int) -> Any:
        for row in rows:
            if row["id"] == row_id:
                row["status"] = "trusted"
        return NO_CONTENT

    routes[SOURCES_PATH] = list_reply
    for row_id in (TRUSTED_ROWS[0]["id"], TRUSTED_ROWS[1]["id"], PENDING_ID):
        routes[f"{SOURCES_PATH}/{row_id}/revoke"] = lambda row_id=row_id: remove_row(row_id)
        routes[f"{SOURCES_PATH}/{row_id}/trust"] = lambda row_id=row_id: trust_row(row_id)
    return routes
