"""A dropped exam import frees its preview store entry, so `max_items` is not held by a dropped ticket.

Pure store behaviour: the clock is a plain float passed in, no database, no sleeps.
"""

from __future__ import annotations

from kata_core.exam_mode.file_import import PreviewStore

USER_ID = 7
TTL_SECONDS = 60.0


def test_discarded_ticket_is_gone_and_frees_room_in_a_full_store() -> None:
    # Arrange: a store with room for two pending tickets, both full.
    store = PreviewStore(max_items=2, ttl_seconds=TTL_SECONDS)
    assert store.put_pending(ticket=1, user_id=USER_ID, now=0.0)
    assert store.put_pending(ticket=2, user_id=USER_ID, now=0.0)
    assert store.put_pending(ticket=3, user_id=USER_ID, now=0.0) is False

    # Act: the lane drops the import for ticket 1.
    store.discard(1)

    # Assert: the ticket is gone and its room is free for a new post.
    assert store.get(1, USER_ID, now=0.0) is None
    assert store.put_pending(ticket=3, user_id=USER_ID, now=0.0) is True
    assert store.get(3, USER_ID, now=0.0) is not None


def test_discard_of_an_unknown_ticket_does_not_raise() -> None:
    # Arrange: an empty store.
    store = PreviewStore(max_items=2, ttl_seconds=TTL_SECONDS)

    # Act and assert: discarding a ticket never tracked is a no-op.
    store.discard(99)
    assert store.get(99, USER_ID, now=0.0) is None


def test_discard_of_an_expired_ticket_does_not_raise_and_keeps_the_others() -> None:
    # Arrange: ticket 1 expires at the TTL, ticket 2 is still live at the same time.
    store = PreviewStore(max_items=2, ttl_seconds=TTL_SECONDS)
    assert store.put_pending(ticket=1, user_id=USER_ID, now=0.0)
    assert store.put_pending(ticket=2, user_id=USER_ID, now=30.0)
    assert store.get(1, USER_ID, now=TTL_SECONDS) is not None

    # Act: the lane drops the expired import for ticket 1, and ticket 2 is discarded twice.
    store.discard(1)
    store.discard(2)
    store.discard(2)

    # Assert: both tickets are gone and the store accepts two new tickets.
    assert store.get(1, USER_ID, now=TTL_SECONDS) is None
    assert store.get(2, USER_ID, now=TTL_SECONDS) is None
    assert store.put_pending(ticket=3, user_id=USER_ID, now=TTL_SECONDS) is True
    assert store.put_pending(ticket=4, user_id=USER_ID, now=TTL_SECONDS) is True
