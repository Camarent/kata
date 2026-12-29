"""Score the current scan prompt on the scan page fixtures (owner run).

Each page folder holds `page.md` (the page text) and `truth.json` (what a correct scan stores). The
worker handler kata_worker.handlers.scan_extract runs one job per blank-line block of the page text that
passes kata_core.scan.teachable, with the router `main` is given; it is the handler's own prompt that is
scored, never a copy. A block over BLOCK_CHARS characters or over the relay byte cap is cut into several
jobs. The tests pass a fake router; the __main__ block passes the cloud target.
Usage: .venv/bin/python scripts/scan_eval.py [--config PATH] [--out PATH] [--fixtures DIR]
Prints one line per page: each part of the score, or FAILED and not scored, plus the count of replies cut
at max_tokens when above 0. Then the mean over the scored pages with the prompt version, then the total
of cut replies.
"""

from __future__ import annotations

import argparse
import itertools
import json
import os
import re
import sys
from collections.abc import Callable, Generator, Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol, cast, runtime_checkable

from kata_core.config import CONFIG_ENV, Config, load_config
from kata_core.graph.normalise import norm
from kata_core.scan.teachable import teachable
from kata_worker.chunk import longest_fit, request_bytes
from kata_worker.config import worker_config
from kata_worker.core_client import CoreClient, Job
from kata_worker.handlers import scan_extract
from kata_worker.providers.client import CLOUD_TARGET, ClientProvider
from kata_worker.providers.router import Routed, Router
from kata_worker.scan_lines import Row

DEFAULT_FIXTURES = Path(__file__).resolve().parents[1] / "tests" / "fixtures" / "scan_pages"
# Weight of each part of the page score; the weights sum to 100.
WEIGHTS: dict[str, int] = {
    "concepts": 35,
    "points": 20,
    "quotes": 20,
    "claims": 5,
    "mentions": 10,
    "contexts": 10,
}
# A history context counts when one stored context row holds this share of its words.
CONTEXT_WORD_SHARE = 0.6
# Longest block sent as one job, in characters. It mirrors CHUNK_CHARS in extension/src/scanner.ts, the block size of the extension block scanner.
BLOCK_CHARS = 2600
# Failure code of a page whose failed job gave no reason code, so the report never prints "None".
NO_FAILURE_CODE = "unknown"

RouterFactory = Callable[[Config], Router]


@dataclass(frozen=True, slots=True)
class PageTruth:
    """What a correct scan stores for one page."""

    concepts: tuple[str, ...]
    points_min: int
    points_max: int
    claim_count: int
    mentions: tuple[str, ...]
    contexts: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class ReplyCounts:
    """The replies a counting router answered: `cut` reached max_tokens, `no_usage` reported no usage."""

    cut: int
    no_usage: int


@runtime_checkable
class _CountingRouter(Protocol):
    """A router that counts its replies, as the cloud route does. A plain Router does not."""

    cut: int
    no_usage: int


@dataclass(frozen=True, slots=True)
class PageResult:
    """The score of one page: the fraction 0 to 1 of each part, and the total out of 100.

    A failed page has `failure` set to its error code and is not scored; its parts are zero.
    `counts` holds the replies the page added to the router; None when the router does not count.
    """

    page_id: str
    parts: Mapping[str, float]
    total: float
    failure: str | None
    counts: ReplyCounts | None


class _Capture:
    """Stands in for the core client: keeps the output of the one job, or the code it failed with."""

    def __init__(self) -> None:
        self.result: Mapping[str, Any] | None = None
        self.failure: str | None = None

    def output(self, job_id: int, obj: Mapping[str, Any]) -> None:
        self.result = obj

    def fail(self, job_id: int, error: str | None = None, detail: Any = None) -> None:
        self.result = None
        self.failure = error


def _load_truth(path: Path) -> PageTruth:
    data = json.loads(path.read_text(encoding="utf-8"))
    points = data["points"]
    return PageTruth(
        concepts=tuple(data["concepts"]),
        points_min=int(points["min"]),
        points_max=int(points["max"]),
        claim_count=int(data["claims"]["count"]),
        mentions=tuple(data["mentions"]),
        contexts=tuple(data["history_contexts"]),
    )


def _f1(predicted: set[str], expected: set[str]) -> float:
    """F1 of two name sets; full when both are empty."""
    if not predicted and not expected:
        return 1.0
    hits = len(predicted & expected)
    if hits == 0:
        return 0.0
    precision = hits / len(predicted)
    recall = hits / len(expected)
    return 2 * precision * recall / (precision + recall)


def _points_part(count: int, low: int, high: int) -> float:
    """Full inside the truth range; else the ratio to the nearest bound."""
    if low <= count <= high:
        return 1.0
    if count < low:
        return count / low
    return high / count


def _rows_of(rows: Sequence[Row], kind: str) -> list[Row]:
    return [row for row in rows if row.get("kind") == kind]


def _context_part(expected: Sequence[str], rows: Sequence[Row]) -> float:
    """Share of the expected history contexts that one stored context row covers."""
    if not expected:
        return 1.0
    stored = [set(norm(str(row["text"])).split()) for row in _rows_of(rows, "context")]
    found = 0
    for context in expected:
        words = set(norm(context).split())
        if words and any(
            len(words & row_words) / len(words) >= CONTEXT_WORD_SHARE for row_words in stored
        ):
            found += 1
    return found / len(expected)


def score_page(truth: PageTruth, page_text: str, rows: Sequence[Row]) -> dict[str, float]:
    """The fraction 0 to 1 of each part of the page score, from the rows the handler stored."""
    points = _rows_of(rows, "point")
    quotes = [norm(str(point["quote"])) for point in points]
    page = norm(page_text)
    claims = sum(1 for point in points if point.get("claim_source") is not None)
    claim_low, claim_high = sorted((claims, truth.claim_count))
    return {
        "concepts": _f1(
            {norm(str(row["name"])) for row in _rows_of(rows, "concept")},
            {norm(name) for name in truth.concepts},
        ),
        "points": _points_part(len(points), truth.points_min, truth.points_max),
        "quotes": sum(1 for quote in quotes if quote in page) / len(quotes) if quotes else 0.0,
        "claims": 1.0 if claim_high == 0 else claim_low / claim_high,
        "mentions": _f1(
            {norm(str(row["name"])) for row in _rows_of(rows, "mentioned")},
            {norm(name) for name in truth.mentions},
        ),
        "contexts": _context_part(truth.contexts, rows),
    }


def _total(parts: Mapping[str, float]) -> float:
    return sum(WEIGHTS[part] * parts[part] for part in WEIGHTS)


def _request_payload(area: str, block_text: str) -> str:
    """The job payload the handler gets for one block of a page."""
    return json.dumps(
        {
            "area": area,
            "topic": area,
            "blocks": [{"id": 1, "text": block_text}],
            "known": [],
        }
    )


def _block_fits(area: str, max_bytes: int) -> Callable[[str], bool]:
    """Whether a piece of the page fits both limits: BLOCK_CHARS characters, and max_bytes as one request."""

    def fits(piece: str) -> bool:
        request = request_bytes(scan_extract.SCAN_SYSTEM_PROMPT, _request_payload(area, piece))
        return len(piece) <= BLOCK_CHARS and request <= max_bytes

    return fits


def _longest_prefix(text: str, fits: Callable[[str], bool]) -> int:
    return longest_fit(len(text), lambda length: fits(text[:length]))


def _cut_point(head: str) -> int:
    """Where to cut a head that does not fit whole: after its last line end, else at its last space, else at its end."""
    for separator in ("\n", " "):
        index = head.rfind(separator)
        if index > 0:
            return index
    return len(head)


def _cut_paragraph(paragraph: str, fits: Callable[[str], bool]) -> list[str]:
    """Pieces of one paragraph that each fit: whole lines packed together, a long line cut at a space."""
    pieces: list[str] = []
    rest = paragraph.strip()
    while rest:
        if fits(rest):
            pieces.append(rest)
            break
        end = _longest_prefix(rest, fits)
        if end == 0:
            raise ValueError("one character of the page does not fit the block limits")
        cut = _cut_point(rest[:end])
        pieces.append(rest[:cut].strip())
        rest = rest[cut:].strip()
    return pieces


def _page_blocks(area: str, text: str, min_chars: int, max_bytes: int) -> list[str]:
    """The pieces of the page text, in page order, that fit both limits and pass the teachable check."""
    fits = _block_fits(area, max_bytes)
    pieces = [
        piece
        for paragraph in re.split(r"\n\s*\n", text)
        for piece in _cut_paragraph(paragraph, fits)
    ]
    return [piece for piece in pieces if teachable(piece, min_chars)[0]]


def _rows_of_result(result: Mapping[str, Any]) -> list[Row]:
    """One concept row per concept of each output block, plus the row lines of every output block."""
    rows: list[Row] = []
    for block in result["blocks"]:
        rows.extend({"kind": "concept", "name": concept["name"]} for concept in block["concepts"])
        rows.extend(cast(list[Row], block["rows"]))
    return rows


def _run_page(
    job_ids: Iterator[int], folder: Path, router: Router, min_chars: int, max_bytes: int
) -> PageResult:
    """Run the worker handler on each piece of one page, one job per piece. A page with a failed job is not scored.

    Job ids come from `job_ids`, a counter shared by every page, so they never overlap across pages.
    """
    text = (folder / "page.md").read_text(encoding="utf-8")
    truth = _load_truth(folder / "truth.json")
    counts_before = _counts_of(router)
    rows: list[Row] = []
    failure: str | None = None
    for block_text in _page_blocks(folder.name, text, min_chars, max_bytes):
        job = Job(
            id=next(job_ids),
            payload=_request_payload(folder.name, block_text),
            kind=scan_extract.KIND,
        )
        capture = _Capture()
        scan_extract.handle(job, router, cast(CoreClient, capture))
        if capture.result is None:
            # reason_code may return None for a failure; the report still needs a code.
            failure = capture.failure or NO_FAILURE_CODE
            break
        rows.extend(_rows_of_result(capture.result))
    if failure is not None:
        parts = {part: 0.0 for part in WEIGHTS}
    else:
        parts = score_page(truth, text, rows)
    counts = _page_counts(counts_before, _counts_of(router))
    return PageResult(
        page_id=folder.name, parts=parts, total=_total(parts), failure=failure, counts=counts
    )


def _counts_of(router: Router) -> ReplyCounts | None:
    """The router's running reply counts; None when the router does not count."""
    if not isinstance(router, _CountingRouter):
        return None
    return ReplyCounts(cut=router.cut, no_usage=router.no_usage)


def _page_counts(before: ReplyCounts | None, after: ReplyCounts | None) -> ReplyCounts | None:
    """The replies one page added to a counting router; None when the router does not count."""
    if before is None or after is None:
        return None
    return ReplyCounts(cut=after.cut - before.cut, no_usage=after.no_usage - before.no_usage)


def _page_line(result: PageResult) -> str:
    if result.failure is not None:
        line = f"{result.page_id}: FAILED ({result.failure}), not scored"
    else:
        line = f"{result.page_id}: score {result.total:.1f} " + " ".join(
            f"{part} {result.parts[part]:.2f}" for part in WEIGHTS
        )
    if result.counts is not None and result.counts.cut > 0:
        line += f" cut {result.counts.cut}"
    return line


def _cut_line(results: Sequence[PageResult]) -> str:
    counted = [result.counts for result in results if result.counts is not None]
    if not counted:
        return "replies cut at max_tokens: unknown"
    line = f"replies cut at max_tokens: {sum(counts.cut for counts in counted)}"
    no_usage = sum(counts.no_usage for counts in counted)
    if no_usage > 0:
        line += f" ({no_usage} replies reported no usage)"
    return line


def _report_lines(results: Sequence[PageResult]) -> list[str]:
    lines = [_page_line(result) for result in results]
    scored = [result for result in results if result.failure is None]
    mean = f"{sum(result.total for result in scored) / len(scored):.1f}" if scored else "n/a"
    lines.append(
        f"mean {mean} over {len(scored)} of {len(results)} pages prompt {scan_extract.PROMPT_VERSION}"
    )
    lines.append(_cut_line(results))
    return lines


@contextmanager
def _config_env(path: Path | None) -> Generator[None]:
    """Point KATA_CONFIG at the given config, so the handler's worker_config() reads it; then restore."""
    if path is None:
        yield
        return
    previous = os.environ.get(CONFIG_ENV)
    os.environ[CONFIG_ENV] = str(path)
    worker_config.cache_clear()
    try:
        yield
    finally:
        if previous is None:
            os.environ.pop(CONFIG_ENV, None)
        else:
            os.environ[CONFIG_ENV] = previous
        worker_config.cache_clear()


class _CloudRoute:
    """The router's route call, answered by the cloud target: the one method the handler uses.

    Counts each reply: `cut` when its output reached max_tokens, `no_usage` when it reported
    no usage or zero output tokens.
    """

    def __init__(self, provider: ClientProvider, max_tokens: int) -> None:
        self._provider = provider
        self._max_tokens = max_tokens
        self.cut = 0
        self.no_usage = 0

    def route(self, task_class: str, system: str, user: str, *, skip_local: bool = False) -> Routed:
        completion = self._provider.complete_vision(system, user, ())
        if completion.usage is None or completion.usage.output_tokens == 0:
            # shortcut: 0 output tokens is read as "no counts sent" (extension namedModel);
            # revisit when the provider reports missing counts as usage None.
            self.no_usage += 1
        elif completion.usage.output_tokens >= self._max_tokens:
            self.cut += 1
        return Routed(reply=completion.text, engine="cloud")


def cloud_router(cfg: Config) -> Router:
    """The real router: every call goes to the cloud target. Built only by the __main__ block."""
    provider = ClientProvider(cfg, CoreClient(cfg), CLOUD_TARGET)
    return cast(Router, _CloudRoute(provider, int(cfg.get("relay", "max_tokens"))))


def _parse_args(argv: Sequence[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Score the current scan prompt on the page fixtures."
    )
    parser.add_argument("--config", type=Path, default=None)
    parser.add_argument("--out", type=Path, default=None, help="also write the report to this file")
    parser.add_argument("--fixtures", type=Path, default=DEFAULT_FIXTURES)
    return parser.parse_args(argv)


def main(argv: Sequence[str] | None = None, make_router: RouterFactory | None = None) -> int:
    args = _parse_args(argv)
    if make_router is None:
        print("scan_eval: no router factory given; no page was scored", file=sys.stderr)
        return 2
    cfg = load_config(args.config)
    min_chars = int(cfg.get("scan", "min_block_chars"))
    max_bytes = int(cfg.get("relay", "max_chunk_bytes"))
    folders = sorted(
        folder for folder in args.fixtures.iterdir() if (folder / "truth.json").is_file()
    )
    with _config_env(args.config):
        router = make_router(cfg)
        job_ids = itertools.count(1)
        results = [_run_page(job_ids, folder, router, min_chars, max_bytes) for folder in folders]
    lines = _report_lines(results)
    for line in lines:
        print(line)
    if args.out is not None:
        args.out.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(make_router=cloud_router))
