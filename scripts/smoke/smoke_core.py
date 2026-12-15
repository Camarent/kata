"""Smoke core: model allow-list, usage reader and transport, case runner and report line.

Nothing here opens a network connection or reads a server model key. A case runs through a
`Completer`, a plain callable `complete(system, user) -> str` that the caller supplies; tests pass
a fake. A reply or a secret never reaches a report line beyond a 200-character excerpt, and the
secret is masked before the excerpt is cut.
"""

from __future__ import annotations

import json
from collections.abc import Callable, Collection, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol

import httpx
from kata_core.config import Config
from kata_core.relay.contract import NeutralRequest, NeutralResult, Target
from kata_worker.handlers.course import COURSE_SYSTEM_PROMPT, parse_drafts
from kata_worker.handlers.scan_classify import SCAN_SYSTEM_PROMPT as SCAN_CLASSIFY_SYSTEM_PROMPT
from kata_worker.handlers.scan_classify import parse_classification
from kata_worker.handlers.scan_extract import SCAN_SYSTEM_PROMPT as SCAN_EXTRACT_SYSTEM_PROMPT
from kata_worker.handlers.scan_extract import parse_extraction
from kata_worker.handlers.syllabus import SYLLABUS_SYSTEM_PROMPT, parse_modules
from kata_worker.json_repair import parse_model_json
from kata_worker.model import strip_fence

SMOKE_SECTION = "smoke"
ALLOWED_KEY = "allowed_models"
LIST_SEPARATOR = ","
EXCERPT_CHARS = 200
SECRET_MASK = "[key]"
PASS = "PASS"
FAIL = "FAIL"
SMOKE_TASK_CLASS = "smoke"

REPO_ROOT = Path(__file__).resolve().parents[2]
DATA_DIR = Path(__file__).resolve().parent / "data"
DEFAULT_CASES = DATA_DIR / "cases.json"

# Case entries name a system prompt by its constant; the runner sends the prompt text itself.
PROMPTS: dict[str, str] = {
    "COURSE_SYSTEM_PROMPT": COURSE_SYSTEM_PROMPT,
    "SYLLABUS_SYSTEM_PROMPT": SYLLABUS_SYSTEM_PROMPT,
    "SCAN_CLASSIFY_SYSTEM_PROMPT": SCAN_CLASSIFY_SYSTEM_PROMPT,
    "SCAN_EXTRACT_SYSTEM_PROMPT": SCAN_EXTRACT_SYSTEM_PROMPT,
}


def _syllabus_modules(reply: str) -> object:
    """Decode the reply the way ask_json does, then check the modules shape."""
    data, _repaired = parse_model_json(reply)
    return parse_modules(data)


# Shape check per task class for JSON replies; other JSON cases only need json.loads to pass.
SHAPE_CHECKS: dict[str, Callable[[str], object]] = {
    "generate_course": lambda reply: parse_drafts(parse_model_json(reply)[0]),
    "extract_syllabus": _syllabus_modules,
    "scan_classify": parse_classification,
    # parse_extraction reads decoded data, so decode the reply the way the handler does.
    "scan_extract": lambda reply: parse_extraction(parse_model_json(reply)[0]),
}


class SmokeError(Exception):
    """The smoke inputs or the cases file are unusable. Names the problem, never a reply."""


class SmokeRefused(Exception):
    """The model is not on the [smoke] allow-list. Refused before any request is sent."""


class CompletionError(Exception):
    """The completer could not answer one case. The case is a FAIL; the run goes on."""


class Completer(Protocol):
    def __call__(self, system: str, user: str) -> str: ...


class DevAnswerer(Protocol):
    """The model object of scripts/dev/dev_client.py: answers one NeutralRequest with a result dict."""

    def answer(self, request: NeutralRequest) -> dict[str, Any]: ...


def allowed_models(config: Config) -> frozenset[str]:
    """The model ids the smoke run may call: the comma list at [smoke] allowed_models."""
    raw = str(config.get(SMOKE_SECTION, ALLOWED_KEY))
    return frozenset(name.strip() for name in raw.split(LIST_SEPARATOR) if name.strip())


def check_model(model: str, allowed: Collection[str]) -> None:
    """Raise SmokeRefused unless `model` is one of the allowed ids."""
    if model not in allowed:
        raise SmokeRefused(f"model {model} is not on the smoke allow-list")


@dataclass(frozen=True)
class ReplyUsage:
    """The token counts one reply reported: its input side and its output side."""

    input_tokens: int
    output_tokens: int


UsageReader = Callable[[httpx.Response], ReplyUsage | None]


def _tokens(usage: dict[str, object], key: str) -> int | None:
    """One non-negative int from the usage block; None when absent, not an int, or negative."""
    value = usage.get(key)
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        return None
    return value


def openai_reply_usage(response: httpx.Response) -> ReplyUsage | None:
    """Read an OpenAI-style `usage` block (prompt_tokens, completion_tokens); None when missing or malformed."""
    try:
        body = response.json()
    except ValueError:
        return None
    usage = body.get("usage") if isinstance(body, dict) else None
    if not isinstance(usage, dict):
        return None
    prompt = _tokens(usage, "prompt_tokens")
    completion = _tokens(usage, "completion_tokens")
    if prompt is None or completion is None:
        return None
    return ReplyUsage(input_tokens=prompt, output_tokens=completion)


class UsageTransport(httpx.BaseTransport):
    """Wraps an inner transport and keeps the token usage of each reply, in call order.

    `read_usage` picks the usage format of the reply, for example `openai_reply_usage`.
    """

    def __init__(self, inner: httpx.BaseTransport, read_usage: UsageReader) -> None:
        self._inner = inner
        self._read_usage = read_usage
        self.usage: list[ReplyUsage] = []

    def handle_request(self, request: httpx.Request) -> httpx.Response:
        response = self._inner.handle_request(request)
        response.read()
        found = self._read_usage(response)
        if found is not None:
            self.usage.append(found)
        return response

    def close(self) -> None:
        self._inner.close()


@dataclass(frozen=True)
class Case:
    id: str
    task_class: str
    system: str
    input_path: Path
    is_json: bool


@dataclass(frozen=True)
class CaseResult:
    case_id: str
    task_class: str
    passed: bool
    excerpt: str


def _case(raw: Any) -> Case:
    try:
        system = str(raw["system"])
        return Case(
            id=str(raw["id"]),
            task_class=str(raw["task_class"]),
            system=PROMPTS.get(system, system),
            input_path=REPO_ROOT / str(raw["input"]),
            is_json=bool(raw["json"]),
        )
    except (KeyError, TypeError) as exc:
        raise SmokeError(f"bad case entry: {exc}") from exc


def load_cases(path: Path = DEFAULT_CASES) -> list[Case]:
    """Read the case list. Input paths are relative to the repo root."""
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise SmokeError(f"cannot read cases {path}: {exc}") from exc
    raw_cases = data.get("cases") if isinstance(data, dict) else None
    if not isinstance(raw_cases, list):
        raise SmokeError(f"cases file {path} has no cases list")
    return [_case(raw) for raw in raw_cases]


def excerpt(text: str, secret: str = "") -> str:
    """The first EXCERPT_CHARS characters of `text`, with `secret` masked out first."""
    masked = text.replace(secret, SECRET_MASK) if secret else text
    return masked[:EXCERPT_CHARS]


def _json_ok(text: str) -> object:
    return json.loads(strip_fence(text))


def shape_ok(case: Case, reply: str) -> bool:
    """A reply passes when it is non-empty and, for a JSON case, parses with the task's shape."""
    if not reply.strip():
        return False
    if not case.is_json:
        return True
    check = SHAPE_CHECKS.get(case.task_class, _json_ok)
    try:
        check(reply)
    except (ValueError, TypeError):
        return False
    return True


def dev_completer(model: DevAnswerer, target: Target, max_tokens: int) -> Completer:
    """Adapt a dev client model object to a Completer: one NeutralRequest per case, the reply text back.

    The model's own error type is not importable here, so any failure of `answer` becomes a
    CompletionError: one failed case, not a stopped run.
    """

    def complete(system: str, user: str) -> str:
        request = NeutralRequest(
            v=2,
            target=target,
            task_class=SMOKE_TASK_CLASS,
            system=system,
            user=user,
            max_tokens=max_tokens,
        )
        try:
            result = NeutralResult.model_validate(model.answer(request))
        except Exception as err:
            raise CompletionError(f"model failed the case: {err}") from err
        if result.engine != target:
            raise CompletionError(f"model answered for {result.engine}, call is for {target}")
        return result.text

    return complete


def run_case(case: Case, complete: Completer) -> CaseResult:
    """Run one case through `complete`; a CompletionError is a FAIL whose excerpt names the error."""
    user = case.input_path.read_text(encoding="utf-8")
    try:
        reply = complete(case.system, user)
    except CompletionError as exc:
        return CaseResult(
            case_id=case.id, task_class=case.task_class, passed=False, excerpt=excerpt(str(exc))
        )
    return CaseResult(
        case_id=case.id,
        task_class=case.task_class,
        passed=shape_ok(case, reply),
        excerpt=excerpt(reply),
    )


def run_cases(cases: Sequence[Case], complete: Completer) -> list[CaseResult]:
    """Run the cases in order and return one result per case."""
    return [run_case(case, complete) for case in cases]


def format_line(result: CaseResult) -> str:
    """One report line: verdict, task class, excerpt as JSON text."""
    verdict = PASS if result.passed else FAIL
    return (
        f"{result.case_id} {verdict} class={result.task_class} excerpt={json.dumps(result.excerpt)}"
    )


@dataclass(frozen=True)
class TimedResult:
    """One timed case on a local model: token counts from the reply, seconds from the caller's clock."""

    case_id: str
    task_class: str
    prompt_tokens: int
    completion_tokens: int
    seconds: float
    passed: bool
    reason: str
    excerpt: str

    @property
    def tokens_per_second(self) -> float:
        """Completion tokens per second; 0.0 when no time was measured."""
        return self.completion_tokens / self.seconds if self.seconds > 0 else 0.0


def format_timed_line(result: TimedResult) -> str:
    """One timed report line; reason and excerpt are JSON text, the excerpt cut to EXCERPT_CHARS."""
    verdict = PASS if result.passed else FAIL
    return (
        f"{result.case_id} {verdict} class={result.task_class} "
        f"prompt_tokens={result.prompt_tokens} completion_tokens={result.completion_tokens} "
        f"seconds={result.seconds:.2f} tokens_per_s={result.tokens_per_second:.1f} "
        f"reason={json.dumps(result.reason)} "
        f"excerpt={json.dumps(result.excerpt[:EXCERPT_CHARS])}"
    )


@dataclass(frozen=True)
class ModelSummary:
    model: str
    cases: int
    passes: int
    mean_seconds: float
    mean_tokens_per_second: float


def summarize_model(model: str, results: Sequence[TimedResult]) -> ModelSummary:
    """Summary of one model's timed cases; with no cases the counts are 0 and the means 0.0."""
    count = len(results)
    if count == 0:
        return ModelSummary(
            model=model, cases=0, passes=0, mean_seconds=0.0, mean_tokens_per_second=0.0
        )
    return ModelSummary(
        model=model,
        cases=count,
        passes=sum(1 for result in results if result.passed),
        mean_seconds=sum(result.seconds for result in results) / count,
        mean_tokens_per_second=sum(result.tokens_per_second for result in results) / count,
    )
