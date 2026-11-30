"""OIDC subject lookup on users, against a real migrated Postgres."""

from __future__ import annotations

from kata_core.storage.users import create_user, get_or_create_by_sub, get_sub, get_user
from support.scratch_db import ScratchDatabase


def test_get_or_create_creates_user_with_display_name(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        uid = get_or_create_by_sub(conn, "sub-ana", "Ana")
        assert get_user(conn, uid) == (uid, "Ana")
        assert get_sub(conn, uid) == "sub-ana"


def test_get_or_create_second_call_returns_same_id(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        first = get_or_create_by_sub(conn, "sub-ben", "Ben")
        second = get_or_create_by_sub(conn, "sub-ben", "Renamed")
        assert second == first
        assert get_user(conn, first) == (first, "Ben")


def test_get_or_create_name_clash_falls_back_to_sub_name(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        create_user(conn, "Cy")
        uid = get_or_create_by_sub(conn, "sub-cy", "Cy")
        assert get_user(conn, uid) == (uid, "user-sub-cy")
        assert get_sub(conn, uid) == "sub-cy"


def test_get_or_create_null_display_name_uses_sub_name(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        uid = get_or_create_by_sub(conn, "sub-dee", None)
        assert get_user(conn, uid) == (uid, "user-sub-dee")
        assert get_or_create_by_sub(conn, "sub-dee", None) == uid


def test_get_sub_none_for_user_without_subject(db: ScratchDatabase) -> None:
    with db.connect() as conn:
        uid = create_user(conn, "Eve")
        assert get_sub(conn, uid) is None
        assert get_sub(conn, uid + 999) is None
