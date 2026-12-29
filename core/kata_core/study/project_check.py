"""Project check event (study): one build attempt per named concept, and known built when the check passed.

The payload comes from a `project.check` event: project, check, concepts, passed, exit_code and
duration_ms. Concept names resolve through `resolve_concept_names`; names that match nothing are
counted and create no concept row. A passed check sets each resolved concept to known with
confidence built and basis build. A failed check writes its attempts and never changes known state.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime
from typing import Any, TypeGuard

import psycopg

from kata_core.study.attempts import NewAttempt, write_attempt
from kata_core.study.concept_names import ConceptResolution, resolve_concept_names
from kata_core.study.known import set_known
from kata_core.study.scheduler import Verdict

PROJECT_CHECK_MODE = "build"
PROJECT_CHECK_GRADER = "check"
PROJECT_CHECK_QTYPE = "project"
PROJECT_CHECK_REASON = "project_check"
PASSED_STATE = "known"
PASSED_CONFIDENCE = "built"
PASSED_BASIS = "build"


@dataclass(frozen=True, slots=True)
class ProjectCheck:
    """A parsed `project.check` payload. `concepts` holds the raw names, not yet resolved."""

    project: str
    check: str
    concepts: list[str]
    passed: bool
    exit_code: int
    duration_ms: int


def _is_int(value: object) -> TypeGuard[int]:
    return isinstance(value, int) and not isinstance(value, bool)


def parse_project_check(payload: Mapping[str, Any]) -> ProjectCheck | None:
    """Return the ProjectCheck for `payload`, or None when any field is missing or has the wrong type."""
    project = payload.get("project")
    check = payload.get("check")
    concepts = payload.get("concepts")
    passed = payload.get("passed")
    exit_code = payload.get("exit_code")
    duration_ms = payload.get("duration_ms")
    if not isinstance(project, str) or not isinstance(check, str):
        return None
    if not isinstance(concepts, list) or not all(isinstance(name, str) for name in concepts):
        return None
    if not isinstance(passed, bool) or not _is_int(exit_code):
        return None
    if not _is_int(duration_ms) or duration_ms < 0:
        return None
    return ProjectCheck(
        project=project,
        check=check,
        concepts=concepts,
        passed=passed,
        exit_code=exit_code,
        duration_ms=duration_ms,
    )


def record_project_check(
    conn: psycopg.Connection[Any],
    user_id: int,
    payload: Mapping[str, Any],
    at: datetime,
) -> ConceptResolution | None:
    """Store the attempts and known state of one project check for `user_id`.

    Returns the resolution (matched concept ids and the unmatched name count), or None when the
    payload is malformed: then nothing is written and the caller goes on with the batch.
    """
    check = parse_project_check(payload)
    if check is None:
        return None
    resolution = resolve_concept_names(conn, user_id, check.concepts)
    verdict: Verdict = "correct" if check.passed else "wrong"
    for concept_id in resolution.concept_ids:
        attempt_id = write_attempt(
            conn,
            NewAttempt(
                user_id=user_id,
                mode=PROJECT_CHECK_MODE,
                qtype=PROJECT_CHECK_QTYPE,
                verdict=verdict,
                grader=PROJECT_CHECK_GRADER,
                at=at,
                concept_id=concept_id,
                asked=check.check,
                answer=f"exit code {check.exit_code}",
                duration_ms=check.duration_ms,
            ),
        )
        if check.passed:
            set_known(
                conn,
                user_id,
                concept_id,
                PASSED_STATE,
                PASSED_CONFIDENCE,
                PASSED_BASIS,
                PROJECT_CHECK_REASON,
                attempt_id,
            )
    return resolution
