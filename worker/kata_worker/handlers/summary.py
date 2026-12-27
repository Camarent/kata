"""Job kind `page.summary`: ask the router for a page summary and post the raw reply as the job output, or fail the job."""

from __future__ import annotations

import json
import logging
from typing import TYPE_CHECKING

from kata_core.summary.service import build_merge_prompt
from kata_worker.config import worker_config
from kata_worker.core_client import CoreError
from kata_worker.providers.base import failure_detail, reason_code

if TYPE_CHECKING:
    from kata_worker.core_client import CoreClient, Job
    from kata_worker.providers.router import Routed, Router

KIND = "page.summary"
SUMMARY_CLASS = "summary"
SUMMARY_SYSTEM_PROMPT = "Write the summary in the language of the page text."

log = logging.getLogger(__name__)


def read_prompts(payload: str) -> list[str]:
    """Read the marked prompts core stored in the job payload: `prompt`, or `prompts` in page order.

    Raise TypeError when the payload has neither; `json.loads` raises ValueError on text that is not JSON.
    """
    data = json.loads(payload)
    if not isinstance(data, dict):
        raise TypeError("summary payload lacks a text prompt")
    prompt = data.get("prompt")
    if isinstance(prompt, str):
        return [prompt]
    prompts = data.get("prompts")
    if isinstance(prompts, list) and prompts and all(isinstance(part, str) for part in prompts):
        return prompts
    raise TypeError("summary payload lacks a text prompt")


def handle(job: Job, router: Router, client: CoreClient) -> None:
    """Route each summary prompt of one leased job, then merge the part replies; post one reply, or fail the job.

    One prompt is one call and its reply is the output. Several prompts are sent in order, then one
    merge prompt built from the part replies, sized by `[relay] max_chunk_bytes`. One failed call fails the job.
    """
    cap = int(worker_config().get("relay", "max_chunk_bytes"))
    try:
        replies: list[Routed] = []
        for prompt in read_prompts(job.payload):
            if replies:
                client.renew_job_lease(job.id)  # the parts so far may have used up the lease
            replies.append(router.route(SUMMARY_CLASS, SUMMARY_SYSTEM_PROMPT, prompt))
        if len(replies) == 1:
            final = replies[0]
        else:
            client.renew_job_lease(job.id)
            final = router.route(
                SUMMARY_CLASS,
                SUMMARY_SYSTEM_PROMPT,
                build_merge_prompt([routed.reply for routed in replies], cap),
            )
    except CoreError:
        raise  # a ledger call failed inside the router: run_forever logs it and goes on
    except Exception as exc:  # noqa: BLE001 - a model or payload failure must fail this job, not stop the worker
        log.warning("job %s failed while summarising: %s", job.id, exc)
        client.fail(job.id, reason_code(exc), failure_detail(exc))
        return
    log.info("job %s summary reply by engine %s", job.id, final.engine)
    client.output(job.id, {"raw": final.reply})
