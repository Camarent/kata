"""Stub-model usage case: a tag job through the built add-on, the stub Ollama and the live core ends done,
and the core holds an add-on usage row for the stub model.

The stub answers with the usage block of a real server, so the add-on records its token counts through
the job usage route. The usage row is read back through GET /usage, the route the other e2e cases use.
Waits are on observable state (the job status, the usage row), never on a guessed delay.
"""

from __future__ import annotations

from typing import Any

import pytest
from fakes.fake_model import FakeModel
from kata_core.config import Config
from support.oidc import FAKE_PREFIX

from e2e.relay_stub_support import (
    STUB_MODEL_NAME,
    STUB_TOPIC,
    open_add_on_on_stub,
    run_tag_job,
    stub_ollama,
    wait_for_addon_usage,
    wait_for_scan_button,
)

WORKER_USER = "worker"
USER = "learner"
ADD_ON_LABEL = "e2e-usage-add-on"
LESSON_TEXT = "A ratio compares two quantities by dividing one by the other."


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
def test_tag_job_through_add_on_records_add_on_usage_row_for_stub_model(
    browser_name: str,
    driver: Any,
    live_core: str,
    enrolled: Any,
    fake_model: FakeModel,
    running_worker: Any,
) -> None:
    # Arrange: the add-on is open and signed in, its local engine names the stub's model.
    token = enrolled(USER, ADD_ON_LABEL)
    with stub_ollama() as stub:
        open_add_on_on_stub(driver, browser_name, live_core, token, stub)
        wait_for_scan_button(driver)

        # Act: the tag job runs through the relay: worker -> add-on -> stub -> core.
        done = run_tag_job(live_core, token, LESSON_TEXT)

        # Assert: the job ends done, and the core holds the add-on usage row for the stub model.
        assert done["status"] == "done", done
        assert done["topic"]["label"] == STUB_TOPIC, done
        row = wait_for_addon_usage(live_core, token, STUB_MODEL_NAME)
        assert row["model"] == STUB_MODEL_NAME, row
        assert row["calls"] >= 1, row
        # The worker's own local fake model was never asked: every call went to the stub.
        assert fake_model.requests == []
