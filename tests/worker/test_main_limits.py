"""`python -m kata_worker` refuses to start when its config's limits contradict each other."""

from __future__ import annotations

import logging
from collections.abc import Iterator
from typing import Any

import pytest
from kata_core.config import CONFIG_ENV, EXAMPLE_PATH
from kata_worker import __main__ as entry
from kata_worker.config import worker_config


@pytest.fixture
def fresh_worker_config() -> Iterator[None]:
    worker_config.cache_clear()
    yield
    worker_config.cache_clear()


def test_worker_main_refuses_to_start_on_contradicting_limits(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    fresh_worker_config: None,
) -> None:
    def must_not_run(*_args: Any, **_kwargs: Any) -> None:
        raise AssertionError("run_forever must not start on contradicting limits")

    monkeypatch.setenv(CONFIG_ENV, str(EXAMPLE_PATH))
    # 8000 + 2048 overhead is over the 8192-byte relay request of the example config.
    monkeypatch.setenv("KATA_RELAY_MAX_CHUNK_BYTES", "8000")
    monkeypatch.setattr(entry, "run_forever", must_not_run)

    with caplog.at_level(logging.ERROR, logger=entry.log.name):
        assert entry.main() == 1

    assert "config limits contradict each other" in caplog.text
    assert "relay.max_chunk_bytes (8000)" in caplog.text
