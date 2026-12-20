"""Study reports (task-10): trust drop and restore, planner exclusion, privacy, no deletes, review rights.

Runs against a real migrated Postgres scratch database; every test gets its own database.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

import psycopg
import pytest
from fastapi.testclient import TestClient
from kata_core.study.reports import (
    ReportTargetNotFound,
    accept_report,
    create_report,
    list_reports,
    reject_report,
    reported_point_ids,
)
from kata_core.study.quizzes import create_quiz
from kata_core.study.session import CandidatePoint, StudyProfile, plan_session
from support.oidc import bearer_and_user
from support.scratch_db import ScratchDatabase

NOW = datetime(2026, 12, 1, 9, 0, tzinfo=UTC)
USER_A = 1
USER_B = 2
PROFILE = StudyProfile(
    daily_cap=10,
    daily_minutes=60,
    seconds_per_item=20.0,
    interval_bias=1.0,
    target_retention=0.80,
)


def _seed_point(
    conn: psycopg.Connection[Any], owner: int | None = None, trust: str = "solid"
) -> tuple[int, int]:
    """Insert a concept and one point on it with the given trust; return (concept id, point id)."""
    concept = conn.execute(
        "INSERT INTO kg_concepts (name, norm_name) VALUES ('Cell', 'cell') RETURNING id"
    ).fetchone()
    assert concept is not None
    point = conn.execute(
        "INSERT INTO kg_points (concept_id, question, answer, priority, qtype, identity_key, "
        "owner_user_id, trust) VALUES (%s, 'q1', 'a', 'core', 'recall', 'k1', %s, %s) RETURNING id",
        (concept[0], owner, trust),
    ).fetchone()
    assert point is not None
    return int(concept[0]), int(point[0])


def _count(conn: psycopg.Connection[Any], sql_text: str) -> int:
    row = conn.execute(sql_text).fetchone()
    assert row is not None
    return int(row[0])


def _point_trust(conn: psycopg.Connection[Any], point_id: int) -> str:
    row = conn.execute("SELECT trust FROM kg_points WHERE id = %s", (point_id,)).fetchone()
    assert row is not None
    return str(row[0])


def _plan_ids(conn: psycopg.Connection[Any], point_id: int, user_id: int = USER_A) -> list[str]:
    """Plan a session for one new point, marked reported when the user has reported it."""
    reported = reported_point_ids(conn, user_id)
    candidate = CandidatePoint(
        point_id=str(point_id),
        concept="Cell",
        priority=0,
        qtype="recall",
        owner=None,
        merged=False,
        reported=point_id in reported,
        state="new",
        next_review=None,
        retrievability=0.0,
    )
    planned = plan_session(
        user_id=str(user_id),
        candidates=[candidate],
        requires=[],
        known=[],
        profile=PROFILE,
        now=NOW,
    )
    return [point.point_id for point in planned]


def test_reported_point_is_left_out_of_plan_while_open_and_accepted(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _, point_id = _seed_point(conn)
        assert _plan_ids(conn, point_id) == [str(point_id)]
        report = create_report(conn, USER_A, "point", point_id, "wrong")
        assert _plan_ids(conn, point_id) == []
        accept_report(conn, USER_A, report.id)
        assert _plan_ids(conn, point_id) == []


def test_concept_report_hides_its_points_from_plan_and_quizzes_until_rejected(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        concept_id, point_id = _seed_point(conn)
        report = create_report(conn, USER_A, "concept", concept_id, "wrong")
        assert _plan_ids(conn, point_id) == []
        quiz = create_quiz(conn, USER_A, NOW)
        assert point_id not in {item.point_id for item in quiz.items}
        reject_report(conn, USER_A, report.id)
        assert _plan_ids(conn, point_id) == [str(point_id)]


def test_create_quiz_leaves_out_point_after_accept(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _, point_id = _seed_point(conn)
        report = create_report(conn, USER_A, "point", point_id, "wrong")
        accept_report(conn, USER_A, report.id)
        quiz = create_quiz(conn, USER_A, NOW)
        assert point_id not in {item.point_id for item in quiz.items}


def test_reject_puts_point_back_in_plan_and_restores_solid_trust(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _, point_id = _seed_point(conn, trust="solid")
        report = create_report(conn, USER_A, "point", point_id, "wrong")
        assert _point_trust(conn, point_id) == "provisional"
        reject_report(conn, USER_A, report.id)
        assert _point_trust(conn, point_id) == "solid"
        assert _plan_ids(conn, point_id) == [str(point_id)]
        versions = _count(
            conn,
            f"SELECT count(*) FROM kg_versions WHERE entity = 'point' "
            f"AND entity_id = {point_id} AND op = 'update'",
        )
        assert versions == 2


def test_two_reports_on_one_point_restore_solid_when_both_rejected(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _, point_id = _seed_point(conn, trust="solid")
        first = create_report(conn, USER_A, "point", point_id, "wrong")
        second = create_report(conn, USER_A, "point", point_id, "still wrong")
        assert _point_trust(conn, point_id) == "provisional"
        reject_report(conn, USER_A, first.id)
        reject_report(conn, USER_A, second.id)
        assert _point_trust(conn, point_id) == "solid"


def test_two_users_report_one_shared_point_and_both_reject_restores_solid(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        _, point_id = _seed_point(conn, trust="solid")
        by_a = create_report(conn, USER_A, "point", point_id, "wrong")
        by_b = create_report(conn, USER_B, "point", point_id, "wrong too")
        assert by_b.prior_trust == "solid"
        reject_report(conn, USER_A, by_a.id)
        reject_report(conn, USER_B, by_b.id)
        assert _point_trust(conn, point_id) == "solid"


def test_reject_keeps_provisional_while_another_users_report_is_open(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _, point_id = _seed_point(conn, trust="solid")
        by_a = create_report(conn, USER_A, "point", point_id, "wrong")
        create_report(conn, USER_B, "point", point_id, "wrong too")
        reject_report(conn, USER_A, by_a.id)
        assert _point_trust(conn, point_id) == "provisional"


def test_create_locks_the_target_before_it_reads_the_trust(
    db: ScratchDatabase, monkeypatch: pytest.MonkeyPatch
) -> None:
    from kata_core.study import reports

    calls: list[str] = []
    real_lock = reports._lock_target
    real_prior = reports._prior_trust_for

    def lock(*args: Any, **kwargs: Any) -> None:
        calls.append("lock")
        real_lock(*args, **kwargs)

    def prior(*args: Any, **kwargs: Any) -> str:
        calls.append("read")
        return real_prior(*args, **kwargs)

    monkeypatch.setattr(reports, "_lock_target", lock)
    monkeypatch.setattr(reports, "_prior_trust_for", prior)
    with db.connect() as conn:
        _, point_id = _seed_point(conn, trust="solid")
        create_report(conn, USER_A, "point", point_id, "wrong")
    assert calls == ["lock", "read"]


def test_already_provisional_point_keeps_provisional_prior_trust(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _, point_id = _seed_point(conn, trust="provisional")
        report = create_report(conn, USER_A, "point", point_id, "wrong")
        assert report.prior_trust == "provisional"
        reject_report(conn, USER_A, report.id)
        assert _point_trust(conn, point_id) == "provisional"


def test_note_is_visible_only_to_the_reporter(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _, point_id = _seed_point(conn)
        create_report(conn, USER_A, "point", point_id, "secret note")
        assert [r.note for r in list_reports(conn, USER_A)] == ["secret note"]
        assert list_reports(conn, USER_B) == []
        assert reported_point_ids(conn, USER_B) == set()


def test_no_report_row_or_graph_row_is_deleted(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        _, point_id = _seed_point(conn)
        first = create_report(conn, USER_A, "point", point_id, "one")
        second = create_report(conn, USER_A, "point", point_id, "two")
        accept_report(conn, USER_A, first.id)
        reject_report(conn, USER_A, second.id)
        assert _count(conn, "SELECT count(*) FROM study_reports") == 2
        assert _count(conn, "SELECT count(*) FROM kg_points") == 1
        assert _count(conn, "SELECT count(*) FROM kg_concepts") == 1


def test_user_b_cannot_review_user_a_report_over_the_api(
    client: TestClient, db: ScratchDatabase
) -> None:
    _, headers_a = bearer_and_user(db, "alice")
    _, headers_b = bearer_and_user(db, "bob")
    with db.connect() as conn:
        _, point_id = _seed_point(conn)
    created = client.post(
        "/v1/study/reports",
        json={"entity": "point", "entity_id": point_id, "note": "wrong"},
        headers=headers_a,
    )
    assert created.status_code == 201, created.text
    report_id = created.json()["id"]

    accept = client.post(f"/v1/study/reports/{report_id}/accept", headers=headers_b)
    reject = client.post(f"/v1/study/reports/{report_id}/reject", headers=headers_b)
    assert accept.status_code == 404
    assert reject.status_code == 404

    own = client.get("/v1/study/reports", headers=headers_a).json()
    assert [r["status"] for r in own] == ["open"]
    assert client.get("/v1/study/reports", headers=headers_b).json() == []


def test_second_user_cannot_report_private_point_already_reported_by_its_owner(
    db: ScratchDatabase,
) -> None:
    with db.connect() as conn:
        _, point_id = _seed_point(conn, owner=USER_B)
        create_report(conn, USER_B, "point", point_id, "owner reports")
        with pytest.raises(ReportTargetNotFound):
            create_report(conn, USER_A, "point", point_id, "intruder")
        assert _count(conn, "SELECT count(*) FROM study_reports") == 1
        assert _point_trust(conn, point_id) == "provisional"


def test_concept_report_needs_a_point_the_caller_can_see(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        concept_id, _ = _seed_point(conn, owner=USER_B)
        before = conn.execute(
            "SELECT trust FROM kg_concepts WHERE id = %s", (concept_id,)
        ).fetchone()
        assert before is not None
        with pytest.raises(ReportTargetNotFound):
            create_report(conn, USER_A, "concept", concept_id, "not mine")
        with pytest.raises(ReportTargetNotFound):
            create_report(conn, USER_A, "concept", concept_id + 1000, "no such concept")
        assert _count(conn, "SELECT count(*) FROM study_reports") == 0
        after = conn.execute(
            "SELECT trust FROM kg_concepts WHERE id = %s", (concept_id,)
        ).fetchone()
        assert after == before


def test_concept_with_a_shared_point_can_be_reported(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        concept_id, _ = _seed_point(conn, trust="solid")
        report = create_report(conn, USER_A, "concept", concept_id, "wrong concept")
        assert report.prior_trust is not None
        reject_report(conn, USER_A, report.id)
        row = conn.execute("SELECT trust FROM kg_concepts WHERE id = %s", (concept_id,)).fetchone()
        assert row is not None
        assert str(row[0]) == report.prior_trust


def test_api_cannot_report_a_point_the_caller_cannot_see(
    client: TestClient, db: ScratchDatabase
) -> None:
    alice_id, _ = bearer_and_user(db, "alice")
    _, headers_b = bearer_and_user(db, "bob")
    with db.connect() as conn:
        _, private_point = _seed_point(conn, owner=alice_id)
    resp = client.post(
        "/v1/study/reports",
        json={"entity": "point", "entity_id": private_point, "note": ""},
        headers=headers_b,
    )
    assert resp.status_code == 404
