"""Page quiz: questions built from the points of a scanned page, served by GET /quiz/mini and
answered by POST /quiz/answer, with no model call. Runs against a real migrated Postgres."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import date
from typing import Any

import psycopg
from fastapi.testclient import TestClient
from kata_core.api.app import create_app
from kata_core.api.deps import get_conn, get_validator
from kata_core.config import Config
from kata_core.graph.concepts import upsert_source
from kata_core.graph.contexts import upsert_context
from kata_core.planning.goals_store import add_source, create_goal
from kata_core.planning.tracks_store import create_track
from kata_core.quiz.allowlist import Tier, exams_allowed
from kata_core.quiz.page_quiz import build_page_questions, page_key_of
from kata_core.storage.quiz import MINI_QUIZ_MAX, put_questions, put_source
from kata_core.storage.quiz_sources import (
    TRUSTED,
    list_source_rows,
    request_pending,
    set_source_status,
)
from kata_core.study.reports import create_report
from support.concepts import seed_concept
from support.oidc import FakeOidcValidator, bearer_and_user
from support.scratch_db import ScratchDatabase

PAGE = "https://pages.example.org/guide/json"
PAGE_HOST = "pages.example.org"
ANSWERS = ["dump", "loads", "parse", "read"]
LICENCE = "Your page"


def _trust_host(db: ScratchDatabase, user_id: int, host: str) -> None:
    with db.connect() as conn:
        request_pending(conn, user_id, host)
        row_id = next(rid for rid, src in list_source_rows(conn, user_id) if src.host == host)
        set_source_status(conn, user_id, row_id, TRUSTED)


def _point(
    db: ScratchDatabase,
    user_id: int,
    key: str,
    answer: str,
    page_url: str = PAGE,
    private: bool = False,
) -> tuple[int, int]:
    """One kg point of `user_id` on `page_url`; returns (point_id, concept_id)."""
    with db.connect() as conn:
        concept_id = seed_concept(conn, f"concept {key}", user_id)
        source_id = upsert_source(conn, user_id, page_key_of(page_url), page_url, "Guide")
        row = conn.execute(
            "INSERT INTO kg_points (concept_id, question, answer, quote, priority, qtype, "
            "identity_key, owner_user_id) VALUES (%s, %s, %s, %s, 'core', 'recall', %s, %s) RETURNING id",
            (
                concept_id,
                f"question {key}",
                answer,
                f"quote {key}",
                f"{key}-{user_id}-{page_url}",
                user_id if private else None,
            ),
        ).fetchone()
        assert row is not None
        conn.execute(
            "INSERT INTO kg_point_sources (point_id, source_id) VALUES (%s, %s)",
            (row[0], source_id),
        )
        return int(row[0]), concept_id


def _scan(db: ScratchDatabase, user_id: int, answers: list[str]) -> list[int]:
    return [_point(db, user_id, f"p{i}", answer)[0] for i, answer in enumerate(answers)]


def _set_answer(db: ScratchDatabase, point_id: int, answer: str) -> None:
    with db.connect() as conn:
        conn.execute("UPDATE kg_points SET answer = %s WHERE id = %s", (answer, point_id))


def _cached(db: ScratchDatabase, user_id: int, question: str, url: str = PAGE) -> None:
    """A cached question of a trusted source (no point): the old source-level kind."""
    with db.connect() as conn:
        source_id = put_source(conn, url, 1, "Cached licence", None, "c" * 64)
        put_questions(
            conn,
            source_id,
            [{"question": question, "choices": ["a", "b"], "answer_index": 0, "quote": "cached"}],
            owner_user_id=user_id,
        )


def _track_with_page(db: ScratchDatabase, user_id: int, url: str = PAGE) -> int:
    with db.connect() as conn:
        track_id = create_track(conn, user_id, "Json", date(2027, 1, 31), 0, []).id
        goal = create_goal(conn, user_id, track_id, "Parsing", None)
        assert goal is not None
        add_source(conn, user_id, goal.id, "page", url, "body")
        return track_id


def _page_ids(db: ScratchDatabase) -> list[int]:
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT id FROM quiz_question WHERE point_id IS NOT NULL ORDER BY id"
        ).fetchall()
    return [int(row[0]) for row in rows]


def _row(db: ScratchDatabase, question_id: int) -> tuple[Any, ...]:
    with db.connect() as conn:
        row = conn.execute(
            "SELECT q.point_id, q.choices, q.answer_index, q.quote, s.tier, s.licence, s.url "
            "FROM quiz_question q JOIN quiz_source s ON s.id = q.source_id WHERE q.id = %s",
            (question_id,),
        ).fetchone()
    assert row is not None
    return tuple(row)


def _jobs(db: ScratchDatabase) -> int:
    with db.connect() as conn:
        row = conn.execute("SELECT count(*) FROM jobs WHERE kind LIKE 'quiz.%'").fetchone()
    assert row is not None
    return int(row[0])


def _ids(resp: Any) -> list[int]:
    assert resp.status_code == 200
    return [int(item["id"]) for item in resp.json()]


def _mini(client: TestClient, headers: dict[str, str], **params: Any) -> Any:
    return client.get("/quiz/mini", params=params, headers=headers)


# C1: a scanned page with 3 or more distinct answers gives page questions, no job, no model call.
def test_scanned_page_with_three_answers_serves_page_questions_without_job(
    client: TestClient, db: ScratchDatabase
) -> None:
    uid, headers = bearer_and_user(db, "ana")
    points = _scan(db, uid, ANSWERS)
    resp = _mini(client, headers, page_url=PAGE)
    assert resp.status_code == 200
    items = resp.json()
    assert len(items) == len(points)
    assert _jobs(db) == 0
    for item in items:
        assert item["tier"] == 1
        assert item["licence"] == LICENCE
        assert item["source_url"] == PAGE
        assert "answer_index" not in item


# C2: fewer than 3 distinct answers, or an unscanned page, gives the old result.
def test_page_with_two_distinct_answers_gives_cached_questions_only(
    client: TestClient, db: ScratchDatabase
) -> None:
    uid, headers = bearer_and_user(db, "ana")
    _trust_host(db, uid, PAGE_HOST)
    _scan(db, uid, ["dump", "dump", "loads", "loads"])
    _cached(db, uid, "Cached question?")
    items = _mini(client, headers, page_url=PAGE).json()
    assert [item["question"] for item in items] == ["Cached question?"]
    assert _page_ids(db) == []


def test_unscanned_page_gives_empty_list_without_cached_questions(
    client: TestClient, db: ScratchDatabase
) -> None:
    _, headers = bearer_and_user(db, "ana")
    assert _ids(_mini(client, headers, page_url=PAGE)) == []


# C3: asking twice gives the same ids and choices; a rescan gives new rows and never serves old ones.
def test_same_points_asked_twice_give_same_ids_and_choices(
    client: TestClient, db: ScratchDatabase
) -> None:
    uid, headers = bearer_and_user(db, "ana")
    _scan(db, uid, ANSWERS)
    first = _mini(client, headers, page_url=PAGE).json()
    second = _mini(client, headers, page_url=PAGE).json()
    assert [item["id"] for item in first] == [item["id"] for item in second]
    assert [item["choices"] for item in first] == [item["choices"] for item in second]


def test_rescan_keeps_old_rows_and_serves_only_new_with_page_url(
    client: TestClient, db: ScratchDatabase
) -> None:
    uid, headers = bearer_and_user(db, "ana")
    points = _scan(db, uid, ANSWERS)
    old = _ids(_mini(client, headers, page_url=PAGE))
    _set_answer(db, points[0], "changed")
    new = _ids(_mini(client, headers, page_url=PAGE))
    assert set(new).isdisjoint(old)
    assert set(old) <= set(_page_ids(db))


def test_rescan_old_page_rows_not_served_with_track_id(
    client: TestClient, db: ScratchDatabase
) -> None:
    uid, headers = bearer_and_user(db, "ana")
    _trust_host(db, uid, PAGE_HOST)
    points = _scan(db, uid, ANSWERS)
    old = _ids(_mini(client, headers, page_url=PAGE))
    track_id = _track_with_page(db, uid)
    _set_answer(db, points[0], "changed")
    assert set(_ids(_mini(client, headers, track_id=track_id))).isdisjoint(old)
    assert _ids(_mini(client, headers, page_url=PAGE)) != old
    new_ids = set(_ids(_mini(client, headers, track_id=track_id)))
    assert new_ids and new_ids.isdisjoint(old)


def test_rescan_old_page_rows_not_served_unscoped(client: TestClient, db: ScratchDatabase) -> None:
    uid, headers = bearer_and_user(db, "ana")
    _trust_host(db, uid, PAGE_HOST)
    points = _scan(db, uid, ANSWERS)
    old = _ids(_mini(client, headers, page_url=PAGE))
    _set_answer(db, points[0], "changed")
    assert set(_ids(_mini(client, headers))).isdisjoint(old)


# C4: private points and questions of another user never appear.
def test_other_users_private_points_and_questions_never_appear(
    client: TestClient, db: ScratchDatabase
) -> None:
    uid, headers = bearer_and_user(db, "ana")
    bob, _ = bearer_and_user(db, "bob")
    _scan(db, uid, ANSWERS)
    _point(db, bob, "secret", "hidden answer", private=True)
    _cached(db, bob, "Bob's question?")
    items = _mini(client, headers, page_url=PAGE).json()
    assert len(items) == len(ANSWERS)
    for item in items:
        assert "hidden answer" not in item["choices"]
        assert item["question"] != "Bob's question?"


# C5: answer on a page question records the point's concept, or the body's concept when given.
def test_answer_page_question_records_point_and_its_concept(
    client: TestClient, db: ScratchDatabase
) -> None:
    uid, headers = bearer_and_user(db, "ana")
    point_id, concept_id = _point(db, uid, "p0", "dump")
    _point(db, uid, "p1", "loads")
    _point(db, uid, "p2", "parse")
    qid = next(
        i["id"]
        for i in _mini(client, headers, page_url=PAGE).json()
        if _row(db, i["id"])[0] == point_id
    )
    right = _row(db, qid)[2]
    resp = client.post("/quiz/answer", json={"question_id": qid, "choice": right}, headers=headers)
    assert resp.status_code == 200
    assert resp.json()["state"] == "learning"
    with db.connect() as conn:
        row = conn.execute(
            "SELECT point_id, concept_id FROM study_attempts WHERE user_id = %s ORDER BY id DESC LIMIT 1",
            (uid,),
        ).fetchone()
    assert row == (point_id, concept_id)


def test_answer_body_concept_wins_over_point_concept(
    client: TestClient, db: ScratchDatabase
) -> None:
    uid, headers = bearer_and_user(db, "ana")
    point_id, _ = _point(db, uid, "p0", "dump")
    _point(db, uid, "p1", "loads")
    _point(db, uid, "p2", "parse")
    qid = next(
        i["id"]
        for i in _mini(client, headers, page_url=PAGE).json()
        if _row(db, i["id"])[0] == point_id
    )
    with db.connect() as conn:
        other = seed_concept(conn, "body concept", uid)
    right = _row(db, qid)[2]
    resp = client.post(
        "/quiz/answer",
        json={"question_id": qid, "choice": right, "concept_id": other},
        headers=headers,
    )
    assert resp.status_code == 200
    with db.connect() as conn:
        row = conn.execute(
            "SELECT point_id, concept_id FROM study_attempts WHERE user_id = %s ORDER BY id DESC LIMIT 1",
            (uid,),
        ).fetchone()
    assert row == (point_id, other)


# C6: page question tier ONE is exam-allowed; a tier TWO source is not.
def test_page_question_tier_one_is_exam_allowed_and_tier_two_is_not(
    client: TestClient, db: ScratchDatabase
) -> None:
    uid, headers = bearer_and_user(db, "ana")
    _scan(db, uid, ANSWERS)
    items = _mini(client, headers, page_url=PAGE).json()
    assert items and all(exams_allowed(Tier(item["tier"])) for item in items)
    assert exams_allowed(Tier.TWO) is False


# C7: a stored page row holds only the point's question, answer and quote, no other page text.
def test_stored_page_row_holds_only_point_question_answer_and_quote(
    client: TestClient, db: ScratchDatabase
) -> None:
    uid, headers = bearer_and_user(db, "ana")
    _, concept_id = _point(db, uid, "p0", ANSWERS[0])
    for i, answer in enumerate(ANSWERS[1:], start=1):
        _point(db, uid, f"p{i}", answer)
    with db.connect() as conn:
        source_id = conn.execute("SELECT id FROM kg_sources WHERE user_id = %s", (uid,)).fetchone()
        assert source_id is not None
        upsert_context(conn, uid, {"text": "CONTEXT-ONLY"}, concept_id, None, int(source_id[0]))
    _mini(client, headers, page_url=PAGE)
    for question_id in _page_ids(db):
        point_id, choices, answer_index, quote, _tier, _licence, url = _row(db, question_id)
        assert "CONTEXT-ONLY" not in str(choices) + str(quote)
        assert url == PAGE
        assert choices[answer_index] in ANSWERS
        assert quote in {f"quote p{i}" for i in range(len(ANSWERS))}


# C8: with track_id, fresh page rows of a trusted host are served; an untrusted host never is.
def test_track_serves_fresh_page_rows_of_trusted_host(
    client: TestClient, db: ScratchDatabase
) -> None:
    uid, headers = bearer_and_user(db, "ana")
    _trust_host(db, uid, PAGE_HOST)
    _scan(db, uid, ANSWERS)
    built = _ids(_mini(client, headers, page_url=PAGE))
    track_id = _track_with_page(db, uid)
    served = _mini(client, headers, track_id=track_id).json()
    assert set(built) <= {item["id"] for item in served}
    assert all(item["tier"] == 1 and item["licence"] == LICENCE for item in served)


def test_track_serves_page_rows_of_untrusted_host(client: TestClient, db: ScratchDatabase) -> None:
    uid, headers = bearer_and_user(db, "ana")
    _scan(db, uid, ANSWERS)
    assert _ids(_mini(client, headers, page_url=PAGE))
    track_id = _track_with_page(db, uid)
    served = _ids(_mini(client, headers, track_id=track_id))
    assert len(served) == len(ANSWERS)
    assert all(_row(db, i)[0] is not None for i in served)


# C9: unscoped, a fresh page row is served from its page, with no trusted host needed.
def test_unscoped_serves_fresh_page_row_of_trusted_host(
    client: TestClient, db: ScratchDatabase
) -> None:
    uid, headers = bearer_and_user(db, "ana")
    _trust_host(db, uid, PAGE_HOST)
    _scan(db, uid, ANSWERS)
    built = _ids(_mini(client, headers, page_url=PAGE))
    assert set(built) <= set(_ids(_mini(client, headers)))


def test_unscoped_serves_page_row_of_untrusted_host(
    client: TestClient, db: ScratchDatabase
) -> None:
    uid, headers = bearer_and_user(db, "ana")
    _scan(db, uid, ANSWERS)
    assert _ids(_mini(client, headers, page_url=PAGE))
    served = _ids(_mini(client, headers))
    assert len(served) == len(ANSWERS)
    assert all(_row(db, i)[0] is not None for i in served)


# C1: track and unscoped quizzes build the page questions of a fresh scan, with no page quiz first.
def test_track_quiz_on_fresh_scan_serves_page_questions(
    client: TestClient, db: ScratchDatabase
) -> None:
    uid, headers = bearer_and_user(db, "ana")
    _scan(db, uid, ANSWERS)
    track_id = _track_with_page(db, uid)
    served = _ids(_mini(client, headers, track_id=track_id))
    assert len(served) == len(ANSWERS)
    assert all(_row(db, i)[0] is not None for i in served)


def test_unscoped_quiz_on_fresh_scan_serves_page_questions(
    client: TestClient, db: ScratchDatabase
) -> None:
    uid, headers = bearer_and_user(db, "ana")
    _scan(db, uid, ANSWERS)
    served = _ids(_mini(client, headers))
    assert len(served) == len(ANSWERS)
    assert all(_row(db, i)[0] is not None for i in served)


def test_track_quiz_does_not_serve_page_scanned_by_another_user(
    client: TestClient, db: ScratchDatabase
) -> None:
    uid, headers = bearer_and_user(db, "ana")
    bob, _ = bearer_and_user(db, "bob")
    _scan(db, bob, ANSWERS)
    track_id = _track_with_page(db, uid)
    assert _ids(_mini(client, headers, track_id=track_id)) == []


def test_track_quiz_leaves_out_page_outside_the_track(
    client: TestClient, db: ScratchDatabase
) -> None:
    uid, headers = bearer_and_user(db, "ana")
    other = "https://other.example.org/guide/yaml"
    _scan(db, uid, ANSWERS)
    for i, answer in enumerate(ANSWERS):
        _point(db, uid, f"o{i}", answer, page_url=other)
    # The other page's rows are stored first, so only the track filter keeps them out.
    assert len(_ids(_mini(client, headers, page_url=other))) == len(ANSWERS)
    track_id = _track_with_page(db, uid)
    served = _ids(_mini(client, headers, track_id=track_id))
    assert len(served) == len(ANSWERS)
    assert all(_row(db, i)[6] == PAGE for i in served)


# C2: a cached question of an untrusted host is still not served to track or unscoped quizzes.
def test_cached_question_of_untrusted_host_not_served_to_track_or_unscoped(
    client: TestClient, db: ScratchDatabase
) -> None:
    uid, headers = bearer_and_user(db, "ana")
    # The trusted row "example.org" is a substring of the cached URL's host, so only the host
    # check (url_host equal to the trusted host) keeps the question out.
    _trust_host(db, uid, "example.org")
    _cached(db, uid, "Cached?", url="https://ordinary.example.org/guide")
    track_id = _track_with_page(db, uid)
    assert _ids(_mini(client, headers, track_id=track_id)) == []
    assert _ids(_mini(client, headers)) == []


# C10: a given limit bounds the built page questions, capped at MINI_QUIZ_MAX.
def test_limit_bounds_page_questions(client: TestClient, db: ScratchDatabase) -> None:
    uid, headers = bearer_and_user(db, "ana")
    _scan(db, uid, ANSWERS)
    assert len(_ids(_mini(client, headers, page_url=PAGE, limit=1))) == 1
    assert len(_ids(_mini(client, headers, page_url=PAGE, limit=MINI_QUIZ_MAX))) == len(ANSWERS)


# C11: with no limit the built page questions are bounded by the configured mini_quiz_size.
def test_default_limit_bounds_page_questions_by_mini_quiz_size(
    client: TestClient, db: ScratchDatabase, cfg: Config
) -> None:
    uid, headers = bearer_and_user(db, "ana")
    _scan(db, uid, [f"answer {i}" for i in range(7)])
    expected = min(cfg.get("quiz", "mini_quiz_size"), MINI_QUIZ_MAX)
    assert len(_ids(_mini(client, headers, page_url=PAGE))) == expected


# C11: a configured mini_quiz_size above MINI_QUIZ_MAX still serves at most MINI_QUIZ_MAX page questions.
def test_default_limit_never_exceeds_mini_quiz_max(db: ScratchDatabase, cfg: Config) -> None:
    uid, headers = bearer_and_user(db, "ana")
    _scan(db, uid, [f"answer {i}" for i in range(7)])
    sections = {**cfg.sections, "quiz": {**cfg.sections["quiz"], "mini_quiz_size": 7}}
    app = create_app(Config(sections=sections))

    def _test_conn() -> Iterator[psycopg.Connection[Any]]:
        with db.connect() as conn:
            yield conn

    app.dependency_overrides[get_conn] = _test_conn
    app.dependency_overrides[get_validator] = FakeOidcValidator
    with TestClient(app) as client:
        assert len(_ids(_mini(client, headers, page_url=PAGE))) == MINI_QUIZ_MAX


# C12: with page_url, page questions come first and cached trusted questions fill the rest.
def test_page_questions_first_then_cached_fill_up_to_limit(
    client: TestClient, db: ScratchDatabase
) -> None:
    uid, headers = bearer_and_user(db, "ana")
    _trust_host(db, uid, PAGE_HOST)
    _scan(db, uid, ANSWERS)
    _cached(db, uid, "Cached question?")
    below = _mini(client, headers, page_url=PAGE, limit=2).json()
    assert [_row(db, item["id"])[0] is not None for item in below] == [True, True]
    above = _mini(client, headers, page_url=PAGE, limit=MINI_QUIZ_MAX).json()
    assert [_row(db, item["id"])[0] is not None for item in above] == [True] * len(ANSWERS) + [
        False
    ]
    assert above[-1]["question"] == "Cached question?"


# C13: a reported point is left out of the build and of the hash; its stored rows are not served.
def test_reported_point_is_left_out_of_the_build(client: TestClient, db: ScratchDatabase) -> None:
    uid, headers = bearer_and_user(db, "ana")
    points = _scan(db, uid, ANSWERS)
    with db.connect() as conn:
        create_report(conn, uid, "point", points[0], "wrong answer")
    items = _mini(client, headers, page_url=PAGE).json()
    assert len(items) == len(ANSWERS) - 1
    assert points[0] not in {_row(db, item["id"])[0] for item in items}


def _report_later(db: ScratchDatabase, uid: int, points: list[int]) -> None:
    with db.connect() as conn:
        create_report(conn, uid, "point", points[0], "wrong answer")


def test_stored_row_of_later_reported_point_not_served_with_page_url(
    client: TestClient, db: ScratchDatabase
) -> None:
    uid, headers = bearer_and_user(db, "ana")
    points = _scan(db, uid, ANSWERS)
    _ids(_mini(client, headers, page_url=PAGE))
    _report_later(db, uid, points)
    served = {_row(db, i)[0] for i in _ids(_mini(client, headers, page_url=PAGE))}
    assert points[0] not in served


def test_stored_row_of_later_reported_point_not_served_with_track_id(
    client: TestClient, db: ScratchDatabase
) -> None:
    uid, headers = bearer_and_user(db, "ana")
    _trust_host(db, uid, PAGE_HOST)
    points = _scan(db, uid, ANSWERS)
    _ids(_mini(client, headers, page_url=PAGE))
    track_id = _track_with_page(db, uid)
    _report_later(db, uid, points)
    served = {_row(db, i)[0] for i in _ids(_mini(client, headers, track_id=track_id))}
    assert points[0] not in served


def test_stored_row_of_later_reported_point_not_served_unscoped(
    client: TestClient, db: ScratchDatabase
) -> None:
    uid, headers = bearer_and_user(db, "ana")
    _trust_host(db, uid, PAGE_HOST)
    points = _scan(db, uid, ANSWERS)
    _ids(_mini(client, headers, page_url=PAGE))
    _report_later(db, uid, points)
    served = {_row(db, i)[0] for i in _ids(_mini(client, headers))}
    assert points[0] not in served


def test_build_needs_three_distinct_answers_and_puts_right_answer_at_answer_index() -> None:
    points = [
        {"id": 1, "question": "q1", "answer": "a", "quote": "x"},
        {"id": 2, "question": "q2", "answer": "b", "quote": "y"},
    ]
    assert build_page_questions(points) == []
    points.append({"id": 3, "question": "q3", "answer": "c", "quote": "z"})
    built = build_page_questions(points)
    assert [q["point_id"] for q in built] == [1, 2, 3]
    for question, point in zip(built, points, strict=True):
        assert question["choices"][question["answer_index"]] == point["answer"]
        assert len(set(question["choices"])) == len(question["choices"]) >= 3
