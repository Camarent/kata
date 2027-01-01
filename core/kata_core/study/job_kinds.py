"""Job kind `study.ask`, found by the job runner through `load_registry`.

The worker posts the model reply as `output["raw"]`. The output hook parses it with the purpose's
LINE_FIELDS and hands the lines to the module that owns the purpose. The modules are named in
PURPOSE_TARGETS and imported at dispatch time, so a module added later needs no change here.
"""

from __future__ import annotations

import importlib
import logging
from collections import Counter
from collections.abc import Mapping, Sequence
from typing import Any

import psycopg

from kata_core.jobs.queue import Job
from kata_core.jobs.runner import Handler, OutputHook
from kata_core.study.asks import (
    ASSISTANT,
    CHECK_GRADE,
    EXPLAIN_BACK,
    GRADE,
    REWRITE,
    STUDY_ASK_KIND,
    TRANSCRIPT,
    Ask,
    ask_from_job,
)
from kata_core.study.lines import ParsedLine, parse_reply
from kata_core.study.prompts import LINE_FIELDS

log = logging.getLogger(__name__)

# purpose -> (module, function) that takes (conn, ask, parsed_lines).
PURPOSE_TARGETS: Mapping[str, tuple[str, str]] = {
    REWRITE: ("kata_core.study.questions", "apply_reply"),
    GRADE: ("kata_core.study.grading", "apply_reply"),
    EXPLAIN_BACK: ("kata_core.study.explain_back", "apply_reply"),
    TRANSCRIPT: ("kata_core.study.transcripts", "apply_reply"),
    ASSISTANT: ("kata_core.study.assistant_reply", "apply_reply"),
    CHECK_GRADE: ("kata_core.study.tutor_check", "apply_reply"),
}

# Replies dropped because their purpose has no target, counted per purpose.
DROPPED_BY_PURPOSE: Counter[str] = Counter()


def dispatch_reply(
    conn: psycopg.Connection[Any],
    ask: Ask,
    raw: str,
    targets: Mapping[str, tuple[str, str]] = PURPOSE_TARGETS,
) -> bool:
    """Pass the parsed lines of `raw` to the target of `ask.purpose`. Return False when dropped.

    An unknown purpose is dropped without raising and counted in DROPPED_BY_PURPOSE.
    The target is imported here, at dispatch.
    """
    target = targets.get(ask.purpose)
    if target is None:
        DROPPED_BY_PURPOSE[ask.purpose] += 1
        return False
    module_name, function_name = target
    apply_reply = getattr(importlib.import_module(module_name), function_name)
    lines: Sequence[ParsedLine] = parse_reply(raw, LINE_FIELDS[ask.purpose]).lines
    apply_reply(conn, ask, lines)
    return True


def study_ask_output_hook(
    conn: psycopg.Connection[Any],
    job: Job,
    output: dict[str, Any],
) -> None:
    """Dispatch a `study.ask` reply by purpose. Raises TypeError when `raw` is not text."""
    ask = ask_from_job(job)
    raw = output.get("raw")
    if not isinstance(raw, str):
        raise TypeError(f"study ask job {job.id}: output needs the model reply as text in raw")
    if not dispatch_reply(conn, ask, raw):
        log.warning(
            "study ask job %s: purpose %r has no target, reply dropped", job.id, ask.purpose
        )


HANDLERS: dict[str, Handler] = {}
OUTPUT_HOOKS: dict[str, OutputHook] = {
    STUDY_ASK_KIND: study_ask_output_hook,
}
