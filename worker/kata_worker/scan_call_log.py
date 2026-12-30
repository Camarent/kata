"""Count the model calls of one scan job and log one line for it.

CallLog wraps the router a scan handler gets: it has the same `route` signature, counts every call (a call that
raises too) with its request and reply bytes. The line holds no page text and no reply text.
"""

from __future__ import annotations

import json
import logging
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any

from kata_worker.chunk import request_bytes
from kata_worker.providers.base import TokenUsage
from kata_worker.providers.router import Routed

if TYPE_CHECKING:
    from kata_worker.core_client import Job
    from kata_worker.model_retry import ModelRouter

log = logging.getLogger(__name__)


@dataclass(slots=True)
class ModelUse:
    """The calls made to one model by one job, and the tokens they reported."""

    calls: int = 0
    input_tokens: int = 0
    output_tokens: int = 0


@dataclass(slots=True)
class CallLog:
    """The router of one job, with the counts of the calls made through it and their token use."""

    router: ModelRouter
    calls: int = 0
    request_bytes: int = 0
    reply_bytes: int = 0
    by_model: dict[str, ModelUse] = field(default_factory=dict)

    def route(self, task_class: str, system: str, user: str, *, skip_local: bool = False) -> Routed:
        """Route the request; count it first, so a call that raises is counted too."""
        self.calls += 1
        self.request_bytes += request_bytes(system, user)
        try:
            routed = self.router.route(task_class, system, user, skip_local=skip_local)
        except Exception:
            self._tally(None)
            raise
        self.reply_bytes += len(routed.reply.encode())
        self._tally(routed.usage)
        return routed

    def _tally(self, usage: TokenUsage | None) -> None:
        """Add one call to its model's row; a call with no reported usage counts with zero tokens under ""."""
        model = usage.model if usage is not None else ""
        use = self.by_model.setdefault(model, ModelUse())
        use.calls += 1
        if usage is not None:
            use.input_tokens += usage.input_tokens
            use.output_tokens += usage.output_tokens

    def usage_rows(self) -> list[dict[str, Any]]:
        """The job's usage as output rows, one per model, sorted by model name."""
        return [
            {
                "model": model,
                "calls": use.calls,
                "input_tokens": use.input_tokens,
                "output_tokens": use.output_tokens,
            }
            for model, use in sorted(self.by_model.items())
        ]


def _block_id(blocks: Any) -> int | str | None:
    """The id of the first block of a payload's `blocks` list, or None when there is none."""
    if not isinstance(blocks, list) or not blocks or not isinstance(blocks[0], dict):
        return None
    block_id = blocks[0].get("id")
    if isinstance(block_id, bool) or not isinstance(block_id, (int, str)):
        return None
    return block_id


def part_of(payload: str) -> int | str:
    """The part of a job: the payload's `part.index` when an integer, else its first block id, else 0.

    A payload that is not JSON, or not an object, gives 0; this never raises.
    """
    try:
        data = json.loads(payload)
    except ValueError:
        return 0
    if not isinstance(data, dict):
        return 0
    part = data.get("part")
    index = part.get("index") if isinstance(part, dict) else None
    if isinstance(index, int) and not isinstance(index, bool):
        return index
    block_id = _block_id(data.get("blocks"))
    return 0 if block_id is None else block_id


def log_scan_job(kind: str, job: Job, counts: CallLog) -> None:
    """Log the one line of a scan job: its part, model calls and request and reply bytes."""
    log.info(
        "scan part kind=%s job=%s part=%s calls=%d request_bytes=%d reply_bytes=%d",
        kind,
        job.id,
        part_of(job.payload),
        counts.calls,
        counts.request_bytes,
        counts.reply_bytes,
    )
