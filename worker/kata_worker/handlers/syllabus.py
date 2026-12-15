"""Job kind `syllabus.extract`: ask the router for course modules and post them as the job output, or fail the job."""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING, Any

from kata_worker.core_client import CoreError
from kata_worker.model_retry import ask_json
from kata_worker.providers.base import failure_detail, reason_code

if TYPE_CHECKING:
    from kata_worker.core_client import CoreClient, Job
    from kata_worker.providers.router import Router

KIND = "syllabus.extract"
SYLLABUS_CLASS = "extract_syllabus"
SYLLABUS_SYSTEM_PROMPT = (
    "You read a course syllabus for a trainer. Reply with one JSON object only, shaped as "
    '{"modules": [{"title": <text>, "body": <text>}]}. '
    "Give every module a non-empty title and a non-empty body. "
    "Keep the order of the syllabus and keep the language of the syllabus text in every title and body. "
    "Do not wrap the JSON in a code fence."
)

log = logging.getLogger(__name__)


def parse_modules(data: Any) -> list[dict[str, Any]]:
    """Check the decoded reply: an object whose `modules` list is non-empty and holds {title, body} objects.

    Each title and body is a string with some text in it. Raise TypeError on any other shape, so
    ask_json asks again. The JSON decode and the closer repair happen in ask_json.
    """
    if not isinstance(data, dict) or not isinstance(data.get("modules"), list):
        raise TypeError("reply is not an object with a modules list")
    modules: list[dict[str, Any]] = data["modules"]
    if not modules:
        raise TypeError("the modules list is empty")
    for module in modules:
        if not isinstance(module, dict):
            raise TypeError("a module in the reply is not an object")
        title = module.get("title")
        body = module.get("body")
        if not isinstance(title, str) or not title.strip():
            raise TypeError("a module in the reply lacks a text title")
        if not isinstance(body, str) or not body.strip():
            raise TypeError("a module in the reply lacks a text body")
    return modules


def handle(job: Job, router: Router, client: CoreClient) -> None:
    """Extract course modules for one leased job; post them as its output, or fail the job."""
    try:
        result = ask_json(
            router, SYLLABUS_CLASS, SYLLABUS_SYSTEM_PROMPT, job.payload, parse_modules
        )
    except CoreError:
        raise  # a ledger call failed inside the router: run_forever logs it and goes on
    except Exception as exc:  # noqa: BLE001 - a model or parse failure must fail this job, not stop the worker
        log.warning("job %s failed while extracting modules: %s", job.id, exc)
        client.fail(job.id, reason_code(exc), failure_detail(exc))
        return
    log.info(
        "job %s extracted %d modules by engine %s in %d attempts",
        job.id,
        len(result.value),
        result.engine,
        result.attempts,
    )
    client.output(job.id, {"modules": result.value})
