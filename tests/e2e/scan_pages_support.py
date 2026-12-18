"""Shared helpers for the scan page fixtures: load a page folder and run one page through parser and hook.

A page folder under tests/fixtures/scan_pages/<id>/ holds page.md, truth.json and lines.txt. run_page
parses the lines with parse_scan and stores the rows with scan_graph_output_hook, the same path a real
scan takes after the worker posts its output. Nothing here calls a model.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import psycopg
from kata_core.graph.job_kinds import SCAN_GRAPH_KIND
from kata_core.graph.scan_output import scan_graph_output_hook
from kata_core.jobs.queue import claim_next, enqueue, get_job
from kata_worker.handlers.scan_graph import PROMPT_VERSION
from kata_worker.scan_lines import parse_scan

FIXTURE_DIR = Path(__file__).resolve().parents[1] / "fixtures" / "scan_pages"
ENGINE = "fixture-model"
LEASE_NOW = datetime(2026, 1, 1, 12, 0, 0, tzinfo=UTC)
LEASE_SECONDS = 60


@dataclass(frozen=True, slots=True)
class PageFixture:
    """One page folder: the page text, the expected stored result and the D10 lines."""

    page_id: str
    page_text: str
    truth: dict[str, Any]
    lines: str


def load_page(page_id: str) -> PageFixture:
    folder = FIXTURE_DIR / page_id
    truth: dict[str, Any] = json.loads((folder / "truth.json").read_text(encoding="utf-8"))
    return PageFixture(
        page_id=page_id,
        page_text=(folder / "page.md").read_text(encoding="utf-8"),
        truth=truth,
        lines=(folder / "lines.txt").read_text(encoding="utf-8"),
    )


def run_page(conn: psycopg.Connection[Any], user_id: int, page: PageFixture) -> dict[str, Any]:
    """Store one scan of the page for the user and return the rewritten job output."""
    payload = json.dumps(
        {
            "page_key": page.page_id,
            "url": page.truth["url"],
            "title": page.truth["source"],
            "text": page.page_text,
        }
    )
    job_id = enqueue(conn, user_id, payload, kind=SCAN_GRAPH_KIND)
    job = claim_next(conn, user_id, LEASE_NOW, LEASE_SECONDS, kinds=(SCAN_GRAPH_KIND,))
    assert job is not None and job.id == job_id
    parsed = parse_scan(page.lines)
    scan_graph_output_hook(
        conn,
        job,
        {
            "rows": parsed["rows"],
            "bad_lines": parsed["bad_lines"],
            "prompt_version": PROMPT_VERSION,
            "engine": ENGINE,
        },
    )
    stored = get_job(conn, job.id, user_id)
    assert stored is not None and stored.output is not None
    return stored.output
