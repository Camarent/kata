"""Browser proof: an open match question shows in the side panel and accept applies it; a merge shows its quote and model and Undo restores the concept.

The panel signs in through the built extension against a real core (oidc_harness.py): the core URL is
entered, the worker answers chrome.identity from the fake IdP, and the panel loads the match routes of
that core. The seeded rows live in the scratch database of the test, which the db fixture drops at
teardown. No route is mocked. Chrome only: the sign-in runs in the background worker, reached over CDP.
"""

from __future__ import annotations

import os
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from kata_core.graph.concepts import upsert_concept, upsert_topic_path
from kata_core.graph.merges import merge
from support.fake_idp import FakeIdp
from support.scratch_db import ScratchDatabase

from browser import oidc_harness
from browser.oidc_harness import install_identity_stub
from browser.panel_page import PANEL_INPUT_SELECTOR, PANEL_WAIT_SECONDS, deep_find_all, open_panel
from browser.signed_in import grant_host_permission

# Re-exported so pytest registers the harness fixtures for this module.
cfg = oidc_harness.cfg
db = oidc_harness.db
fake_idp = oidc_harness.fake_idp
oidc_core = oidc_harness.oidc_core

SUBMIT_SELECTOR = "form.signin wa-button"
TABS_SELECTOR = "nav.tabs"
SCAN_TAB_SELECTOR = "nav.tabs wa-tab.tab-scan"
TRACKS_TAB_SELECTOR = "nav.tabs wa-tab.tab-tracks"
QUESTION_SELECTOR = ".match-question"
QUESTION_TEXT_SELECTOR = ".match-question-text"
MERGE_MODEL_SELECTOR = ".merge-model"
ACCEPT_LABEL = "Same concept"
UNDO_LABEL = "Undo merge"
MODEL = "m1"
PROMPT = "p1"
QUESTION_QUOTE = "Mitosis is cell division."
OTHER_QUOTE = "Division is mitosis."
# The accepted question's own row: the other seeded question stays open and keeps its row.
QUESTION_QUOTE_XPATH = (
    f"//p[contains(@class, 'match-question-text')][contains(., '{QUESTION_QUOTE}')]"
)
MERGE_QUOTE = "Cell division is mitosis."
MERGE_MODEL = "model-merge"
EXAMPLE_CONFIG = Path(__file__).resolve().parents[2] / "config" / "kata.example.toml"
# Same values as `scripts/dev/pg.sh env` (the shared dev Postgres, trust auth); used only when unset.
DEV_DB_ENV = {
    "KATA_CONFIG": str(EXAMPLE_CONFIG),
    "KATA_DATABASE_PORT": "54329",
    "KATA_DATABASE_PASSWORD": "unused-with-trust-auth",
}


@pytest.fixture(scope="session", autouse=True)
def _dev_db_env() -> Iterator[None]:
    """Fill the database env the real core reads (KATA_CONFIG, port, password) when unset, as worker tests do."""
    with pytest.MonkeyPatch.context() as mp:
        for name, value in DEV_DB_ENV.items():
            if not os.environ.get(name):
                mp.setenv(name, value)
        yield


def _button_xpath(label: str) -> str:
    return f".//*[self::button or self::wa-button][normalize-space()='{label}']"


def _merge_row_xpath(quote: str) -> str:
    return f"//div[contains(@class, 'merge-reason')][.//p[normalize-space()='{quote}']]"


def _seed_question(conn: Any, from_id: int, to_id: int, quote: str) -> int:
    row = conn.execute(
        "INSERT INTO kg_match_questions (from_concept_id, to_concept_id, answer, quote, model, "
        "prompt_version) VALUES (%s, %s, 'same', %s, %s, %s) RETURNING id",
        (from_id, to_id, quote, MODEL, PROMPT),
    ).fetchone()
    assert row is not None
    return int(row[0])


def _merged_into(db: ScratchDatabase, concept_id: int) -> int | None:
    with db.connect() as conn:
        row = conn.execute(
            "SELECT merged_into FROM kg_concepts WHERE id = %s", (concept_id,)
        ).fetchone()
    assert row is not None
    return None if row[0] is None else int(row[0])


@pytest.fixture
def browser_name() -> str:
    """Chrome only: the sign-in runs in the background worker (see the module docstring)."""
    return "chrome"


@pytest.fixture
def seeded(db: ScratchDatabase) -> dict[str, int]:
    """Two concepts with one open question (accept merges them) and one applied merge with a quote and model."""
    with db.connect() as conn:
        topic = upsert_topic_path(conn, ["Biology"])
        mitosis = upsert_concept(conn, "Mitosis", topic, MODEL, PROMPT)
        division = upsert_concept(conn, "Cell division", topic, MODEL, PROMPT)
        other = upsert_concept(conn, "Meiosis", topic, MODEL, PROMPT)
        question = _seed_question(conn, division, mitosis, QUESTION_QUOTE)
        # A merge of `other` into `mitosis`, and an open question from `mitosis` so its merges load in the panel.
        merge_id = merge(
            conn, "concept", mitosis, other, None, quote=MERGE_QUOTE, model=MERGE_MODEL
        )
        _seed_question(conn, mitosis, division, OTHER_QUOTE)
    return {
        "mitosis": mitosis,
        "division": division,
        "other": other,
        "question": question,
        "merge": merge_id,
    }


def _sign_in(driver: Any, core: str, fake_issuer: str) -> None:
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
    grant_host_permission(driver, core)
    install_identity_stub(driver, fake_issuer)
    host = driver.find_element("css selector", PANEL_INPUT_SELECTOR)
    server = host.shadow_root.find_element("css selector", "input")
    server.clear()
    server.send_keys(core)
    driver.find_element("css selector", SUBMIT_SELECTOR).click()
    wait.until(lambda d: d.execute_script(f"return !!document.querySelector('{TABS_SELECTOR}')"))
    # The open questions and merge details load when the scan tab is switched to, and the panel opens on it:
    # leave it first, then come back so the load runs.
    driver.find_element("css selector", TRACKS_TAB_SELECTOR).click()
    # The panel re-renders after the tab switch, so a found tab can go stale: find and click in one script.
    driver.execute_script(f"document.querySelector('{SCAN_TAB_SELECTOR}').click()")


@pytest.mark.browser
def test_open_question_accepted_and_merge_undone_in_panel(
    browser_name: str,
    driver: Any,
    db: ScratchDatabase,
    fake_idp: FakeIdp,
    oidc_core: str,
    seeded: dict[str, int],
) -> None:
    webdriver_support = pytest.importorskip("selenium.webdriver.support.ui")
    wait = webdriver_support.WebDriverWait(driver, PANEL_WAIT_SECONDS)
    open_panel(driver, browser_name)
    _sign_in(driver, oidc_core, fake_idp.issuer)

    # C1: the seeded open question shows in the side panel.
    wait.until(lambda d: deep_find_all(d, QUESTION_TEXT_SELECTOR))
    text = " ".join(el.text for el in deep_find_all(driver, QUESTION_TEXT_SELECTOR))
    assert QUESTION_QUOTE in text

    # C1: accept applies the question and its row leaves the panel.
    driver.find_element("xpath", _button_xpath(ACCEPT_LABEL)).click()
    wait.until(lambda d: d.find_elements("xpath", QUESTION_QUOTE_XPATH) == [])
    # Accepting from=division, to=mitosis keeps `from` canonical: mitosis merges into division.
    assert _merged_into(db, seeded["mitosis"]) == seeded["division"]

    # C2: the seeded merge row shows its quote and its model.
    merge_row = _merge_row_xpath(MERGE_QUOTE)
    wait.until(lambda d: d.find_elements("xpath", merge_row))
    row = driver.find_element("xpath", merge_row)
    assert row.find_element("css selector", MERGE_MODEL_SELECTOR).text == MERGE_MODEL

    # C2: Undo on that row restores the merged concept in the database and removes the row from the panel.
    row.find_element("xpath", _button_xpath(UNDO_LABEL)).click()
    wait.until(lambda d: d.find_elements("xpath", merge_row) == [])
    assert _merged_into(db, seeded["other"]) is None
