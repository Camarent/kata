"""Exam-mode file import confirm with the live core, the worker and the dev stub Ollama, in a real browser.

The built add-on does the import: the exam-mode panel's Import exam control opens the import screen, the file
goes to the core (`POST /exam-mode/import`), the worker reads it with the local model (`handle_import` in
exam_mode_import.py; the stub answers the import prompt with one question) and the core holds the preview.
Confirm then saves the kept questions as a finished session (`confirm_import` in exam_mode_import.py).

Confirm refuses while an exam session is open, so the test starts a session to switch exam mode on in the
add-on, then ends it in the core before the import. The saved session is read back from the core: the
confirm writes the next session id after the one the test ended, with end reason `button`.

Waits are on observable state only: the panel's rows, the session the core returns. No timer fires a step.
"""

from __future__ import annotations

import os
import threading
import time
from pathlib import Path
from typing import Any

import httpx
import pytest
from browser.panel_page import panel_url
from kata_core.config import Config, load_config

from e2e.relay_stub_support import open_add_on_on_stub, stub_ollama

LOCAL_ENABLED_ENV = "KATA_MODELS_LOCAL_ENABLED"

USER = "learner"
ADD_ON_LABEL = "e2e-add-on"
SITE_HOST = "exam.example.test"
EXAM_FLAG_KEY = "kata.examMode"
IDLE_TIMEOUT_SECONDS = 3600
SEED_FLAG_SCRIPT = """
const done = arguments[arguments.length - 1];
chrome.storage.local.set({ [arguments[0]]: arguments[1] })
  .then(() => done({ ok: true }), (err) => done({ error: String(err) }));
"""
IMPORT_OPEN_SELECTOR = "button.em-import-open"
IMPORT_FILE_SELECTOR = ".em-import-choose input[type=file]"
IMPORT_TITLE_SELECTOR = "h3.em-import-title"
IMPORT_QUESTION_SELECTOR = "li.em-import-question"
IMPORT_CONFIRM_SELECTOR = ".em-import-confirm"
IMPORT_TITLE = "stub exam"
IMPORT_QUESTION = "stub question"
EXAM_FILE_TEXT = f"{IMPORT_QUESTION}\n"
# The stub answers ANSWER: null for an exam text holding this marker (UNMARKED_EXAM_MARKER in stub_ollama.py).
UNMARKED_EXAM_FILE_TEXT = f"UNMARKED-EXAM {IMPORT_QUESTION}\n"
UNKNOWN_MARK_SELECTOR = ".em-import-mark.em-import-unknown"
UNKNOWN_MARK_TEXT = "Unknown"
RIGHT_OR_WRONG_MARK_SELECTOR = ".em-import-mark.em-import-right, .em-import-mark.em-import-wrong"
END_REASON_BUTTON = "button"
HTTP_TIMEOUT_SECONDS = 10.0
WAIT_SECONDS = 60.0
POLL_SECONDS = 0.05
_PAUSE = threading.Event()


@pytest.fixture
def cfg(cfg: Config, monkeypatch: pytest.MonkeyPatch) -> Config:
    """The shared `cfg` with local tiers on, so the exam route holds the local model. The env var also reaches the worker."""
    monkeypatch.setenv(LOCAL_ENABLED_ENV, "true")
    return load_config(env=os.environ)


def _auth(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def _wait_for_saved_session(core_base: str, token: str, session_id: int) -> dict[str, Any]:
    """Poll the session the confirm wrote until it is ended; fail with the last reply at the deadline."""
    deadline = time.monotonic() + WAIT_SECONDS
    while True:
        response = httpx.get(
            f"{core_base}/exam-mode/sessions/{session_id}",
            headers=_auth(token),
            timeout=HTTP_TIMEOUT_SECONDS,
        )
        assert response.status_code == 200, response.text
        session: dict[str, Any] = response.json()
        if session["ended_at"] is not None:
            return session
        assert time.monotonic() < deadline, f"session {session_id} was not saved: {session}"
        _PAUSE.wait(POLL_SECONDS)


# Drives a real browser: browser-opt-in, needs the built extension, runs with -m browser only.
@pytest.mark.browser
def test_exam_import_confirm_saves_the_kept_questions(
    browser_name: str,
    driver: Any,
    live_core: str,
    enrolled: Any,
    running_worker: Any,
    tmp_path: Path,
) -> None:
    from selenium.webdriver.common.by import By
    from selenium.webdriver.support.ui import WebDriverWait

    token = enrolled(USER, ADD_ON_LABEL)
    with stub_ollama() as stub:
        open_add_on_on_stub(driver, browser_name, live_core, token, stub)
        started = httpx.post(
            f"{live_core}/exam-mode/sessions",
            json={"site_host": SITE_HOST},
            headers=_auth(token),
            timeout=HTTP_TIMEOUT_SECONDS,
        )
        assert started.status_code == 200, started.text
        started_id = int(started.json()["id"])
        ended = httpx.post(
            f"{live_core}/exam-mode/sessions/{started_id}/end",
            headers=_auth(token),
            timeout=HTTP_TIMEOUT_SECONDS,
        )
        assert ended.status_code == 200, ended.text
        now_ms = int(time.time() * 1000)
        flag = {
            "sessionId": str(started_id),
            "startedAt": now_ms,
            "lastActivityAt": now_ms,
            "idleTimeoutSeconds": IDLE_TIMEOUT_SECONDS,
        }
        seeded = driver.execute_async_script(SEED_FLAG_SCRIPT, EXAM_FLAG_KEY, flag)
        assert seeded == {"ok": True}, seeded

        driver.get(panel_url(browser_name))
        wait = WebDriverWait(driver, WAIT_SECONDS)
        wait.until(
            lambda d: d.execute_script(f"return !!document.querySelector('{IMPORT_OPEN_SELECTOR}')")
        )
        driver.find_element(By.CSS_SELECTOR, IMPORT_OPEN_SELECTOR).click()
        wait.until(
            lambda d: d.execute_script(f"return !!document.querySelector('{IMPORT_FILE_SELECTOR}')")
        )
        exam_file = tmp_path / "exam.txt"
        exam_file.write_text(EXAM_FILE_TEXT, encoding="utf-8")
        driver.find_element(By.CSS_SELECTOR, IMPORT_FILE_SELECTOR).send_keys(str(exam_file))

        # The preview shows the worker's parse of the file as rows; nothing is saved before Confirm.
        wait.until(
            lambda d: d.execute_script(
                f"return !!document.querySelector('{IMPORT_QUESTION_SELECTOR}')"
            )
        )
        assert IMPORT_TITLE in driver.find_element(By.CSS_SELECTOR, IMPORT_TITLE_SELECTOR).text
        assert (
            IMPORT_QUESTION in driver.find_element(By.CSS_SELECTOR, IMPORT_QUESTION_SELECTOR).text
        )
        before = httpx.get(
            f"{live_core}/exam-mode/sessions/{started_id + 1}",
            headers=_auth(token),
            timeout=HTTP_TIMEOUT_SECONDS,
        )
        assert before.status_code == 404, before.text

        driver.find_element(By.CSS_SELECTOR, IMPORT_CONFIRM_SELECTOR).click()
        # A saved confirm closes the import screen; a failed one keeps the rows and shows its error.
        wait.until(
            lambda d: (
                not d.execute_script(
                    f"return !!document.querySelector('{IMPORT_CONFIRM_SELECTOR}')"
                )
            )
        )
        # Confirm wrote the session after the one the test ended; read it back from the core.
        saved = _wait_for_saved_session(live_core, token, started_id + 1)
    assert saved["end_reason"] == END_REASON_BUTTON, saved


# Drives a real browser: browser-opt-in, needs the built extension, runs with -m browser only.
@pytest.mark.browser
def test_exam_import_unmarked_question_shows_unknown_in_the_preview(
    browser_name: str,
    driver: Any,
    live_core: str,
    enrolled: Any,
    running_worker: Any,
    tmp_path: Path,
) -> None:
    from selenium.webdriver.common.by import By
    from selenium.webdriver.support.ui import WebDriverWait

    token = enrolled(USER, ADD_ON_LABEL)
    with stub_ollama() as stub:
        open_add_on_on_stub(driver, browser_name, live_core, token, stub)
        started = httpx.post(
            f"{live_core}/exam-mode/sessions",
            json={"site_host": SITE_HOST},
            headers=_auth(token),
            timeout=HTTP_TIMEOUT_SECONDS,
        )
        assert started.status_code == 200, started.text
        started_id = int(started.json()["id"])
        ended = httpx.post(
            f"{live_core}/exam-mode/sessions/{started_id}/end",
            headers=_auth(token),
            timeout=HTTP_TIMEOUT_SECONDS,
        )
        assert ended.status_code == 200, ended.text
        now_ms = int(time.time() * 1000)
        flag = {
            "sessionId": str(started_id),
            "startedAt": now_ms,
            "lastActivityAt": now_ms,
            "idleTimeoutSeconds": IDLE_TIMEOUT_SECONDS,
        }
        seeded = driver.execute_async_script(SEED_FLAG_SCRIPT, EXAM_FLAG_KEY, flag)
        assert seeded == {"ok": True}, seeded

        driver.get(panel_url(browser_name))
        wait = WebDriverWait(driver, WAIT_SECONDS)
        wait.until(
            lambda d: d.execute_script(f"return !!document.querySelector('{IMPORT_OPEN_SELECTOR}')")
        )
        driver.find_element(By.CSS_SELECTOR, IMPORT_OPEN_SELECTOR).click()
        wait.until(
            lambda d: d.execute_script(f"return !!document.querySelector('{IMPORT_FILE_SELECTOR}')")
        )
        exam_file = tmp_path / "unmarked-exam.txt"
        exam_file.write_text(UNMARKED_EXAM_FILE_TEXT, encoding="utf-8")
        driver.find_element(By.CSS_SELECTOR, IMPORT_FILE_SELECTOR).send_keys(str(exam_file))

        wait.until(
            lambda d: d.execute_script(
                f"return !!document.querySelector('{IMPORT_QUESTION_SELECTOR}')"
            )
        )
        row = driver.find_element(By.CSS_SELECTOR, IMPORT_QUESTION_SELECTOR)
        unknown_marks = row.find_elements(By.CSS_SELECTOR, UNKNOWN_MARK_SELECTOR)
        assert [mark.text for mark in unknown_marks] == [UNKNOWN_MARK_TEXT], row.text
        assert row.find_elements(By.CSS_SELECTOR, RIGHT_OR_WRONG_MARK_SELECTOR) == [], row.text
