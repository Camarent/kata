"""Pull loop: take one job from the core and hand it to the handler of its kind.

The handlers come from kata_worker.handlers; the loop claims only the kinds it has a handler for.
The poll interval comes from the [worker] section; the loop sleeps only when no job was pending.
"""

from __future__ import annotations

import http.client
import logging
import threading
from collections.abc import Mapping
from concurrent.futures import Future, ThreadPoolExecutor

from kata_core.config import Config
from kata_core.modelhost.spec import KINDS as MODELHOST_KINDS

from kata_worker.core_client import (
    EXAM_KIND_IMPORT,
    EXAM_KIND_PAGE,
    CoreClient,
    CoreError,
    ExamAnalysisItem,
    Job,
)
from kata_worker.handlers import (
    Handler,
    exam_mode_analyse,
    exam_mode_extract,
    exam_mode_import,
    load_handlers,
)
from kata_worker.handlers.scan_extract import KIND as SCAN_EXTRACT_KIND
from kata_worker.handlers.scan_extract import SCAN_CLASS as SCAN_EXTRACT_CLASS
from kata_worker.modelhost.section import MODELHOST_SECTION
from kata_worker.providers.client import LOCAL_TARGET
from kata_worker.providers.router import Router, build_router
from kata_worker.user_context import current_job_user

HANDLERS: Mapping[str, Handler] = load_handlers()

CONTROL_KEY = "control_enabled"
# [worker] setting: scan.extract jobs at once on the local target. Read as 1..EXTRACT_CONCURRENCY_CAP.
EXTRACT_CONCURRENCY_KEY = "extract_concurrency"
EXTRACT_CONCURRENCY_CAP = 4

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
        with current_job_user(item.user_id), client.serving_exam():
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


def extract_concurrency(cfg: Config) -> int:
    """The scan.extract pool size: [worker] extract_concurrency, clamped to 1..EXTRACT_CONCURRENCY_CAP."""
    value = int(cfg.get("worker", EXTRACT_CONCURRENCY_KEY))
    return min(max(value, 1), EXTRACT_CONCURRENCY_CAP)


def _run_extract_job(job: Job, handler: Handler, router: Router, client: CoreClient) -> None:
    """Handle one scan.extract job on a pool thread: the job user and binding are set on this thread.

    A handler error is logged here and ends only this job; the other pool threads and the loop go on.
    """
    try:
        with current_job_user(job.user_id), client.serving(job.id, job.lease_expires_at):
            handler(job, router, client)
    except Exception:
        log.exception("scan.extract job %s failed on the pool", job.id)


class _ExtractPool:
    """Runs scan.extract jobs on threads, at most `size` at once; the loop leases only when a slot is free."""

    def __init__(self, size: int, handler: Handler) -> None:
        self._size = size
        self._handler = handler
        self._executor = ThreadPoolExecutor(max_workers=size, thread_name_prefix="scan-extract")
        self._running: set[Future[None]] = set()

    def has_free_slot(self) -> bool:
        self._running = {future for future in self._running if not future.done()}
        return len(self._running) < self._size

    def handle(self, job: Job, router: Router, client: CoreClient) -> None:
        """The handler a pass sees for scan.extract: hands the leased job to a pool thread and returns."""
        self._running.add(
            self._executor.submit(_run_extract_job, job, self._handler, router, client)
        )

    def shutdown(self) -> None:
        self._executor.shutdown(wait=True)


def _one_pass(
    client: CoreClient,
    router: Router,
    handlers: Mapping[str, Handler],
    pool: _ExtractPool | None,
    poll_lane: bool,
) -> bool:
    """One pass, one route: the job route leases only the kinds the pass can take now.

    With a pool, scan.extract stays in the kinds while a slot is free and leaves them when the pool is
    full, so the loop never leases a job it cannot start. With no kind left the pass polls the exam lane.
    """
    if pool is None:
        return run_once(client, router, handlers, poll_lane=poll_lane)
    if pool.has_free_slot():
        pass_handlers: Mapping[str, Handler] = {**handlers, SCAN_EXTRACT_KIND: pool.handle}
    else:
        pass_handlers = {
            kind: handle for kind, handle in handlers.items() if kind != SCAN_EXTRACT_KIND
        }
    return run_once(client, router, pass_handlers, poll_lane=poll_lane or not pass_handlers)


def run_forever(cfg: Config, stop_event: threading.Event) -> None:
    """Pull and tag jobs until stop_event is set; wait the poll interval only after two idle passes.

    Each pass polls one route, so an idle pass costs one HTTP request: the job route by default,
    and when the job route is idle the exam lane runs at once. The loop waits the poll interval
    after both routes came back empty, or after a pass raised. scan.extract jobs run on a pool
    of extract_concurrency threads only when the scan_extract target is local; a cloud target keeps
    one job at a time.
    """
    client = CoreClient(cfg)
    router = build_router(cfg, client)
    poll_interval = float(cfg.get("worker", "poll_interval_seconds"))
    handlers = claimable_handlers(cfg)
    pool: _ExtractPool | None = None
    if SCAN_EXTRACT_KIND in handlers and router.target_of(SCAN_EXTRACT_CLASS) == LOCAL_TARGET:
        pool = _ExtractPool(extract_concurrency(cfg), handlers[SCAN_EXTRACT_KIND])
    poll_lane = False
    try:
        while not stop_event.is_set():
            raised = False
            try:
                handled = _one_pass(client, router, handlers, pool, poll_lane)
            except (CoreError, OSError, http.client.HTTPException) as exc:
                log.warning("core call failed: %s", exc)
                handled = False
                raised = True
            if handled:
                poll_lane = False
            elif not poll_lane and not raised:
                # job route idle: the exam lane is polled at once, with no wait in between
                poll_lane = True
            else:
                # both routes idle, or a pass raised: wait, then poll the job route again
                poll_lane = False
                stop_event.wait(poll_interval)
    finally:
        if pool is not None:
            pool.shutdown()
