"""Scan graph output hook: check a `scan.graph` output and hand its rows to scan_rows.

The worker posts `{rows, bad_lines, prompt_version, engine}` for a `scan.graph` job. `rows` are the
D10 rows that `kata_worker.scan_lines` parses, in file order, and `engine` is the model name. The
job payload carries the page as `{page_key, url, title, text}`. This module checks the payload and
the output shape; scan_rows stores the rows and queues their match jobs.

A malformed output or job payload stores nothing.
"""

from __future__ import annotations

import json
from typing import Any

import psycopg

from kata_core.config import load_config
from kata_core.graph.scan_rows import check_row, part_match_limit, store_scan_rows
from kata_core.jobs.queue import Job, store_output

PAYLOAD_KEYS = ("page_key", "url", "title", "text")


class ScanOutputTypeError(ValueError):
    """A scan graph output with the wrong shape or types: a ValueError, the hook contract."""


def scan_graph_output_hook(
    conn: psycopg.Connection[Any],
    job: Job,
    output: dict[str, Any],
) -> None:
    """Store the rows of a `scan.graph` output and rewrite the job output with the counts.

    Raises ValueError when the payload or the output has a malformed shape or a name with nothing to
    compare. Raises LookupError when the job is not leased by its user. Nothing is stored then.
    """
    page = _page(job)
    rows, output_bad_lines, engine, prompt_version = _checked_output(output)
    match_limit = part_match_limit(page, int(load_config().get("scan", "max_match_jobs_per_scan")))
    with conn.transaction():
        stored = store_scan_rows(
            conn,
            job.user_id,
            page,
            rows,
            model=engine,
            prompt_version=prompt_version,
            match_limit=match_limit,
        )
        result = {
            "counts": stored.counts,
            "quote_missing": stored.quote_missing,
            "edge_missing": stored.edge_missing,
            "bad_lines": output_bad_lines + stored.bad_lines,
            "prompt_version": prompt_version,
            "source_id": stored.source_id,
            "page_key": page["page_key"],
            "match_job_ids": stored.match_job_ids,
        }
        if store_output(conn, job.id, job.user_id, result) is None:
            raise LookupError(f"job {job.id} of user {job.user_id} is not leased")


def _page(job: Job) -> dict[str, Any]:
    payload = json.loads(job.payload)
    if not isinstance(payload, dict) or not all(
        isinstance(payload.get(k), str) for k in PAYLOAD_KEYS
    ):
        raise ValueError(f"job {job.id}: payload needs page_key, url, title and text as strings")
    return payload


def _checked_output(output: dict[str, Any]) -> tuple[list[dict[str, Any]], int, str, str]:
    rows = output.get("rows")
    if not isinstance(rows, list):
        raise ScanOutputTypeError("scan graph output rows must be a list")
    bad_lines = output.get("bad_lines")
    if not isinstance(bad_lines, int) or isinstance(bad_lines, bool) or bad_lines < 0:
        raise ValueError("scan graph output bad_lines must be a count of 0 or more")
    engine = output.get("engine")
    prompt_version = output.get("prompt_version")
    if not isinstance(engine, str) or not isinstance(prompt_version, str):
        raise ScanOutputTypeError("scan graph output needs engine and prompt_version as strings")
    for row in rows:
        check_row(row)
    return rows, bad_lines, engine, prompt_version
