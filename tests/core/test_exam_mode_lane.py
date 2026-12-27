"""AnalysisLane: FIFO, cap, lease expiry, retry cap, complete, thread safety. The clock is hand-advanced."""

from __future__ import annotations

import threading

import pytest
from kata_core.config import EXAMPLE_PATH, load_config
from kata_core.exam_mode import lane as lane_mod
from kata_core.exam_mode.lane import AnalysisLane, LaneItem, get_lane

LEASE = 120.0


def _item(ticket: int) -> LaneItem:
    return LaneItem(
        ticket=ticket, user_id=1, session_id=7, position=ticket, text="answer", choices=("a", "b")
    )


def test_fifo_order() -> None:
    lane = AnalysisLane(max_items=5, lease_seconds=LEASE)
    for ticket in (1, 2, 3):
        assert lane.put(_item(ticket), now=0.0)
    got = [lane.lease(now=0.0) for _ in range(3)]
    assert [item.ticket for item in got if item is not None] == [1, 2, 3]
    assert lane.lease(now=0.0) is None


def test_page_item_keeps_its_kind_and_shares_the_lane() -> None:
    lane = AnalysisLane(max_items=1, lease_seconds=LEASE)
    page = LaneItem(
        ticket=1,
        user_id=1,
        session_id=7,
        position=0,
        text="page",
        choices=(),
        kind=lane_mod.KIND_PAGE,
    )
    assert lane.put(page, now=0.0)
    assert lane.put(_item(2), now=0.0) is False
    leased = lane.lease(now=0.0)
    assert leased is not None
    assert leased.kind == lane_mod.KIND_PAGE
    assert _item(3).kind == lane_mod.KIND_SIGNAL


def test_full_lane_refuses_put() -> None:
    lane = AnalysisLane(max_items=2, lease_seconds=LEASE)
    assert lane.put(_item(1), now=0.0)
    assert lane.put(_item(2), now=0.0)
    assert lane.put(_item(3), now=0.0) is False
    assert lane.size() == 2
    leased = lane.lease(now=0.0)
    assert leased is not None
    # A leased item still holds its slot.
    assert lane.put(_item(3), now=0.0) is False


def test_lease_expiry_requeues_item() -> None:
    clock = 0.0
    lane = AnalysisLane(max_items=5, lease_seconds=LEASE)
    assert lane.put(_item(1), now=clock)
    first = lane.lease(now=clock)
    assert first is not None and first.ticket == 1
    clock += LEASE - 1
    assert lane.lease(now=clock) is None
    clock += 1
    again = lane.lease(now=clock)
    assert again is not None and again.ticket == 1
    assert again.attempts == 2


def test_renew_keeps_leased_item_past_its_original_expiry() -> None:
    lane = AnalysisLane(max_items=5, lease_seconds=LEASE)
    assert lane.put(_item(1), now=0.0)
    assert lane.lease(now=0.0) is not None
    assert lane.renew(1, now=LEASE - 1) is True
    # The first expiry has passed, but the renewed lease still holds the item: no second lease.
    assert lane.lease(now=LEASE + 5) is None
    # The renewed lease runs out at LEASE - 1 + LEASE.
    again = lane.lease(now=2 * LEASE - 1)
    assert again is not None and again.attempts == 2


def test_renew_after_expiry_returns_false_and_requeues() -> None:
    lane = AnalysisLane(max_items=5, lease_seconds=LEASE)
    assert lane.put(_item(1), now=0.0)
    assert lane.lease(now=0.0) is not None
    assert lane.renew(1, now=LEASE) is False
    again = lane.lease(now=LEASE)
    assert again is not None and again.attempts == 2


def test_renew_by_other_user_or_unleased_ticket_returns_false() -> None:
    lane = AnalysisLane(max_items=5, lease_seconds=LEASE)
    assert lane.put(_item(1), now=0.0)
    assert lane.renew(1, now=0.0) is False  # queued, not leased
    assert lane.lease(now=0.0) is not None
    assert lane.renew(1, now=1.0, user_id=2) is False
    assert lane.renew(1, now=1.0, user_id=1) is True


def test_fail_retries_once_then_drops() -> None:
    lane = AnalysisLane(max_items=5, lease_seconds=LEASE)
    assert lane.put(_item(1), now=0.0)
    first = lane.lease(now=0.0)
    assert first is not None and first.attempts == 1
    assert lane.fail(1, now=0.0) is True
    second = lane.lease(now=0.0)
    assert second is not None and second.attempts == 2
    assert lane.fail(1, now=0.0) is True
    assert lane.lease(now=0.0) is None
    assert lane.size() == 0
    assert [dropped.ticket for dropped in lane.take_dropped()] == [1]


def test_fail_unknown_ticket_is_false() -> None:
    lane = AnalysisLane(max_items=5, lease_seconds=LEASE)
    assert lane.fail(42, now=0.0) is False


def test_complete_removes_leased_and_queued_items() -> None:
    lane = AnalysisLane(max_items=5, lease_seconds=LEASE)
    assert lane.put(_item(1), now=0.0)
    assert lane.put(_item(2), now=0.0)
    assert lane.lease(now=0.0) is not None
    assert lane.complete(1) is True
    assert lane.complete(2) is True
    assert lane.complete(2) is False
    assert lane.size() == 0
    assert lane.lease(now=0.0) is None


def test_two_threads_never_lease_same_ticket() -> None:
    total = 200
    lane = AnalysisLane(max_items=total, lease_seconds=LEASE)
    for ticket in range(total):
        assert lane.put(_item(ticket), now=0.0)
    taken: list[int] = []
    taken_lock = threading.Lock()

    def worker() -> None:
        while True:
            item = lane.lease(now=0.0)
            if item is None:
                return
            with taken_lock:
                taken.append(item.ticket)

    threads = [threading.Thread(target=worker) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert len(taken) == total
    assert len(set(taken)) == total


def test_get_lane_builds_from_example_config(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(lane_mod, "_LANE", None)
    cfg = load_config(EXAMPLE_PATH, env={})
    built = get_lane(cfg)
    assert built._max_items == cfg.get("exam_mode", "lane_max_items")
    assert built._lease_seconds == cfg.get("exam_mode", "analysis_lease_seconds")
    assert get_lane(cfg) is built
