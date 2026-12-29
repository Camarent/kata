"""Study goals: a text goal of the caller, optionally linked to one of the caller's tracks.

A goal is never deleted: archiving sets `archived_at` and the row stays. Importing a track's concepts
resolves the track item labels with the shared resolver and links the matched concepts to the goal.
Unmatched labels are counted, never created. Every function takes the user id and filters on it, so a
goal or track of another user reads as missing.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

import psycopg

from kata_core.planning.tracks_store import get_track
from kata_core.study.concept_names import resolve_concept_names


class GoalError(Exception):
    """Base for goal store errors."""


class GoalNotFound(GoalError):
    """No goal with this id belongs to the user."""


class TrackNotFound(GoalError):
    """The track id is not a track of the user."""


class GoalHasNoTrack(GoalError):
    """The goal has no linked track, so there are no track concepts to import."""


@dataclass(frozen=True, slots=True)
class StudyGoal:
    id: int
    user_id: int
    text: str
    track_id: int | None
    created_at: datetime
    archived_at: datetime | None
    concept_ids: list[int] = field(default_factory=list)


@dataclass(frozen=True, slots=True)
class ImportResult:
    matched: int
    unmatched: int


_GOAL_COLUMNS = "id, user_id, text, track_id, created_at, archived_at"


def _goal(row: tuple[Any, ...], concept_ids: list[int]) -> StudyGoal:
    return StudyGoal(
        id=int(row[0]),
        user_id=int(row[1]),
        text=str(row[2]),
        track_id=None if row[3] is None else int(row[3]),
        created_at=row[4],
        archived_at=row[5],
        concept_ids=concept_ids,
    )


def _concepts_by_goal(conn: psycopg.Connection[Any], goal_ids: list[int]) -> dict[int, list[int]]:
    concepts: dict[int, list[int]] = {goal_id: [] for goal_id in goal_ids}
    if not goal_ids:
        return concepts
    rows = conn.execute(
        "SELECT goal_id, concept_id FROM study_goal_concepts WHERE goal_id = ANY(%s) "
        "ORDER BY goal_id, concept_id",
        (goal_ids,),
    ).fetchall()
    for goal_id, concept_id in rows:
        concepts[int(goal_id)].append(int(concept_id))
    return concepts


def create_goal(
    conn: psycopg.Connection[Any], user_id: int, text: str, track_id: int | None
) -> StudyGoal:
    """Store a goal of `user_id`. A `track_id` that is not the user's track raises TrackNotFound."""
    if track_id is not None and get_track(conn, user_id, track_id) is None:
        raise TrackNotFound(f"track {track_id} is not a track of user {user_id}")
    row = conn.execute(
        "INSERT INTO study_goals (user_id, text, track_id) VALUES (%s, %s, %s) "
        f"RETURNING {_GOAL_COLUMNS}",
        (user_id, text, track_id),
    ).fetchone()
    if row is None:
        raise RuntimeError("INSERT INTO study_goals returned no row")
    return _goal(row, [])


def list_goals(
    conn: psycopg.Connection[Any], user_id: int, include_archived: bool = False
) -> list[StudyGoal]:
    """The goals of `user_id` in creation order. Archived goals are listed only when asked."""
    archived_filter = "" if include_archived else " AND archived_at IS NULL"
    rows = conn.execute(
        f"SELECT {_GOAL_COLUMNS} FROM study_goals WHERE user_id = %s{archived_filter} "
        "ORDER BY created_at, id",
        (user_id,),
    ).fetchall()
    concepts = _concepts_by_goal(conn, [int(row[0]) for row in rows])
    return [_goal(row, concepts[int(row[0])]) for row in rows]


def archive_goal(conn: psycopg.Connection[Any], user_id: int, goal_id: int) -> StudyGoal:
    """Set `archived_at` on a goal of `user_id`. An archived goal keeps its first archive time.

    Raises GoalNotFound when the goal is missing or belongs to another user.
    """
    row = conn.execute(
        "UPDATE study_goals SET archived_at = COALESCE(archived_at, now()) "
        f"WHERE id = %s AND user_id = %s RETURNING {_GOAL_COLUMNS}",
        (goal_id, user_id),
    ).fetchone()
    if row is None:
        raise GoalNotFound(f"goal {goal_id} not found for user {user_id}")
    return _goal(row, _concepts_by_goal(conn, [goal_id])[goal_id])


def import_track_concepts(
    conn: psycopg.Connection[Any], user_id: int, goal_id: int
) -> ImportResult:
    """Link the concepts that the track labels of the goal's track match. Never creates a concept.

    Raises GoalNotFound for a missing or foreign goal, and GoalHasNoTrack when the goal has no track.
    """
    row = conn.execute(
        "SELECT track_id FROM study_goals WHERE id = %s AND user_id = %s",
        (goal_id, user_id),
    ).fetchone()
    if row is None:
        raise GoalNotFound(f"goal {goal_id} not found for user {user_id}")
    if row[0] is None:
        raise GoalHasNoTrack(f"goal {goal_id} has no track to import from")
    track = get_track(conn, user_id, int(row[0]))
    if track is None:
        raise GoalHasNoTrack(f"goal {goal_id} has no track to import from")
    resolution = resolve_concept_names(conn, user_id, [item.label for item in track.items])
    for concept_id in resolution.concept_ids:
        conn.execute(
            "INSERT INTO study_goal_concepts (goal_id, concept_id) VALUES (%s, %s) "
            "ON CONFLICT DO NOTHING",
            (goal_id, concept_id),
        )
    return ImportResult(matched=len(resolution.concept_ids), unmatched=resolution.unmatched)
