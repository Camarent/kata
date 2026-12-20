"""Job kind `study.ask`: route a study prompt for one allowed task class and post the raw reply as the job output, or fail the job."""

from __future__ import annotations

import json
import logging
from typing import TYPE_CHECKING

from kata_worker.core_client import CoreError
from kata_worker.providers.base import failure_detail, reason_code

if TYPE_CHECKING:
    from kata_worker.core_client import CoreClient, Job
    from kata_worker.providers.router import Router

KIND = "study.ask"
# Task classes a study ask job may route. A class outside this set fails the job without a provider call.
STUDY_CLASSES = ("study_quick", "tutor")

log = logging.getLogger(__name__)


def read_request(payload: str) -> tuple[str, str]:
    """Read the `task_class` and `prompt` text core stored in the job payload.

    Raise TypeError when either field is missing or not text; `json.loads` raises ValueError on text that is not JSON.
    """
    data = json.loads(payload)
    if not isinstance(data, dict):
        raise TypeError("study payload is not an object")
    task_class = data.get("task_class")
    prompt = data.get("prompt")
    if not isinstance(task_class, str) or not isinstance(prompt, str):
        raise TypeError("study payload lacks a text task_class or prompt")
    return task_class, prompt


def handle(job: Job, router: Router, client: CoreClient) -> None:
    """Route the study prompt for one leased job; post the reply as its output, or fail the job."""
    try:
        task_class, prompt = read_request(job.payload)
        if task_class not in STUDY_CLASSES:
            raise ValueError(f"task class {task_class!r} is not a study class")
        routed = router.route(task_class, "", prompt)
    except CoreError:
        raise  # a ledger call failed inside the router: run_forever logs it and goes on
    except Exception as exc:  # noqa: BLE001 - a model or payload failure must fail this job, not stop the worker
        log.warning("job %s failed while asking study: %s", job.id, exc)
        client.fail(job.id, reason_code(exc), failure_detail(exc))
        return
    log.info("job %s study reply by engine %s", job.id, routed.engine)
    client.output(job.id, {"raw": routed.reply})
