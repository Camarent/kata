"""Shared helpers for the scan page fixtures: load a page folder and run one page through parser and hook.

A page folder under tests/fixtures/scan_pages/<id>/ holds page.md, truth.json and lines.txt. run_page
parses the lines with parse_extraction_counted and stores the rows with extract_output_hook, the same
path a real scan takes after the worker posts its scan.extract output. The whole page is one block.
Nothing here calls a model.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import psycopg
from kata_core.jobs.queue import claim_next, enqueue, get_job
from kata_core.scan.extract import extract_output_hook
from kata_core.scan.job_kinds import SCAN_EXTRACT_KIND
from kata_core.storage.taxonomy import ensure_category, ensure_topic
from kata_worker.handlers.scan_extract import PROMPT_VERSION, parse_extraction_counted

FIXTURE_DIR = Path(__file__).resolve().parents[1] / "fixtures" / "scan_pages"
ENGINE = "fixture-model"
PAGE_BLOCK_ID = 1
CONCEPT_MARK = "(C) "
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


def _block_text(page_text: str) -> str:
    """The page text as the one block: the outline marks each concept with "(C) ", which the teachable
    filter reads as a copyright footer and drops the whole block. The marks are removed here only."""
    return page_text.replace(CONCEPT_MARK, "")


def _shared_topic(conn: psycopg.Connection[Any], topic_path: list[str]) -> tuple[int, int]:
    """Return (area_id, topic_id) of the shared topic named by the page's topic path."""
    area_id = ensure_category(conn, topic_path[0])
    return area_id, ensure_topic(conn, area_id, topic_path[-1], owner_user_id=None)


def run_page(conn: psycopg.Connection[Any], user_id: int, page: PageFixture) -> dict[str, Any]:
    """Store one scan of the page for the user and return the rewritten job output."""
    area_id, topic_id = _shared_topic(conn, page.truth["topic_path"])
    payload = json.dumps(
        {
            "area_id": area_id,
            "topic_id": topic_id,
            "page_key": page.page_id,
            "url": page.truth["url"],
            "title": page.truth["source"],
            "blocks": [{"id": PAGE_BLOCK_ID, "text": _block_text(page.page_text)}],
        }
    )
    job_id = enqueue(conn, user_id, payload, kind=SCAN_EXTRACT_KIND)
    job = claim_next(conn, user_id, LEASE_NOW, LEASE_SECONDS, kinds=(SCAN_EXTRACT_KIND,))
    assert job is not None and job.id == job_id
    blocks, bad_lines = parse_extraction_counted(page.lines)
    extract_output_hook(
        conn,
        job,
        {
            "blocks": blocks,
            "bad_lines": bad_lines,
            "prompt_version": PROMPT_VERSION,
            "engine": ENGINE,
        },
    )
    stored = get_job(conn, job.id, user_id)
    assert stored is not None and stored.output is not None
    return stored.output
