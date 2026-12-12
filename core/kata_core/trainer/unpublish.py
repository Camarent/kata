"""Job kind `course.unpublish`: delete a course upstream on the learn platform.

The course delete route queues it after the local row is gone, with payload `{"learn_id": "..."}`.
The learn id is the one stored at creation, so a later `course_prefix` change does not re-address the course.
A failure is logged and the job ends ok: the local delete already happened and no user waits on this call.
"""

from __future__ import annotations

import json
import logging
from typing import Any

import httpx
import psycopg

from kata_core.config import process_config
from kata_core.jobs.queue import Job
from kata_core.learn.client import LearnError, learn_client

log = logging.getLogger(__name__)

KIND = "course.unpublish"


def handle(conn: psycopg.Connection[Any], job: Job) -> None:
    """Handler for `course.unpublish`: DELETE the course by its learn id; a learn error is only logged."""
    learn_id = _payload(job)
    cfg = process_config()
    # a malformed base_url raises InvalidURL
    try:
        with learn_client(cfg) as client:
            client.delete_learn_course(learn_id)
    except (LearnError, httpx.HTTPError, httpx.InvalidURL) as exc:
        log.warning("learn delete of course %s failed: %s", learn_id, exc)


def _payload(job: Job) -> str:
    """Read `{"learn_id": s}` from the job payload; the id is a non-empty string."""
    payload = json.loads(job.payload)
    learn_id = payload.get("learn_id") if isinstance(payload, dict) else None
    if not isinstance(learn_id, str) or not learn_id:
        raise ValueError(f"job {job.id}: payload needs a non-empty learn_id")
    return learn_id
