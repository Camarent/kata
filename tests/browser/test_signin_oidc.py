"""Browser proof: point-to-point OIDC sign-in against a real core and a fake identity provider.

The panel signs in through the built extension: the core URL is entered, the settings are fetched
from the core, the worker opens the authorize URL (answered by the fake IdP, see oidc_harness.py), the
code is exchanged with PKCE, the first authenticated core call returns 200, an expired token is
refreshed, and sign-out clears the tokens. Everything stays on 127.0.0.1.

Chrome only: the sign-in runs in the background worker, which a test reaches over CDP to answer
chrome.identity. geckodriver has no equivalent, so this module runs in Chrome only.
"""

from __future__ import annotations

import os
from collections.abc import Iterator
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest
from support.fake_idp import CLIENT_ID, FakeIdp

from browser import oidc_harness
from browser.oidc_harness import (
    authorize_urls,
    install_identity_stub,
    send_panel_message,
    storage_get,
    storage_set,
)
from browser.panel_page import PANEL_INPUT_SELECTOR, PANEL_WAIT_SECONDS, open_panel
from browser.signed_in import OIDC_KEY, SESSION_KEY, grant_host_permission

# Re-exported so pytest registers the harness fixtures for this module.
cfg = oidc_harness.cfg
db = oidc_harness.db
fake_idp = oidc_harness.fake_idp
oidc_core = oidc_harness.oidc_core

TABS_SELECTOR = "nav.tabs"
SIGNIN_FORM_SELECTOR = "form.signin"
SUBMIT_SELECTOR = "form.signin wa-button"
COURSES_ROUTE = "/v1/courses"
HTTP_OK = 200
# An expiry in the past (epoch ms): the stored token reads as expired, so the next call refreshes it.
EXPIRED_AT_MS = 1
EXAMPLE_CONFIG = Path(__file__).resolve().parents[2] / "config" / "kata.example.toml"
# Same values as `scripts/dev/pg.sh env` (the shared dev Postgres, trust auth); used only when unset.
DEV_DB_ENV = {
    "KATA_CONFIG": str(EXAMPLE_CONFIG),
    "KATA_DATABASE_PORT": "54329",
    "KATA_DATABASE_PASSWORD": "unused-with-trust-auth",
}


@pytest.fixture(scope="session", autouse=True)
def _dev_db_env() -> Iterator[None]:
    """Fill the database env the core reads (KATA_CONFIG, port, password) when unset, as test_match_question does."""
    with pytest.MonkeyPatch.context() as mp:
        for name, value in DEV_DB_ENV.items():
            if not os.environ.get(name):
                mp.setenv(name, value)
        yield


@pytest.fixture
def browser_name() -> str:
    """Chrome only: overrides the parametrized fixture of conftest.py (see the module docstring)."""
    return "chrome"


def _core_status(core: str, token: str) -> int:
    return httpx.get(
        f"{core}{COURSES_ROUTE}", headers={"Authorization": f"Bearer {token}"}
    ).status_code


@pytest.mark.core
def test_oidc_sign_in_refresh_and_sign_out(
    browser_name: str, driver: Any, fake_idp: FakeIdp, oidc_core: str
) -> None:
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
    open_panel(driver, browser_name)
    grant_host_permission(driver, oidc_core)
    install_identity_stub(driver, fake_idp.issuer)

    # Step 1: the core URL is entered and submitted.
    # wa-input is not editable itself: the typed text goes to the real <input> in its shadow root.
    host = driver.find_element("css selector", PANEL_INPUT_SELECTOR)
    server = host.shadow_root.find_element("css selector", "input")
    server.clear()
    server.send_keys(oidc_core)
    driver.find_element("css selector", SUBMIT_SELECTOR).click()
    wait.until(lambda d: d.execute_script(f"return !!document.querySelector('{TABS_SELECTOR}')"))
    assert driver.find_elements("css selector", SIGNIN_FORM_SELECTOR) == []

    # Step 2: the settings came from the core: the stored tokens carry its issuer and client id.
    tokens = storage_get(driver, OIDC_KEY)
    assert tokens["issuer"] == fake_idp.issuer
    assert tokens["clientId"] == CLIENT_ID
    assert storage_get(driver, SESSION_KEY) == {"baseUrl": oidc_core}

    # Step 3: one authorize request, with PKCE S256 and the redirect the extension asked for.
    urls = authorize_urls(driver)
    assert len(urls) == 1
    parts = urlsplit(urls[0])
    query = {key: values[0] for key, values in parse_qs(parts.query).items()}
    assert f"{parts.scheme}://{parts.netloc}" == fake_idp.issuer
    assert query["code_challenge_method"] == "S256"
    assert query["code_challenge"]
    assert query["client_id"] == CLIENT_ID
    assert query["response_type"] == "code"

    # Step 4: the code was exchanged (the fake IdP checks the PKCE verifier): real tokens are stored.
    assert tokens["accessToken"].count(".") == 2
    assert tokens["refreshToken"]

    # Step 5: the first authenticated core call returns 200 with the issued access token.
    assert _core_status(oidc_core, tokens["accessToken"]) == HTTP_OK

    # Step 6: refresh after expiry. The stored token is made to read as expired; the next call from the
    # panel goes through the background, which refreshes it with the refresh token first.
    storage_set(driver, OIDC_KEY, {**tokens, "expiresAt": EXPIRED_AT_MS})
    reply = send_panel_message(driver, {"type": "panel:courses"})
    assert reply["ok"] is True, reply
    refreshed = storage_get(driver, OIDC_KEY)
    assert refreshed["refreshToken"] != tokens["refreshToken"]
    assert refreshed["expiresAt"] > EXPIRED_AT_MS
    assert _core_status(oidc_core, refreshed["accessToken"]) == HTTP_OK

    # Step 7: sign-out clears the tokens and the session.
    assert send_panel_message(driver, {"type": "panel:disconnect"})["ok"] is True
    assert storage_get(driver, OIDC_KEY) is None
    assert storage_get(driver, SESSION_KEY) is None
