"""Model tiers and per-task chains: the one definition of which model answers which task class.

A tier is a named model: engine "local" (the client's own model) or "cloud" (a named cloud model).
A chain is the ordered tier names of one task class: local tiers first, the cloud tier last.
Pure functions: no file, network or model access. The caller passes the loaded Config in.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from typing import Any, Literal

from kata_core.config import Config, ConfigError

LOCAL_ENGINE = "local"
CLOUD_ENGINE = "cloud"
ENGINES = frozenset({LOCAL_ENGINE, CLOUD_ENGINE})
# Longest the relay answer may take: the deadlines of one chain must add up to no more than this.
ANSWER_BUDGET_SECONDS = 195
TIER_FIELDS = ("engine", "model", "deadline_seconds", "soft_limit_tokens", "soft_limit_calls")
Level = Literal["quick", "strong"]
QUICK_LEVEL: Level = "quick"
STRONG_LEVEL: Level = "strong"
# The one map from task class to the level the add-on runs it at. The add-on maps a level to the
# person's own model; the core never names a model in a route.
TASK_LEVELS: Mapping[str, Level] = {
    "scan_extract": STRONG_LEVEL,
    "tutor": STRONG_LEVEL,
    "exam_analyse": STRONG_LEVEL,
    "vision": STRONG_LEVEL,
    "tag": QUICK_LEVEL,
    "explain": QUICK_LEVEL,
    "summary": QUICK_LEVEL,
    "batch": QUICK_LEVEL,
    "generate_course": QUICK_LEVEL,
    "scan_classify": QUICK_LEVEL,
    "scan_match": QUICK_LEVEL,
    "quiz_generate": QUICK_LEVEL,
    "study_quick": QUICK_LEVEL,
}


class RoutingError(ConfigError):
    """A model routing table that cannot be used. The message names the task class or tier at fault."""


@dataclass(frozen=True, slots=True)
class Tier:
    name: str
    engine: str
    model: str
    deadline_seconds: int
    soft_limit_tokens: int
    soft_limit_calls: int


@dataclass(frozen=True, slots=True)
class Routing:
    local_enabled: bool
    cloud_retry_backoff_seconds: int
    tiers: Mapping[str, Tier]
    chains: Mapping[str, tuple[str, ...]]


def _is_whole_number(value: Any) -> bool:
    # bool is an int subclass in Python; TOML true/false must not pass as a number.
    return isinstance(value, int) and not isinstance(value, bool)


def _tier(name: str, spec: Any) -> Tier:
    if not isinstance(spec, Mapping):
        raise RoutingError(f"model tier {name} must be a table with {', '.join(TIER_FIELDS)}")
    missing = [field for field in TIER_FIELDS if field not in spec]
    if missing:
        raise RoutingError(f"model tier {name} lacks {', '.join(missing)}")
    engine = spec["engine"]
    if not isinstance(engine, str) or engine not in ENGINES:
        raise RoutingError(
            f"model tier {name}: engine must be one of {sorted(ENGINES)}, got {engine!r}"
        )
    model = spec["model"]
    if not isinstance(model, str) or (engine == CLOUD_ENGINE and not model):
        raise RoutingError(f"model tier {name}: a cloud tier needs a non-empty model id")
    deadline = spec["deadline_seconds"]
    if not _is_whole_number(deadline) or deadline <= 0:
        raise RoutingError(f"model tier {name}: deadline_seconds must be a whole number above 0")
    for limit in ("soft_limit_tokens", "soft_limit_calls"):
        if not _is_whole_number(spec[limit]) or spec[limit] < 0:
            raise RoutingError(f"model tier {name}: {limit} must be a whole number, 0 for no limit")
    return Tier(
        name=name,
        engine=engine,
        model=model,
        deadline_seconds=deadline,
        soft_limit_tokens=spec["soft_limit_tokens"],
        soft_limit_calls=spec["soft_limit_calls"],
    )


def _chain(task_class: str, names: Any, tiers: Mapping[str, Tier]) -> tuple[str, ...]:
    if not isinstance(names, list) or not names:
        raise RoutingError(f"model chain {task_class} must be a non-empty list of tier names")
    for tier_name in names:
        if not isinstance(tier_name, str) or tier_name not in tiers:
            raise RoutingError(f"model chain {task_class} names unknown tier {tier_name!r}")
    seen_cloud = False
    for tier_name in names:
        if tiers[tier_name].engine == CLOUD_ENGINE:
            seen_cloud = True
        elif seen_cloud:
            raise RoutingError(
                f"model chain {task_class}: local tier {tier_name!r} comes after a cloud tier"
            )
    if tiers[names[-1]].engine != CLOUD_ENGINE:
        raise RoutingError(
            f"model chain {task_class} must end in a cloud tier, last is {names[-1]!r}"
        )
    total = sum(tiers[tier_name].deadline_seconds for tier_name in names)
    if total > ANSWER_BUDGET_SECONDS:
        raise RoutingError(
            f"model chain {task_class} deadlines add to {total} s, over the "
            f"{ANSWER_BUDGET_SECONDS} s answer budget"
        )
    return tuple(names)


def load_routing(config: Config) -> Routing:
    """The routing of the loaded config: [models], [model_tiers] and [model_chains], checked.

    Raises RoutingError on an unknown tier, a chain without a cloud last tier, a local tier after
    a cloud one, or a chain whose deadlines exceed ANSWER_BUDGET_SECONDS.
    """
    local_enabled = config.get("models", "local_enabled")
    if not isinstance(local_enabled, bool):
        raise RoutingError(f"models.local_enabled must be true or false, got {local_enabled!r}")
    backoff = config.get("models", "cloud_retry_backoff_seconds")
    if not _is_whole_number(backoff) or backoff < 0:
        raise RoutingError(
            f"models.cloud_retry_backoff_seconds must be a whole number, got {backoff!r}"
        )
    tiers = {name: _tier(name, spec) for name, spec in config.sections["model_tiers"].items()}
    chains = {
        task_class: _chain(task_class, names, tiers)
        for task_class, names in config.sections["model_chains"].items()
    }
    return Routing(
        local_enabled=local_enabled,
        cloud_retry_backoff_seconds=backoff,
        tiers=tiers,
        chains=chains,
    )


def require_classes(routing: Routing, task_classes: Iterable[str]) -> None:
    """Raise RoutingError for the first task class that has no chain in the routing."""
    for task_class in task_classes:
        if task_class not in routing.chains:
            raise RoutingError(f"task class {task_class} has no model chain in [model_chains]")


def resolve_chain(routing: Routing, task_class: str) -> tuple[Tier, ...]:
    """The ordered tiers one task class calls. With local_enabled false, the local tiers are dropped."""
    if task_class not in routing.chains:
        raise RoutingError(f"no model chain for task class {task_class}")
    tiers = [routing.tiers[name] for name in routing.chains[task_class]]
    if not routing.local_enabled:
        tiers = [tier for tier in tiers if tier.engine == CLOUD_ENGINE]
    return tuple(tiers)


def level_of(task_class: str) -> Level:
    """The level (quick or strong) of one task class. Raises RoutingError for a class with no level."""
    if task_class not in TASK_LEVELS:
        raise RoutingError(f"task class {task_class} has no level in TASK_LEVELS")
    return TASK_LEVELS[task_class]
