"""Pull loop: take one job from the core and hand it to the handler of its kind.

The handlers come from kata_worker.handlers; the loop claims only the kinds it has a handler for.
The poll interval comes from the [worker] section; the loop sleeps only when no job was pending.
"""

from __future__ import annotations

import http.client
import logging
import threading
from collections.abc import Mapping

from kata_core.config import Config
from kata_core.modelhost.spec import KINDS as MODELHOST_KINDS

from kata_worker.core_client import (
    EXAM_KIND_IMPORT,
    EXAM_KIND_PAGE,
    CoreClient,
    CoreError,
    ExamAnalysisItem,
)
from kata_worker.handlers import (
    Handler,
    exam_mode_analyse,
    exam_mode_extract,
    exam_mode_import,
    load_handlers,
)
from kata_worker.modelhost.section import MODELHOST_SECTION
from kata_worker.providers.router import Router, build_router
from kata_worker.user_context import current_job_user

HANDLERS: Mapping[str, Handler] = load_handlers()

CONTROL_KEY = "control_enabled"

log = logging.getLogger(__name__)


def claimable_handlers(cfg: Config) -> Mapping[str, Handler]:
    """The handlers this worker claims: the modelhost control kinds only when [modelhost] control_enabled is true.

    The VM worker and the GPU-PC worker share one queue, so a worker without control must not lease
    a control job meant for the GPU-PC worker.
    """
    if cfg.get(MODELHOST_SECTION, CONTROL_KEY):
        return HANDLERS
    return {kind: handle for kind, handle in HANDLERS.items() if kind not in MODELHOST_KINDS}


def _lease_lane_item(client: CoreClient) -> ExamAnalysisItem | None:
    """The question lane first; the file import lane only when the question lane is empty."""
    item = client.next_exam_analysis()
    if item is None:
        item = client.next_exam_import()
    return item


def run_once(
    client: CoreClient,
    router: Router,
    handlers: Mapping[str, Handler] = HANDLERS,
    poll_lane: bool = False,
) -> bool:
    """Handle one queued job, or one exam question on a lane pass; True when one was handled, False when idle.

    A pass polls exactly one route, so an idle pass costs one HTTP request: the default pass polls
    the job route, a lane pass (poll_lane=True) polls the exam lane instead.
    """
    if poll_lane:
        try:
            item = _lease_lane_item(client)
        except (CoreError, OSError, http.client.HTTPException) as exc:
            # A broken lane route must not starve the job path: log it and report the pass idle,
            # so run_forever polls the job route next.
            log.warning("exam analysis lane poll failed: %s", exc)
            return False
        if item is None:
            return False
        with current_job_user(item.user_id), client.serving_exam(item.ticket):
            if item.kind == EXAM_KIND_IMPORT:
                exam_mode_import.handle_import(item, router, client)
            elif item.kind == EXAM_KIND_PAGE:
                exam_mode_extract.handle_page(item, router, client)
            else:
                exam_mode_analyse.handle_item(item, router, client)
        return True
    job = client.next_job(tuple(sorted(handlers)))
    if job is None:
        return False
    handler = handlers.get(job.kind)
    if handler is None:
        log.warning("job %s has kind %r with no handler: failing it", job.id, job.kind)
        client.fail(job.id)
        return True
    with current_job_user(job.user_id), client.serving(job.id, job.lease_expires_at):
        handler(job, router, client)
    return True


def run_forever(cfg: Config, stop_event: threading.Event) -> None:
    """Pull and tag jobs until stop_event is set; wait the poll interval only when idle.

    Each pass polls one route, so an idle pass costs one HTTP request: the job route by default,
    the exam lane on the pass after the job route came back empty.
    """
    client = CoreClient(cfg)
    router = build_router(cfg, client)
    poll_interval = float(cfg.get("worker", "poll_interval_seconds"))
    handlers = claimable_handlers(cfg)
    poll_lane = False
    while not stop_event.is_set():
        try:
            handled = run_once(client, router, handlers, poll_lane=poll_lane)
        except (CoreError, OSError, http.client.HTTPException) as exc:
            log.warning("core call failed: %s", exc)
            handled = False
        if not handled:
            poll_lane = not poll_lane
            stop_event.wait(poll_interval)
        else:
            poll_lane = False
