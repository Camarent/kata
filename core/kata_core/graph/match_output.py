"""Scan match output hook: check the reply of a `scan.match` job. The worker already applied it.

The worker judges the candidate pairs and writes the answers itself, then posts
`{concept_id, candidates, counts, prompt_version}` as the job output. This hook stores nothing; it
only rejects a body of the wrong shape with ValueError, so the core fails the job and stores no output.
"""

from __future__ import annotations

from typing import Any

import psycopg

from kata_core.jobs.queue import Job

MATCH_OUTPUT_KEYS = frozenset({"concept_id", "candidates", "counts", "prompt_version"})
# The one entry of `counts` that is a flag, not a number (run_match in the worker's scan_match).
FLAG_COUNT = "name_hit"


def _is_int(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def match_output_hook(
    conn: psycopg.Connection[Any],
    job: Job,
    output: dict[str, Any],
) -> None:
    """Check that a `scan.match` output has the posted shape and types.

    Raises ValueError when a key is missing or extra, or a value has the wrong type. Writes nothing.
    """
    if set(output) != MATCH_OUTPUT_KEYS:
        raise ValueError(f"scan.match output needs exactly the keys {sorted(MATCH_OUTPUT_KEYS)}")
    concept_id = output["concept_id"]
    if not _is_int(concept_id) or concept_id < 1:
        raise ValueError("scan.match output concept_id must be an integer of at least 1")
    candidates = output["candidates"]
    if not isinstance(candidates, list) or not all(_is_int(item) for item in candidates):
        raise ValueError("scan.match output candidates must be a list of integers")
    counts = output["counts"]
    if not isinstance(counts, dict) or not all(
        isinstance(key, str) and (isinstance(value, bool) if key == FLAG_COUNT else _is_int(value))
        for key, value in counts.items()
    ):
        raise ValueError("scan.match output counts must map names to integers (name_hit: bool)")
    if not isinstance(output["prompt_version"], str) or not output["prompt_version"]:
        raise ValueError("scan.match output prompt_version must be a non-empty string")
