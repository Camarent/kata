"""Map dojo item counts of one group to a kata status (pure: no I/O, no clock).

A group is new when it has no items or every item is unseen, known when every item is mature,
and learning otherwise.
"""

from __future__ import annotations

NEW = "new"
LEARNING = "learning"
KNOWN = "known"


def map_group(total: int, unseen: int, mature: int) -> str:
    """Return 'new', 'learning' or 'known' for a group of `total` items.

    The status depends on `total`, `unseen` and `mature` only.
    """
    if total == 0 or unseen == total:
        return NEW
    if mature == total:
        return KNOWN
    return LEARNING
