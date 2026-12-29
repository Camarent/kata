"""Study reports: a user flags a concept or point as wrong. Its trust drops to provisional until reviewed.

A report keeps the trust it replaced (`prior_trust`). Reject restores that trust; accept keeps the
provisional trust. Rows are never deleted. A point with an open or accepted report is left out of
study sessions (see `reported_point_ids`). Only the reporter sees and reviews their reports.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Any, Literal

import psycopg

from kata_core.graph import identity
from kata_core.graph.points import set_row_trust

Entity = Literal["concept", "point"]
Status = Literal["open", "accepted", "rejected"]

_REPORT_COLUMNS = (
    "id, user_id, entity, entity_id, note, status, prior_trust, created_at, reviewed_at"
)


class ReportTargetNotFound(LookupError):
    """The reported concept or point does not exist or is not visible to the caller."""


class ReportNotFound(LookupError):
    """No report with this id belongs to the caller."""


class ReportStateError(ValueError):
    """The report is no longer open, so it cannot be reviewed again."""


@dataclass(frozen=True, slots=True)
class StudyReport:
    """One report row as the reporter sees it."""

    id: int
    user_id: int
    entity: Entity
    entity_id: int
    note: str
    status: Status
    prior_trust: str | None
    created_at: datetime
    reviewed_at: datetime | None


def _check_entity(entity: str) -> None:
    if entity not in ("concept", "point"):
        raise ValueError(f"report entity must be concept or point, got {entity!r}")


def _report_from_row(row: tuple[Any, ...]) -> StudyReport:
    return StudyReport(
        id=int(row[0]),
        user_id=int(row[1]),
        entity=row[2],
        entity_id=int(row[3]),
        note=row[4],
        status=row[5],
        prior_trust=row[6],
        created_at=row[7],
        reviewed_at=row[8],
    )


def _trust_of(conn: psycopg.Connection[Any], user_id: int, entity: str, entity_id: int) -> str:
    """Return the current trust of a visible concept or point, or raise ReportTargetNotFound.

    A point is visible when shared or owned by the caller. A concept has no owner column, so it is
    visible when the caller can see at least one of its points.
    """
    _check_entity(entity)
    if entity == "concept":
        trust = identity.visible_trust(conn, user_id, entity_id)
    else:
        row = conn.execute(
            "SELECT trust FROM kg_points WHERE id = %s AND (owner_user_id IS NULL OR owner_user_id = %s)",
            (entity_id, user_id),
        ).fetchone()
        trust = None if row is None else str(row[0])
    if trust is None:
        raise ReportTargetNotFound(f"{entity} {entity_id} not found for the caller")
    return trust


def _set_trust(
    conn: psycopg.Connection[Any], user_id: int, entity: str, entity_id: int, trust: str
) -> None:
    """Write the trust of a report target: concept rows through identity, point rows here."""
    if entity == "concept":
        identity.set_trust(conn, user_id, entity_id, trust)
    else:
        set_row_trust(conn, "kg_points", entity_id, trust)


def _prior_trust_for(
    conn: psycopg.Connection[Any], user_id: int, entity: str, entity_id: int
) -> str:
    """Return the trust to keep for a new report.

    The target is checked for visibility first. While an open or accepted report on the same target
    exists (from any user), the target already holds the provisional trust, so the earliest such
    report's `prior_trust` is the real trust; otherwise the current trust is kept.
    """
    current = _trust_of(conn, user_id, entity, entity_id)
    row = conn.execute(
        "SELECT prior_trust FROM study_reports WHERE entity = %s "
        "AND entity_id = %s AND status IN ('open', 'accepted') ORDER BY id LIMIT 1",
        (entity, entity_id),
    ).fetchone()
    if row is not None and row[0] is not None:
        return str(row[0])
    return current


def _lock_target(conn: psycopg.Connection[Any], user_id: int, entity: str, entity_id: int) -> None:
    """Lock the target row so concurrent reviews of one target run one after the other."""
    _check_entity(entity)
    if entity == "concept":
        identity.lock_concept(conn, user_id, entity_id)
    else:
        conn.execute("SELECT 1 FROM kg_points WHERE id = %s FOR UPDATE", (entity_id,)).fetchone()


def create_report(
    conn: psycopg.Connection[Any],
    user_id: int,
    entity: Entity,
    entity_id: int,
    note: str,
) -> StudyReport:
    """Open a report: drop the target's trust to provisional and keep the trust it had.

    Raises ReportTargetNotFound when the target is not visible to the caller.
    """
    _lock_target(conn, user_id, entity, entity_id)
    prior = _prior_trust_for(conn, user_id, entity, entity_id)
    _set_trust(conn, user_id, entity, entity_id, "provisional")
    row = conn.execute(
        "INSERT INTO study_reports (user_id, entity, entity_id, note, prior_trust) "
        f"VALUES (%s, %s, %s, %s, %s) RETURNING {_REPORT_COLUMNS}",
        (user_id, entity, entity_id, note, prior),
    ).fetchone()
    if row is None:
        raise RuntimeError("study report insert returned no row")
    return _report_from_row(row)


def list_reports(conn: psycopg.Connection[Any], user_id: int) -> list[StudyReport]:
    """Return the caller's reports, oldest first."""
    rows = conn.execute(
        f"SELECT {_REPORT_COLUMNS} FROM study_reports WHERE user_id = %s ORDER BY id",
        (user_id,),
    ).fetchall()
    return [_report_from_row(row) for row in rows]


def reported_point_ids(conn: psycopg.Connection[Any], user_id: int) -> set[int]:
    """Return the point ids the planner must leave out: points with an open or accepted report of the caller, and the points of a reported concept."""
    rows = conn.execute(
        "SELECT r.entity_id FROM study_reports r WHERE r.user_id = %s AND r.entity = 'point' "
        "AND r.status IN ('open', 'accepted') "
        "UNION SELECT p.id FROM study_reports r JOIN kg_points p ON p.concept_id = r.entity_id "
        "WHERE r.user_id = %s AND r.entity = 'concept' AND r.status IN ('open', 'accepted')",
        (user_id, user_id),
    ).fetchall()
    return {int(row[0]) for row in rows}


def _open_report(conn: psycopg.Connection[Any], user_id: int, report_id: int) -> StudyReport:
    row = conn.execute(
        f"SELECT {_REPORT_COLUMNS} FROM study_reports WHERE id = %s AND user_id = %s FOR UPDATE",
        (report_id, user_id),
    ).fetchone()
    if row is None:
        raise ReportNotFound(f"report {report_id} not found for the caller")
    report = _report_from_row(row)
    if report.status != "open":
        raise ReportStateError(f"report {report_id} is {report.status}, not open")
    return report


def accept_report(conn: psycopg.Connection[Any], user_id: int, report_id: int) -> StudyReport:
    """Accept an open report. The target keeps its provisional trust."""
    _open_report(conn, user_id, report_id)
    return _finish(conn, report_id, "accepted")


def reject_report(conn: psycopg.Connection[Any], user_id: int, report_id: int) -> StudyReport:
    """Reject an open report; restore the prior trust once no other report holds the target.

    While another open or accepted report (any user) remains on the target, trust stays provisional.
    """
    report = _open_report(conn, user_id, report_id)
    _lock_target(conn, user_id, report.entity, report.entity_id)
    finished = _finish(conn, report_id, "rejected")
    held = conn.execute(
        "SELECT 1 FROM study_reports WHERE entity = %s AND entity_id = %s "
        "AND status IN ('open', 'accepted') LIMIT 1",
        (report.entity, report.entity_id),
    ).fetchone()
    if held is None and report.prior_trust is not None:
        _set_trust(conn, user_id, report.entity, report.entity_id, report.prior_trust)
    return finished


def _finish(conn: psycopg.Connection[Any], report_id: int, status: Status) -> StudyReport:
    row = conn.execute(
        f"UPDATE study_reports SET status = %s, reviewed_at = now() WHERE id = %s "
        f"RETURNING {_REPORT_COLUMNS}",
        (status, report_id),
    ).fetchone()
    if row is None:
        raise RuntimeError(f"report {report_id} vanished during review")
    return _report_from_row(row)
