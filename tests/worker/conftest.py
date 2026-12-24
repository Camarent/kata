"""Worker test setup: puts worker/ and the test fakes on sys.path, and runs a fake core per test."""

from __future__ import annotations

import sys
from collections.abc import Iterator
from pathlib import Path

import pytest

TESTS_DIR = Path(__file__).resolve().parents[1]
WORKER_DIR = TESTS_DIR.parent / "worker"
FAKE_CORE_TOKEN = "worker-test-token"

for _path in (str(WORKER_DIR), str(TESTS_DIR)):
    if _path not in sys.path:
        sys.path.insert(0, _path)

from fakes import fake_core as fake_core_module  # noqa: E402 - sys.path set above
from fakes import fake_model as fake_model_module  # noqa: E402 - sys.path set above
from fakes.fake_model import FakeModel  # noqa: E402 - sys.path set above
from kata_worker.config import worker_config  # noqa: E402 - sys.path set above

EXAMPLE_CONFIG = TESTS_DIR.parent / "config" / "kata.example.toml"
ATTEMPTS_ENV = "KATA_WORKER_MODEL_ATTEMPTS"


@pytest.fixture(autouse=True)
def config_example(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """Point KATA_CONFIG at the example config for every worker test: ask_lines reads [worker] model_attempts."""
    monkeypatch.setenv("KATA_CONFIG", str(EXAMPLE_CONFIG))
    monkeypatch.delenv(ATTEMPTS_ENV, raising=False)
    worker_config.cache_clear()
    yield
    worker_config.cache_clear()


@pytest.fixture
def fake_core() -> Iterator[fake_core_module.FakeCore]:
    """A running fake core on 127.0.0.1; stopped and joined at teardown."""
    core = fake_core_module.FakeCore(token=FAKE_CORE_TOKEN)
    fake_core_module.start(core)
    try:
        yield core
    finally:
        fake_core_module.stop(core)


@pytest.fixture
def fake_model() -> Iterator[FakeModel]:
    """A running fake model on 127.0.0.1; stopped and joined at teardown."""
    model = FakeModel()
    fake_model_module.start(model)
    try:
        yield model
    finally:
        fake_model_module.stop(model)
