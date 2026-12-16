"""Resolve a written word to a concept inside a topic (M20, D38, D53, D54)."""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import psycopg
import pytest
from kata_core.scan.resolve import is_ignored, resolve_item
from kata_core.storage.concept_merges import record_merge, undo_merge
from kata_core.storage.concepts import create_concept, ignore_concept, set_concept_mark
from kata_core.storage.page_scan import remember_choice
from kata_core.storage.taxonomy import ensure_category, ensure_topic
from support.scratch_db import ScratchDatabase


@pytest.fixture
def conn(db: ScratchDatabase) -> Iterator[psycopg.Connection[Any]]:
    with db.connect() as connection:
        yield connection


def _user(conn: psycopg.Connection[Any], name: str) -> int:
    row = conn.execute("INSERT INTO users (name) VALUES (%s) RETURNING id", (name,)).fetchone()
    assert row is not None
    return int(row[0])


def _topic(conn: psycopg.Connection[Any], label: str) -> int:
    category = ensure_category(conn, "scan-resolve-tests")
    return ensure_topic(conn, category, label, owner_user_id=None)


def _shared_concept(conn: psycopg.Connection[Any], topic_id: int, label: str) -> int:
    row = conn.execute(
        "INSERT INTO concepts (topic_id, label) VALUES (%s, %s) RETURNING id",
        (topic_id, label),
    ).fetchone()
    assert row is not None
    return int(row[0])


def _concept_count(conn: psycopg.Connection[Any]) -> int:
    row = conn.execute("SELECT count(*) FROM concepts").fetchone()
    assert row is not None
    return int(row[0])


def test_word_hit_returns_existing_concept(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    topic = _topic(conn, "Networking")
    handshake = _shared_concept(conn, topic, "Three-way handshake")
    item = resolve_item(conn, alice, topic, "Three-way handshake")
    assert item.concept_id == handshake
    assert item.label == "Three-way handshake"
    assert item.candidates == []


def test_name_hit_adds_private_alias_so_word_merges(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    topic = _topic(conn, "Networking")
    handshake = _shared_concept(conn, topic, "Three-way handshake")
    item = resolve_item(conn, alice, topic, "SYN-ACK", name="Three-way handshake")
    assert item.concept_id == handshake
    again = resolve_item(conn, alice, topic, "syn-ack")
    assert again.concept_id == handshake
    assert _concept_count(conn) == 1


def test_alias_is_private_to_the_user(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    bob = _user(conn, "bob")
    topic = _topic(conn, "Networking")
    handshake = _shared_concept(conn, topic, "Three-way handshake")
    resolve_item(conn, alice, topic, "SYN-ACK", name="Three-way handshake")
    bob_item = resolve_item(conn, bob, topic, "SYN-ACK")
    assert bob_item.concept_id != handshake
    assert bob_item.concept_id is not None


def test_same_word_in_two_topics_is_two_concepts(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    net = _topic(conn, "Networking")
    db_topic = _topic_in(conn, "scan-resolve-databases", "Databases")
    in_net = resolve_item(conn, alice, net, "Index")
    in_db = resolve_item(conn, alice, db_topic, "Index")
    assert in_net.concept_id is not None
    assert in_db.concept_id is not None
    assert in_net.concept_id != in_db.concept_id
    assert _concept_count(conn) == 2


def test_hit_in_other_area_is_not_used(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    net = _topic(conn, "Networking")
    db_topic = _topic_in(conn, "scan-resolve-databases", "Databases")
    _shared_concept(conn, net, "Index")
    item = resolve_item(conn, alice, db_topic, "Index")
    assert item.concept_id is not None
    row = conn.execute("SELECT topic_id FROM concepts WHERE id = %s", (item.concept_id,)).fetchone()
    assert row is not None
    assert int(row[0]) == db_topic


def test_remembered_choice_wins(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    topic = _topic(conn, "Networking")
    first = _shared_concept(conn, topic, "Socket")
    second = _shared_concept(conn, topic, "Socket API")
    remember_choice(conn, alice, topic, "socket", second)
    item = resolve_item(conn, alice, topic, "Socket", candidates=["Socket", "Socket API"])
    assert item.concept_id == second
    assert item.concept_id != first


def test_candidates_ask_the_user_to_pick(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    topic = _topic(conn, "Networking")
    port = _shared_concept(conn, topic, "Port")
    item = resolve_item(conn, alice, topic, "Port", candidates=["Port", "Port number"])
    assert item.concept_id is None
    assert len(item.candidates) == 2
    assert item.candidates[0] == (port, "Port")
    assert item.candidates[1][1] == "Port number"
    assert _concept_count(conn) == 2


def test_candidate_reuses_same_name_concept_in_other_topic(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    first_topic = _topic(conn, "Networking")
    second_topic = _topic(conn, "Transport")
    shared = _shared_concept(conn, first_topic, "Jitter")
    set_concept_mark(conn, alice, shared, "learning")
    item = resolve_item(conn, alice, second_topic, "Jitter", candidates=["Jitter", "Other"])
    assert item.concept_id is None
    assert item.candidates[0] == (shared, "Jitter")
    assert _concept_count(conn) == 2
    again = resolve_item(conn, alice, second_topic, "Jitter", candidates=["Jitter", "Other"])
    assert again.candidates[0] == (shared, "Jitter")
    assert _concept_count(conn) == 2


def test_single_candidate_is_not_a_question(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    topic = _topic(conn, "Networking")
    item = resolve_item(conn, alice, topic, "Port", candidates=["Port"])
    assert item.concept_id is not None
    assert item.candidates == []


def test_no_hit_creates_private_concept_with_definition(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    topic = _topic(conn, "Networking")
    item = resolve_item(conn, alice, topic, "Latency", definition="Delay before first byte")
    assert item.concept_id is not None
    assert item.label == "Latency"
    assert item.definition == "Delay before first byte"
    row = conn.execute(
        "SELECT owner_user_id, definition FROM concepts WHERE id = %s", (item.concept_id,)
    ).fetchone()
    assert row == (alice, "Delay before first byte")


def test_definition_is_not_overwritten(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    topic = _topic(conn, "Networking")
    first = resolve_item(conn, alice, topic, "Latency", definition="Delay before first byte")
    again = resolve_item(conn, alice, topic, "Latency", definition="Something else")
    assert again.concept_id == first.concept_id
    assert again.definition == "Delay before first byte"


def test_shared_concept_without_definition_is_not_edited(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    topic = _topic(conn, "Networking")
    shared = _shared_concept(conn, topic, "Jitter")
    item = resolve_item(conn, alice, topic, "Jitter", definition="Variation in delay")
    assert item.concept_id == shared
    assert item.definition == ""


def test_ignored_concept_is_detected(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    topic = _topic(conn, "Networking")
    shared = _shared_concept(conn, topic, "Jitter")
    assert is_ignored(conn, alice, shared) is False
    ignore_concept(conn, alice, shared)
    item = resolve_item(conn, alice, topic, "Jitter")
    assert item.concept_id == shared
    assert is_ignored(conn, alice, shared) is True


def test_state_comes_from_the_users_mark(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    topic = _topic(conn, "Networking")
    shared = _shared_concept(conn, topic, "Jitter")
    assert resolve_item(conn, alice, topic, "Jitter").state is None
    set_concept_mark(conn, alice, shared, "learning")
    assert resolve_item(conn, alice, topic, "Jitter").state == "learning"


def test_second_run_creates_no_duplicate(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    topic = _topic(conn, "Networking")
    first = resolve_item(conn, alice, topic, "SYN", name="Handshake step")
    count = _concept_count(conn)
    second = resolve_item(conn, alice, topic, "SYN", name="Handshake step")
    assert second.concept_id == first.concept_id
    assert _concept_count(conn) == count


def _topic_in(conn: psycopg.Connection[Any], category_name: str, label: str) -> int:
    category = ensure_category(conn, category_name)
    return ensure_topic(conn, category, label, owner_user_id=None)


def test_same_name_in_other_topic_keeps_concept_and_mark(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    first_topic = _topic(conn, "Networking")
    second_topic = _topic(conn, "Transport")
    shared = _shared_concept(conn, first_topic, "Jitter")
    set_concept_mark(conn, alice, shared, "learning")
    item = resolve_item(conn, alice, second_topic, "Jitter")
    assert item.concept_id == shared
    assert item.state == "learning"
    assert _concept_count(conn) == 1


def test_name_match_ignores_case_whitespace_and_punctuation(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    first_topic = _topic(conn, "Networking")
    second_topic = _topic(conn, "Transport")
    shared = _shared_concept(conn, first_topic, "Virtual machine")
    item = resolve_item(conn, alice, second_topic, "  VIRTUAL   machine! ")
    assert item.concept_id == shared
    hyphen = resolve_item(conn, alice, second_topic, "Virtual-machine")
    assert hyphen.concept_id == shared
    assert _concept_count(conn) == 1


def test_c_c_sharp_and_c_plus_plus_are_three_concepts(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    first_topic = _topic(conn, "Networking")
    second_topic = _topic(conn, "Transport")
    shared = _shared_concept(conn, first_topic, "C")
    sharp = resolve_item(conn, alice, second_topic, "C#")
    plus = resolve_item(conn, alice, second_topic, "C++")
    assert sharp.concept_id != shared
    assert plus.concept_id != shared
    assert sharp.concept_id != plus.concept_id
    assert resolve_item(conn, alice, second_topic, "c").concept_id == shared
    assert _concept_count(conn) == 3


def test_different_name_across_topics_creates_concept(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    first_topic = _topic(conn, "Networking")
    second_topic = _topic(conn, "Transport")
    _shared_concept(conn, first_topic, "Virtual machine")
    item = resolve_item(conn, alice, second_topic, "Virtual memory")
    assert item.concept_id is not None
    assert item.label == "Virtual memory"
    assert _concept_count(conn) == 2


def test_punctuation_only_name_creates_concept(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    net = _topic(conn, "Networking")
    transport = _topic(conn, "Transport")
    _shared_concept(conn, transport, "!")
    item = resolve_item(conn, alice, net, "?")
    assert item.concept_id is not None
    assert item.label == "?"
    assert _concept_count(conn) == 2


def test_same_name_in_other_category_creates_concept(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    here = _topic_in(conn, "scan-resolve-area-a", "Networking")
    there = _topic_in(conn, "scan-resolve-area-b", "Networking")
    _shared_concept(conn, there, "Jitter")
    item = resolve_item(conn, alice, here, "Jitter")
    row = conn.execute("SELECT topic_id FROM concepts WHERE id = %s", (item.concept_id,)).fetchone()
    assert row is not None
    assert int(row[0]) == here


def test_same_name_in_invisible_topic_is_not_used(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    bob = _user(conn, "bob")
    category = ensure_category(conn, "scan-resolve-tests")
    bob_topic = ensure_topic(conn, category, "Bob only", owner_user_id=bob)
    _shared_concept(conn, bob_topic, "Jitter")
    here = _topic(conn, "Networking")
    item = resolve_item(conn, alice, here, "Jitter")
    row = conn.execute("SELECT topic_id FROM concepts WHERE id = %s", (item.concept_id,)).fetchone()
    assert row is not None
    assert int(row[0]) == here


def test_other_users_private_concept_of_same_name_is_not_reused(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "alice")
    bob = _user(conn, "bob")
    first_topic = _topic(conn, "Networking")
    second_topic = _topic(conn, "Transport")
    bobs = create_concept(conn, first_topic, "Jitter", owner_user_id=bob)
    item = resolve_item(conn, alice, second_topic, "Jitter")
    assert item.concept_id != bobs
    row = conn.execute("SELECT topic_id FROM concepts WHERE id = %s", (item.concept_id,)).fetchone()
    assert row is not None
    assert int(row[0]) == second_topic


def test_other_users_private_concept_of_same_category_is_not_matched(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "alice")
    bob = _user(conn, "bob")
    first_topic = _topic(conn, "Networking category")
    second_topic = _topic(conn, "Transport category")
    bobs = create_concept(conn, first_topic, "Latency", owner_user_id=bob)
    item = resolve_item(conn, alice, second_topic, "Latency")
    assert item.concept_id is not None
    assert item.concept_id != bobs


def test_non_ascii_label_with_same_normalised_name_is_reused(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "alice")
    first_topic = _topic(conn, "Networking")
    second_topic = _topic(conn, "Transport")
    shared = _shared_concept(conn, first_topic, "Straße")
    item = resolve_item(conn, alice, second_topic, "strasse")
    assert item.concept_id == shared
    assert _concept_count(conn) == 1


def test_invisible_topic_is_refused(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    bob = _user(conn, "bob")
    category = ensure_category(conn, "scan-resolve-tests")
    private_topic = ensure_topic(conn, category, "Bob only", owner_user_id=bob)
    with pytest.raises(LookupError):
        resolve_item(conn, alice, private_topic, "Anything")


def test_merged_word_resolves_to_canonical(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    topic = _topic(conn, "Networking")
    canonical = _shared_concept(conn, topic, "Three-way handshake")
    merged = _shared_concept(conn, topic, "Handshake")
    record_merge(conn, alice, canonical, merged, 0.97)
    item = resolve_item(conn, alice, topic, "Handshake")
    assert item.concept_id == canonical
    assert item.label == "Three-way handshake"


def test_merged_word_state_falls_back_to_merged_mark(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    topic = _topic(conn, "Networking")
    canonical = _shared_concept(conn, topic, "Three-way handshake")
    merged = _shared_concept(conn, topic, "Handshake")
    record_merge(conn, alice, canonical, merged, 0.97)
    set_concept_mark(conn, alice, merged, "learning")
    assert resolve_item(conn, alice, topic, "Handshake").state == "learning"
    set_concept_mark(conn, alice, canonical, "known")
    assert resolve_item(conn, alice, topic, "Handshake").state == "known"


def test_undo_restores_the_merged_word(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    topic = _topic(conn, "Networking")
    canonical = _shared_concept(conn, topic, "Three-way handshake")
    merged = _shared_concept(conn, topic, "Handshake")
    merge_id = record_merge(conn, alice, canonical, merged, 0.97)
    assert resolve_item(conn, alice, topic, "Handshake").concept_id == canonical
    undo_merge(conn, alice, merge_id)
    assert resolve_item(conn, alice, topic, "Handshake").concept_id == merged


def test_merge_does_not_change_other_users(conn: psycopg.Connection[Any]) -> None:
    alice = _user(conn, "alice")
    bob = _user(conn, "bob")
    topic = _topic(conn, "Networking")
    canonical = _shared_concept(conn, topic, "Three-way handshake")
    merged = _shared_concept(conn, topic, "Handshake")
    record_merge(conn, alice, canonical, merged, 0.97)
    set_concept_mark(conn, bob, merged, "learning")
    bob_item = resolve_item(conn, bob, topic, "Handshake")
    assert bob_item.concept_id == merged
    assert bob_item.state == "learning"


def test_merged_word_in_other_topic_of_same_category_resolves_to_canonical(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "alice")
    first_topic = _topic(conn, "Networking")
    second_topic = _topic(conn, "Transport")
    canonical = _shared_concept(conn, first_topic, "Three-way handshake")
    merged = _shared_concept(conn, first_topic, "Handshake")
    record_merge(conn, alice, canonical, merged, 0.97)
    set_concept_mark(conn, alice, merged, "learning")
    item = resolve_item(conn, alice, second_topic, "Handshake")
    assert item.concept_id == canonical
    assert item.label == "Three-way handshake"
    assert item.state == "learning"
    assert _concept_count(conn) == 2


def test_merged_same_name_candidate_in_other_topic_resolves_to_canonical(
    conn: psycopg.Connection[Any],
) -> None:
    alice = _user(conn, "alice")
    first_topic = _topic(conn, "Networking")
    second_topic = _topic(conn, "Transport")
    canonical = _shared_concept(conn, first_topic, "Three-way handshake")
    merged = _shared_concept(conn, first_topic, "Handshake")
    record_merge(conn, alice, canonical, merged, 0.97)
    item = resolve_item(conn, alice, second_topic, "Handshake", candidates=["Handshake", "Other"])
    assert item.concept_id is None
    assert item.candidates[0] == (canonical, "Handshake")
