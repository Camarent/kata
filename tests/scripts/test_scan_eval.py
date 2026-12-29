"""The scan page scorer: a fake router stands in for the model, so no call leaves the test.

The page and its truth are written into tmp_path; the config is the example config, read only.
"""

from __future__ import annotations

import importlib.util
import json
import os
import re
import sys
from pathlib import Path
from types import ModuleType
from typing import cast

import pytest

REPO_ROOT = Path(__file__).parents[2]
SCAN_EVAL_PATH = REPO_ROOT / "scripts" / "scan_eval.py"
WORKER_DIR = REPO_ROOT / "worker"
PAGE_ID = "p-1"
BAD_PAGE_ID = "p-2"
FIXTURE_PAGES = sorted(
    path for path in (REPO_ROOT / "tests" / "fixtures" / "scan_pages").iterdir() if path.is_dir()
)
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
    from kata_core.config import CONFIG_ENV, EXAMPLE_PATH, load_config
    from kata_worker.chunk import request_bytes
    from kata_worker.handlers.scan_extract import PROMPT_VERSION, SCAN_CLASS, SCAN_SYSTEM_PROMPT
    from kata_worker.providers.base import Completion, TokenUsage
    from kata_worker.providers.client import ClientProvider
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


class _FailOnPage(FakeRouter):
    """A FakeRouter that raises for the one page whose id is `failing_page`, and answers the others."""

    def __init__(self, reply: str, failing_page: str) -> None:
        super().__init__(reply=reply)
        self.failing_page = failing_page

    def route(self, task_class: str, system: str, user: str, *, skip_local: bool = False) -> Routed:
        if self.failing_page in user:
            self.calls.append(task_class)
            raise RuntimeError("model down")
        return super().route(task_class, system, user, skip_local=skip_local)


def _write_page(folder: Path, page_text: str) -> None:
    folder.mkdir(parents=True)
    (folder / "page.md").write_text(page_text, encoding="utf-8")
    (folder / "truth.json").write_text(json.dumps(TRUTH), encoding="utf-8")


def _fixtures(tmp_path: Path, page_text: str = PAGE_TEXT) -> Path:
    _write_page(tmp_path / "fixtures" / PAGE_ID, page_text)
    return tmp_path / "fixtures"


def _example_limits() -> tuple[int, int]:
    """The block minimum and the relay byte cap of the example config."""
    cfg = load_config(EXAMPLE_PATH)
    return int(cfg.get("scan", "min_block_chars")), int(cfg.get("relay", "max_chunk_bytes"))


def _words(texts: list[str]) -> list[str]:
    return [word for text in texts for word in text.split()]


def _assert_fits(piece: str, max_bytes: int) -> None:
    payload = SCAN_EVAL._request_payload("area", piece)
    assert len(piece) <= SCAN_EVAL.BLOCK_CHARS
    assert request_bytes(SCAN_SYSTEM_PROMPT, payload) <= max_bytes


def _run(
    tmp_path: Path, router: object, extra: list[str] | None = None, page_text: str = PAGE_TEXT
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


def test_failed_page_is_reported_not_scored(tmp_path: Path) -> None:
    router = FakeRouter(error=RuntimeError("model down"))

    code, report = _run(tmp_path, router)

    assert code == 0
    assert report[0].startswith(f"{PAGE_ID}: FAILED (")
    assert report[0].endswith("), not scored")
    assert "score " not in report[0]
    assert "concepts" not in report[0]
    assert report[-2] == f"mean n/a over 0 of 1 pages prompt {PROMPT_VERSION}"


def test_mean_counts_only_scored_pages(tmp_path: Path) -> None:
    fixtures = _fixtures(tmp_path)
    _write_page(fixtures / BAD_PAGE_ID, PAGE_TEXT)
    out = tmp_path / "report.txt"

    code = SCAN_EVAL.main(
        ["--config", str(EXAMPLE_PATH), "--fixtures", str(fixtures), "--out", str(out)],
        make_router=lambda _cfg: cast(Router, _FailOnPage(TRUTH_REPLY, BAD_PAGE_ID)),
    )

    report = out.read_text(encoding="utf-8").splitlines()
    assert code == 0
    assert report[0].startswith(f"{PAGE_ID}: score 100.0 ")
    assert report[1].startswith(f"{BAD_PAGE_ID}: FAILED (")
    assert report[-2] == f"mean 100.0 over 1 of 2 pages prompt {PROMPT_VERSION}"


def test_long_paragraph_is_cut_at_line_ends_and_packed(tmp_path: Path) -> None:
    _, max_bytes = _example_limits()
    paragraph = "\n".join(
        f"Line {number} explains one step of the rubber duck method in plain words."
        for number in range(1, 81)
    )

    pieces = SCAN_EVAL._page_blocks("area", paragraph, 1, max_bytes)

    assert len(pieces) > 1
    for piece in pieces:
        _assert_fits(piece, max_bytes)
    assert all(line in paragraph.split("\n") for piece in pieces for line in piece.split("\n"))
    assert _words(pieces) == _words([paragraph])


def test_long_single_line_is_cut_at_a_space(tmp_path: Path) -> None:
    _, max_bytes = _example_limits()
    line = " ".join(f"word{number}" for number in range(1, 1000))

    pieces = SCAN_EVAL._page_blocks("area", line, 1, max_bytes)

    assert len(pieces) > 1
    for piece in pieces:
        _assert_fits(piece, max_bytes)
    assert _words(pieces) == _words([line])


def test_non_ascii_paragraph_is_cut_by_the_byte_cap_only(tmp_path: Path) -> None:
    _, max_bytes = _example_limits()
    paragraph = "中" * 2000

    pieces = SCAN_EVAL._page_blocks("area", paragraph, 1, max_bytes)

    assert len(pieces) > 1
    for piece in pieces:
        _assert_fits(piece, max_bytes)
        assert len(piece) < SCAN_EVAL.BLOCK_CHARS
    assert "".join(pieces) == paragraph


def test_block_chars_equals_extension_chunk_chars() -> None:
    source = (REPO_ROOT / "extension" / "src" / "scanner.ts").read_text(encoding="utf-8")
    match = re.search(r"export const CHUNK_CHARS = (\d+);", source)

    assert match is not None
    assert SCAN_EVAL.BLOCK_CHARS == int(match.group(1))


@pytest.mark.parametrize("folder", FIXTURE_PAGES, ids=[folder.name for folder in FIXTURE_PAGES])
def test_fixture_page_blocks_fit_both_limits(folder: Path) -> None:
    min_chars, max_bytes = _example_limits()
    text = (folder / "page.md").read_text(encoding="utf-8")

    for block in SCAN_EVAL._page_blocks(folder.name, text, min_chars, max_bytes):
        _assert_fits(block, max_bytes)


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


class FakeCloudProvider:
    """A ClientProvider stand-in: every vision call answers the reply with the given output tokens."""

    def __init__(self, output_tokens: int | None) -> None:
        self.output_tokens = output_tokens

    def complete_vision(self, system: str, user: str, images: object) -> Completion:
        usage = None if self.output_tokens is None else TokenUsage(output_tokens=self.output_tokens)
        return Completion(text=TRUTH_REPLY, usage=usage)


def _example_max_tokens() -> int:
    return int(load_config(EXAMPLE_PATH).get("relay", "max_tokens"))


def _run_cloud(tmp_path: Path, output_tokens: int | None) -> tuple[int, list[str]]:
    provider = cast(ClientProvider, FakeCloudProvider(output_tokens))
    return _run(tmp_path, SCAN_EVAL._CloudRoute(provider, _example_max_tokens()))


def test_reply_at_max_tokens_is_counted_as_cut(tmp_path: Path) -> None:
    _, report = _run_cloud(tmp_path, _example_max_tokens())

    assert report[0].endswith(" cut 1")
    assert report[-1] == "replies cut at max_tokens: 1"


def test_reply_below_max_tokens_is_not_counted_as_cut(tmp_path: Path) -> None:
    _, report = _run_cloud(tmp_path, _example_max_tokens() - 1)

    assert " cut " not in report[0]
    assert report[-1] == "replies cut at max_tokens: 0"


def test_reply_with_no_usage_is_counted_apart(tmp_path: Path) -> None:
    _, report = _run_cloud(tmp_path, None)

    assert " cut " not in report[0]
    assert report[-1] == "replies cut at max_tokens: 0 (1 replies reported no usage)"


def test_zero_token_reply_is_counted_as_no_usage(tmp_path: Path) -> None:
    _, report = _run_cloud(tmp_path, 0)

    assert " cut " not in report[0]
    assert report[-1] == "replies cut at max_tokens: 0 (1 replies reported no usage)"


def test_plain_router_reports_cut_as_unknown(tmp_path: Path) -> None:
    _, report = _run(tmp_path, FakeRouter(reply=TRUTH_REPLY))

    assert " cut " not in report[0]
    assert report[-1] == "replies cut at max_tokens: unknown"
