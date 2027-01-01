"""The evidence and mastery rules of the trainer, read from `[knowledge]`.

One place for the keyword arguments that `save_progress`, `save_delta` and `apply_evidence_delta`
take, so the progress routes and the lesson answers score a concept the same way.
"""

from __future__ import annotations

from typing import Any

from kata_core.config import Config


def mastery_rules(cfg: Config) -> dict[str, Any]:
    """The keyword arguments of the mastery scoring: step, max_step, known, learning, hold, bases."""
    return {
        "step": float(cfg.get("knowledge", "trainer_step")),
        "max_step": float(cfg.get("knowledge", "trainer_max_step")),
        "known": float(cfg.get("knowledge", "known_threshold")),
        "learning": float(cfg.get("knowledge", "learning_threshold")),
        "hold": int(cfg.get("knowledge", "assertion_hold")),
        "bases": {
            "known": float(cfg.get("knowledge", "base_known")),
            "learning": float(cfg.get("knowledge", "base_learning")),
            "new": float(cfg.get("knowledge", "base_new")),
        },
    }
