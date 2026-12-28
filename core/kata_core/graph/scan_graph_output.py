"""Scan graph output hook: check the reply of a `scan.graph` job. The worker already ran it.

The worker parses the page's tagged lines itself and posts
`{rows, bad_lines, prompt_version, engine}` as the job output. This hook stores nothing; it
only rejects a body of the wrong shape with ValueError, so the core fails the job and stores no output.
"""

from __future__ import annotations

from typing import Any

import psycopg

from kata_core.jobs.queue import Job

SCAN_GRAPH_KIND = "scan.graph"
GRAPH_OUTPUT_KEYS = frozenset({"rows", "bad_lines", "prompt_version", "engine"})


def _is_int(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def scan_graph_output_hook(
    conn: psycopg.Connection[Any],
    job: Job,
    output: dict[str, Any],
) -> None:
    """Check that a `scan.graph` output has the posted shape and types.

    Raises ValueError when a key is missing or extra, or a value has the wrong type. Writes nothing.
    """
    if set(output) != GRAPH_OUTPUT_KEYS:
        raise ValueError(f"scan.graph output needs exactly the keys {sorted(GRAPH_OUTPUT_KEYS)}")
    rows = output["rows"]
    if not isinstance(rows, list) or not all(
        isinstance(row, dict) and isinstance(row.get("kind"), str) and row["kind"] for row in rows
    ):
        raise ValueError("scan.graph output rows must be a list of row objects with a kind")
    if not _is_int(output["bad_lines"]) or output["bad_lines"] < 0:
        raise ValueError("scan.graph output bad_lines must be an integer of at least 0")
    if not isinstance(output["prompt_version"], str) or not output["prompt_version"]:
        raise ValueError("scan.graph output prompt_version must be a non-empty string")
    if not isinstance(output["engine"], str) or not output["engine"]:
        raise ValueError("scan.graph output engine must be a non-empty string")
