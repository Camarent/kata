"""Browser proof: an open match question does not show in the side panel; a merge shows its quote and model and Undo restores the concept.

The panel signs in through the built extension against a real core (oidc_harness.py): the core URL is
entered, the worker answers chrome.identity from the fake IdP, and the panel loads the match routes of
that core. The seeded rows live in the scratch database of the test, which the db fixture drops at
teardown. No route is mocked. Chrome only: the sign-in runs in the background worker, reached over CDP.
"""

from __future__ import annotations

from typing import Any

import pytest
from kata_core.graph.identity import ensure_concept, ensure_topic_path
from kata_core.graph.identity import merge
from kata_core.storage.users import get_or_create_by_sub, user_id_by_sub
from support.concepts import concept_merged_into
from support.fake_idp import FakeIdp
from support.scratch_db import ScratchDatabase

from browser import oidc_harness
from browser.panel_page import PANEL_WAIT_SECONDS, deep_find_all, open_panel

# Re-exported so pytest registers the harness fixtures for this module.
cfg = oidc_harness.cfg
db = oidc_harness.db
fake_idp = oidc_harness.fake_idp
oidc_core = oidc_harness.oidc_core
dev_db_env = oidc_harness.dev_db_env

TABS_SELECTOR = "nav.tabs"
SCAN_TAB_SELECTOR = "nav.tabs wa-tab.tab-scan"
TRACKS_TAB_SELECTOR = "nav.tabs wa-tab.tab-tracks"
QUESTION_TEXT_SELECTOR = ".match-question-text"
MERGE_MODEL_SELECTOR = ".merge-model"
ACCEPT_LABEL = "Same concept"
UNDO_LABEL = "Undo merge"
# The default subject of support.fake_idp.FakeIdp.
FAKE_SUBJECT = "fake-user"
MODEL = "m1"
PROMPT = "p1"
QUESTION_QUOTE = "Mitosis is cell division."
OTHER_QUOTE = "Division is mitosis."
MERGE_QUOTE = "Cell division is mitosis."
MERGE_MODEL = "model-merge"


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
        user_id = user_id_by_sub(conn, FAKE_SUBJECT)
        assert user_id is not None
        return concept_merged_into(conn, user_id, concept_id)


@pytest.fixture
def browser_name() -> str:
    """Chrome only: the sign-in runs in the background worker (see the module docstring)."""
    return "chrome"


@pytest.fixture
def seeded(db: ScratchDatabase) -> dict[str, int]:
    """Two concepts with one open question (accept merges them) and one applied merge with a quote and model."""
    with db.connect() as conn:
        topic = ensure_topic_path(conn, ["Biology"])
        mitosis = ensure_concept(conn, "Mitosis", topic, MODEL, PROMPT)
        division = ensure_concept(conn, "Cell division", topic, MODEL, PROMPT)
        other = ensure_concept(conn, "Meiosis", topic, MODEL, PROMPT)
        question = _seed_question(conn, division, mitosis, QUESTION_QUOTE)
        # The panel signs in as this subject, so the merge is recorded for the signed-in user.
        user_id = get_or_create_by_sub(conn, FAKE_SUBJECT, FAKE_SUBJECT)
        # A merge of `other` into `mitosis`, and an open question from `mitosis` so its merges load in the panel.
        merge_id = merge(
            conn, "concept", mitosis, other, user_id, quote=MERGE_QUOTE, model=MERGE_MODEL
        )
        _seed_question(conn, mitosis, division, OTHER_QUOTE)
    return {
        "mitosis": mitosis,
        "division": division,
        "other": other,
        "question": question,
        "merge": merge_id,
    }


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
    oidc_harness.sign_in_panel(driver, oidc_core, fake_idp.issuer)
    wait.until(lambda d: d.execute_script(f"return !!document.querySelector('{TABS_SELECTOR}')"))
    # The open questions and merge details load when the scan tab is switched to, and the panel opens on it:
    # leave it first, then come back so the load runs.
    driver.find_element("css selector", TRACKS_TAB_SELECTOR).click()
    # The panel re-renders after the tab switch, so a found tab can go stale: find and click in one script.
    driver.execute_script(f"document.querySelector('{SCAN_TAB_SELECTOR}').click()")

    # C1: the seeded merge row loads with the scan tab; the seeded open question does not show in the side panel.
    merge_row = _merge_row_xpath(MERGE_QUOTE)
    wait.until(lambda d: d.find_elements("xpath", merge_row))
    text = " ".join(el.text for el in deep_find_all(driver, QUESTION_TEXT_SELECTOR))
    assert QUESTION_QUOTE not in text
    assert driver.find_elements("xpath", _button_xpath(ACCEPT_LABEL)) == []
    # C1: no question is accepted, so mitosis is not merged into division.
    assert _merged_into(db, seeded["mitosis"]) is None

    # C2: the seeded merge row shows its quote and its model.
    row = driver.find_element("xpath", merge_row)
    assert row.find_element("css selector", MERGE_MODEL_SELECTOR).text == MERGE_MODEL

    # C2: Undo on that row restores the merged concept in the database and removes the row from the panel.
    row.find_element("xpath", _button_xpath(UNDO_LABEL)).click()
    wait.until(lambda d: d.find_elements("xpath", merge_row) == [])
    assert _merged_into(db, seeded["other"]) is None
