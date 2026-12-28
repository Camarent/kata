"""The scan page scorer: a fake router stands in for the model, so no call leaves the test.

The page and its truth are written into tmp_path; the config is the example config, read only.
"""

from __future__ import annotations

import importlib.util
import json
import os
import sys
from pathlib import Path
from types import ModuleType
from typing import cast

import pytest

REPO_ROOT = Path(__file__).parents[2]
SCAN_EVAL_PATH = REPO_ROOT / "scripts" / "scan_eval.py"
WORKER_DIR = REPO_ROOT / "worker"
PAGE_ID = "p-1"
PAGE_TEXT = (
    "Rubber duck debugging means explaining code step by step. "
    "The listener needs no programming knowledge."
)
TRUTH = {
    "concepts": ["Rubber duck debugging"],
    "points": {"min": 1, "max": 1},
    "claims": {"count": 0, "claim_source": "the page"},
    "mentions": ["Code review"],
    "history_contexts": ["The name comes from a book anecdote about a programmer"],
}
TRUTH_REPLY = "\n".join(
    [
        "BLOCK: 1",
        "CONCEPT: Rubber duck debugging | Rubber duck debugging | Explaining code step by step to reveal mistakes",
        "POINT: What is it? | Explaining code step by step | explaining code step by step | core | type: recall",
        "CONTEXT: The name comes from a book anecdote about a programmer who carried a duck",
        "MENTIONED: Code review",
    ]
)


def _scan_eval() -> ModuleType:
    spec = importlib.util.spec_from_file_location("scan_eval", SCAN_EVAL_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    # A dataclass looks its module up in sys.modules while the class body runs; the entry is removed after.
    sys.modules[spec.name] = module
    try:
        spec.loader.exec_module(module)
    finally:
        sys.modules.pop(spec.name, None)
    return module


# tests/scripts does not put worker/ on sys.path; add it for the imports and the script load, then restore.
_SAVED_PATH = list(sys.path)
if str(WORKER_DIR) not in sys.path:
    sys.path.insert(0, str(WORKER_DIR))
try:
    from kata_core.config import CONFIG_ENV, EXAMPLE_PATH
    from kata_worker.handlers.scan_extract import SCAN_CLASS
    from kata_worker.providers.router import Routed, Router

    SCAN_EVAL = _scan_eval()
finally:
    sys.path[:] = _SAVED_PATH


class FakeRouter:
    """Answers every route call with the canned reply, or raises the canned error; records the calls."""

    def __init__(self, reply: str = "", error: Exception | None = None) -> None:
        self.reply = reply
        self.error = error
        self.calls: list[str] = []

    def route(self, task_class: str, system: str, user: str, *, skip_local: bool = False) -> Routed:
        self.calls.append(task_class)
        if self.error is not None:
            raise self.error
        return Routed(reply=self.reply, engine="local")


def _fixtures(tmp_path: Path, page_text: str = PAGE_TEXT) -> Path:
    folder = tmp_path / "fixtures" / PAGE_ID
    folder.mkdir(parents=True)
    (folder / "page.md").write_text(page_text, encoding="utf-8")
    (folder / "truth.json").write_text(json.dumps(TRUTH), encoding="utf-8")
    return tmp_path / "fixtures"


def _run(
    tmp_path: Path, router: FakeRouter, extra: list[str] | None = None, page_text: str = PAGE_TEXT
) -> tuple[int, list[str]]:
    out = tmp_path / "report.txt"
    argv = [
        "--config",
        str(EXAMPLE_PATH),
        "--fixtures",
        str(_fixtures(tmp_path, page_text)),
        "--out",
        str(out),
    ]
    code = SCAN_EVAL.main([*argv, *(extra or [])], make_router=lambda _cfg: cast(Router, router))
    report = out.read_text(encoding="utf-8").splitlines() if out.exists() else []
    return code, report


def test_reply_equal_to_truth_scores_100(tmp_path: Path) -> None:
    router = FakeRouter(reply=TRUTH_REPLY)

    code, report = _run(tmp_path, router)

    assert code == 0
    assert report[0].startswith(f"{PAGE_ID}: score 100.0 ")
    assert router.calls == [SCAN_CLASS]


def test_reply_missing_the_concept_loses_the_concept_part(tmp_path: Path) -> None:
    router = FakeRouter(
        reply=TRUTH_REPLY.replace(
            "CONCEPT: Rubber duck debugging | Rubber duck debugging",
            "CONCEPT: Rubber duck debugging | Pair work",
        )
    )

    _, report = _run(tmp_path, router)

    assert "concepts 0.00" in report[0]
    assert report[0].startswith(f"{PAGE_ID}: score 65.0 ")


def test_unteachable_block_gets_no_job(tmp_path: Path) -> None:
    router = FakeRouter(reply=TRUTH_REPLY)

    code, report = _run(tmp_path, router, page_text=PAGE_TEXT + "\n\nToo short.\n")

    assert code == 0
    assert router.calls == [SCAN_CLASS]
    assert report[0].startswith(f"{PAGE_ID}: score 100.0 ")


def test_failed_call_scores_zero(tmp_path: Path) -> None:
    router = FakeRouter(error=RuntimeError("model down"))

    _, report = _run(tmp_path, router)

    assert report[0].startswith(f"{PAGE_ID}: score 0.0 ")


def test_main_without_factory_makes_no_call(tmp_path: Path) -> None:
    out = tmp_path / "report.txt"
    argv = ["--fixtures", str(_fixtures(tmp_path)), "--out", str(out)]

    code = SCAN_EVAL.main(argv)

    assert code != 0
    assert not out.exists()


def test_config_env_is_restored(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(CONFIG_ENV, "/unused/before-run.toml")

    _run(tmp_path, FakeRouter(reply=TRUTH_REPLY))

    assert os.environ[CONFIG_ENV] == "/unused/before-run.toml"
