"""Map dojo item counts of one group to a kata status (pure: no I/O, no clock).

A group is new when it has no items or every item is unseen, known when every item is mature,
and learning otherwise.
"""

from __future__ import annotations

NEW = "new"
LEARNING = "learning"
KNOWN = "known"


def map_group(total: int, unseen: int, learning: int, mature: int) -> str:
    """Return 'new', 'learning' or 'known' for a group of `total` items.

    `learning` is accepted with the other counts for the caller's bookkeeping; the status only
    depends on `total`, `unseen` and `mature`.
    """
    if total == 0 or unseen == total:
        return NEW
    if mature == total:
        return KNOWN
    return LEARNING
