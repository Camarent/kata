"""The database side of the point visibility rule in `session.is_visible`."""

from __future__ import annotations

from typing import Any

import psycopg

from kata_core.study.session import CandidatePoint, is_visible


def point_visible_to(conn: psycopg.Connection[Any], user_id: int, point_id: int) -> bool:
    """True when `user_id` may see point `point_id` under the rule of `is_visible`.

    A point that does not exist is not visible. A report counts as the caller's only when the
    caller filed it, the same as in `load_candidates`.
    """
    row = conn.execute(
        "SELECT p.owner_user_id, p.merged_into IS NOT NULL, "
        "EXISTS (SELECT 1 FROM study_reports r WHERE "
        "((r.entity = 'point' AND r.entity_id = p.id) "
        "OR (r.entity = 'concept' AND r.entity_id = p.concept_id)) "
        "AND r.status IN ('open', 'accepted') AND r.user_id = %s) "
        "FROM kg_points p WHERE p.id = %s",
        (user_id, point_id),
    ).fetchone()
    if row is None:
        return False
    owner, merged, reported = row
    point = CandidatePoint(
        point_id=str(point_id),
        concept="",
        priority=0,
        qtype="",
        owner=None if owner is None else str(owner),
        merged=bool(merged),
        reported=bool(reported),
        state="new",
        next_review=None,
        retrievability=0.0,
    )
    return is_visible(point, str(user_id))
