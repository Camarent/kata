"""Repository for users, against a real migrated Postgres."""

from __future__ import annotations

from kata_core.storage.users import create_user, delete_user, get_user, list_users
from support.scratch_db import ScratchDatabase


def test_user_create_get_list_delete(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        uid = create_user(conn, "ana")
        assert get_user(conn, uid) == (uid, "ana")
        assert list_users(conn) == [(uid, "ana")]
        assert delete_user(conn, uid) is True
        assert get_user(conn, uid) is None
        assert delete_user(conn, uid) is False


def test_delete_user_cascades(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        uid = create_user(conn, "fay")
        # Rows of the tables task 11 drops still cascade with their user until then.
        conn.execute(
            "INSERT INTO enrolment_codes (user_id, code_hash, expires_at) VALUES (%s, 'hash-cascade', now())",
            (uid,),
        )
        conn.execute(
            "INSERT INTO devices (user_id, label, token_hash) VALUES (%s, 'tablet', 'token-hash-3')",
            (uid,),
        )
        conn.execute("INSERT INTO categories (name) VALUES ('music') ")
        topic_id = conn.execute(
            "INSERT INTO topics (category_id, label, owner_user_id) "
            "VALUES ((SELECT id FROM categories WHERE name = 'music'), 'chords', %s) RETURNING id",
            (uid,),
        ).fetchone()
        assert topic_id is not None
        conn.execute(
            "INSERT INTO marks (user_id, topic_id, status) VALUES (%s, %s, 'known')",
            (uid, topic_id[0]),
        )
        conn.execute(
            "INSERT INTO jobs (user_id, payload, status) VALUES (%s, 'p', 'queued')", (uid,)
        )

        assert delete_user(conn, uid) is True

        for table in ("enrolment_codes", "devices", "marks", "jobs"):
            count = conn.execute(
                f"SELECT count(*) FROM {table} WHERE user_id = %s", (uid,)
            ).fetchone()
            assert count is not None and count[0] == 0, table
        private = conn.execute(
            "SELECT count(*) FROM topics WHERE owner_user_id = %s", (uid,)
        ).fetchone()
        assert private is not None and private[0] == 0
