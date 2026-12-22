"""Job kind `tag`: tag the job text with the model, report the topic or fail the job."""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING

from kata_worker.core_client import CoreError
from kata_worker.model import SYSTEM_PROMPT, tag_fields
from kata_worker.model_retry import ask_lines
from kata_worker.providers.base import failure_detail, reason_code

if TYPE_CHECKING:
    from kata_worker.core_client import CoreClient, Job
    from kata_worker.providers.router import Router

KIND = "tag"
TAG_CLASS = "tag"

log = logging.getLogger(__name__)


def handle(job: Job, router: Router, client: CoreClient) -> None:
    """Tag one leased job; report its topic, or fail it when the model route or the reply fails."""
    try:
        result = ask_lines(router, TAG_CLASS, SYSTEM_PROMPT, job.payload, tag_fields)
        category, topic = result.value
    except CoreError:
        raise  # a ledger call failed inside the router: run_forever logs it and goes on
    except Exception as exc:  # noqa: BLE001 - a tagging bug must fail this job, not stop the worker
        log.warning("job %s failed while tagging: %s", job.id, exc)
        client.fail(job.id, reason_code(exc), failure_detail(exc))
        return
    log.info("job %s tagged by engine %s", job.id, result.engine)
    client.report(job.id, category, topic)
