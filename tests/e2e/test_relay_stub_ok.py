"""Stub-model ok case: Scan page on a fixture page saves a classification the stub model answered, and
a tag job through the relay is saved the same way.

The dev stub Ollama (scripts/dev/stub_ollama.py) plays the local model: the add-on is seeded with an
EMPTY model name, so its relay loop reads the model from the stub's /api/tags and the stub's request
log shows the POST. Live core, the worker's real loop and the built add-on; waits are on observable
state (the saved classification, the job status, the stub request log), never on a guessed delay.
"""

from __future__ import annotations
import json
import time
from collections.abc import Iterator
from typing import Any
import httpx
import pytest
from browser.fake_local_model import CHAT_PATH, MODEL_NAME, MODELS_PATH
from browser.panel_page import open_panel, panel_url
from browser.signed_in import SEED_SCRIPT, grant_host_permission, seed_session
from browser.stub_core import stub_core
from fakes.fake_model import FakeModel
from kata_core.config import Config
from support.oidc import FAKE_PREFIX

from e2e.relay_stub_support import (
    LESSON_PATH,
    STUB_TOPIC,
    activate_lesson_and_scan,
    open_add_on_on_stub,
    run_tag_job,
    stub_base_url,
    stub_chat_posts,
    stub_ollama,
    wait_for_classification,
    wait_for_scan_button,
)

# The shared import header above is kept identical to the other relay e2e cases; the names this file
# does not call itself stay re-exported here (the stub serves the Ollama-shaped tag list, not the
# browser fake model's MODELS_PATH).
__all__ = [
    "json",
    "time",
    "MODELS_PATH",
    "open_panel",
    "panel_url",
    "SEED_SCRIPT",
    "grant_host_permission",
    "seed_session",
    "stub_core",
]

WORKER_USER = "worker"
USER = "learner"
ADD_ON_LABEL = "e2e-add-on"
LESSON_TEXT = "A ratio compares two quantities by dividing one by the other."
# The worker reads [routing] from these env overrides (KATA_<SECTION>_<FIELD>).
ROUTING_TAG_ENV = "KATA_ROUTING_TAG"
ROUTING_SCAN_CLASSIFY_ENV = "KATA_ROUTING_SCAN_CLASSIFY"
RELAY_ONLY = "relay"
# The relay provider allows only the tag class by default; the scan test also relays scan_classify.
RELAY_CLASSES_ENV = "KATA_PROVIDER_RELAY_TASK_CLASSES"
RELAY_CLASSES = "tag,scan_classify"


@pytest.fixture
def relay_only(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """Route the tag and scan_classify classes to the relay only.

    Set before running_worker loads its config, so the worker's router builds the relay provider.
    """
    monkeypatch.setenv(ROUTING_TAG_ENV, RELAY_ONLY)
    monkeypatch.setenv(ROUTING_SCAN_CLASSIFY_ENV, RELAY_ONLY)
    monkeypatch.setenv(RELAY_CLASSES_ENV, RELAY_CLASSES)
    yield


@pytest.fixture
def enrolled(cfg: Config, enrolled: Any) -> Any:
    """The shared `enrolled`, except the worker is a machine caller: the relay routes accept only that."""
    machine_sub = f"{cfg.get('oidc', 'machine_sub_prefix')}{WORKER_USER}"

    def _enrolled(name: str, label: str) -> str:
        if name == WORKER_USER:
            return f"{FAKE_PREFIX}{machine_sub}"
        return str(enrolled(name, label))

    return _enrolled


# Drives a real browser: browser-opt-in, needs the built extension, runs with -m browser only.
@pytest.mark.browser
def test_scan_page_classification_saved_via_stub_then_tag_job_relayed(
    browser_name: str,
    driver: Any,
    page_server: str,
    live_core: str,
    enrolled: Any,
    relay_only: None,
    fake_model: FakeModel,
    running_worker: Any,
    tmp_path: Any,
) -> None:
    token = enrolled(USER, ADD_ON_LABEL)
    temp_before = {entry.name for entry in tmp_path.iterdir()}
    with stub_ollama() as stub:
        # The fixture lesson page is the tab the background scans; the panel sits in a second tab.
        driver.get(f"{page_server}{LESSON_PATH}")
        driver.switch_to.new_window("tab")
        open_add_on_on_stub(driver, browser_name, live_core, token, stub)
        wait_for_scan_button(driver)
        activate_lesson_and_scan(driver, LESSON_PATH)

        # C2: wait on the saved classification, an observable core state, not on a delay.
        page_key = f"{page_server}{LESSON_PATH}"
        classification = wait_for_classification(live_core, token, page_key)
        assert classification["topic"] == STUB_TOPIC, classification

        # C2: the stub log shows the chat POST with the model its /api/tags listed.
        tags = httpx.get(f"{stub_base_url(stub)}/api/tags", timeout=10.0)
        assert tags.status_code == 200, tags.text
        listed = [model["name"] for model in tags.json()["models"]]
        assert listed and MODEL_NAME not in listed, listed
        posts = stub_chat_posts(stub, CHAT_PATH)
        assert posts, stub.requests
        assert all(post["model"] in listed for post in posts), posts
        assert any(
            request["method"] == "GET" and request["path"] == "/api/tags"
            for request in stub.requests
        ), stub.requests

        # C3: a tag job through the relay is saved the same way.
        done = run_tag_job(live_core, token, LESSON_TEXT)
        assert done["status"] == "done", done
        assert done["topic"]["label"] == STUB_TOPIC, done
        # The worker's own local fake model was never asked: every call went to the stub.
        assert fake_model.requests == []

    # C1: teardown left no temp file behind (the stub's thread stop is asserted in stub_ollama()).
    assert {entry.name for entry in tmp_path.iterdir()} == temp_before
