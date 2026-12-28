"""Model routing table: tiers, chains and the local_enabled switch, read from the config."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from kata_core.config import EXAMPLE_PATH, Config, ConfigError, load_config
from kata_core.model_routing import (
    CLOUD_ENGINE,
    TASK_LEVELS,
    Routing,
    RoutingError,
    level_of,
    load_routing,
    require_classes,
    resolve_chain,
)
from support.job_task_classes import TASK_CLASSES


def _tier(engine: str, deadline: int) -> dict[str, Any]:
    model = "claude-haiku-5-5" if engine == CLOUD_ENGINE else ""
    return {
        "engine": engine,
        "model": model,
        "deadline_seconds": deadline,
        "soft_limit_tokens": 0,
        "soft_limit_calls": 0,
    }


def _config(
    chains: dict[str, list[Any]],
    tiers: dict[str, dict[str, Any]] | None = None,
    local_enabled: bool = True,
) -> Config:
    if tiers is None:
        tiers = {
            "kata-l": _tier("local", 45),
            "kata-m": _tier("local", 90),
            "low": _tier("cloud", 60),
            "mid": _tier("cloud", 90),
        }
    sections: dict[str, dict[str, Any]] = {
        "models": {"local_enabled": local_enabled, "cloud_retry_backoff_seconds": 2},
        "model_tiers": tiers,
        "model_chains": chains,
    }
    return Config(sections=sections)


def test_local_disabled_drops_local_entries() -> None:
    routing = load_routing(load_config(EXAMPLE_PATH, env={}))

    assert routing.local_enabled is False
    assert routing.chains
    for task_class in routing.chains:
        tiers = resolve_chain(routing, task_class)
        assert tiers, task_class
        assert all(tier.engine == CLOUD_ENGINE for tier in tiers), task_class


def test_env_switch_turns_local_entries_back_on() -> None:
    routing = load_routing(load_config(EXAMPLE_PATH, env={"KATA_MODELS_LOCAL_ENABLED": "true"}))

    tiers = resolve_chain(routing, "tag")

    assert [tier.name for tier in tiers] == ["kata-l", "low"]


def test_chain_without_cloud_last_is_refused() -> None:
    with pytest.raises(RoutingError, match="tag must end in a cloud tier"):
        load_routing(_config({"tag": ["kata-l"]}))


def test_local_tier_after_cloud_is_refused() -> None:
    with pytest.raises(RoutingError, match="tag: local tier 'kata-l' comes after a cloud tier"):
        load_routing(_config({"tag": ["low", "kata-l", "mid"]}))


def test_unknown_tier_is_refused() -> None:
    with pytest.raises(RoutingError, match="tag names unknown tier 'kata-x'"):
        load_routing(_config({"tag": ["kata-x", "low"]}))


def test_chain_over_answer_budget_is_refused() -> None:
    tiers = {"kata-l": _tier("local", 100), "low": _tier("cloud", 100)}

    with pytest.raises(RoutingError, match="tag deadlines add to 200 s"):
        load_routing(_config({"tag": ["kata-l", "low"]}, tiers=tiers))


def test_chain_at_answer_budget_is_accepted() -> None:
    tiers = {"kata-l": _tier("local", 100), "low": _tier("cloud", 95)}

    routing = load_routing(_config({"tag": ["kata-l", "low"]}, tiers=tiers))

    assert list(routing.chains) == ["tag"]


def test_missing_class_chain_is_refused() -> None:
    routing = load_routing(_config({"tag": ["kata-l", "low"]}))

    with pytest.raises(RoutingError, match="task class vision has no model chain"):
        require_classes(routing, ["tag", "vision"])


def test_resolve_unknown_class_is_refused() -> None:
    routing: Routing = load_routing(_config({"tag": ["kata-l", "low"]}))

    with pytest.raises(RoutingError, match="no model chain for task class vision"):
        resolve_chain(routing, "vision")


@pytest.mark.parametrize(
    "task_class, level",
    [
        pytest.param("scan_extract", "strong", id="scan-extract-strong"),
        pytest.param("tutor", "strong", id="tutor-strong"),
        pytest.param("exam_analyse", "strong", id="exam-analyse-strong"),
        pytest.param("vision", "strong", id="vision-strong"),
        pytest.param("tag", "quick", id="tag-quick"),
        pytest.param("study_quick", "quick", id="study-quick-quick"),
    ],
)
def test_level_of_names_the_level_of_a_class(task_class: str, level: str) -> None:
    assert level_of(task_class) == level


def test_level_of_unknown_class_is_refused() -> None:
    with pytest.raises(RoutingError, match="task class no_such_class has no level"):
        level_of("no_such_class")


def test_level_map_has_the_worker_task_classes() -> None:
    assert set(TASK_LEVELS) == TASK_CLASSES


FAST_TIER = (
    'fast = { engine = "local", model = "", deadline_seconds = 30, '
    "soft_limit_tokens = 0, soft_limit_calls = 0 }"
)


def _host_file(tmp_path: Path, tier_line: str, chain_line: str) -> Path:
    text = EXAMPLE_PATH.read_text(encoding="utf-8")
    text = text.replace("[model_tiers]\n", "[model_tiers]\n" + tier_line + "\n", 1)
    text = text.replace("[model_chains]\n", "[model_chains]\n" + chain_line + "\n", 1)
    path = tmp_path / "kata.toml"
    path.write_text(text, encoding="utf-8")
    return path


def test_host_only_chain_and_tier_reach_routing(tmp_path: Path) -> None:
    path = _host_file(tmp_path, FAST_TIER, 'newclass = ["fast", "low"]')

    routing = load_routing(load_config(path, env={}))

    assert routing.chains["newclass"] == ("fast", "low")
    assert routing.tiers["fast"].deadline_seconds == 30


def test_tier_engine_as_list_is_refused() -> None:
    tiers = {"kata-l": {**_tier("local", 45), "engine": ["local"]}, "low": _tier("cloud", 60)}

    with pytest.raises(RoutingError, match="model tier kata-l: engine must be one of"):
        load_routing(_config({"tag": ["kata-l", "low"]}, tiers=tiers))


def test_chain_name_as_list_is_refused() -> None:
    with pytest.raises(RoutingError, match="model chain tag names unknown tier"):
        load_routing(_config({"tag": [["kata-l"], "low"]}))


def test_env_override_sets_a_tier_table() -> None:
    env = {
        "KATA_MODEL_TIERS_LOW": '{ engine = "cloud", model = "claude-sonnet-5-6", '
        "deadline_seconds = 60, soft_limit_tokens = 0, soft_limit_calls = 0 }"
    }

    routing = load_routing(load_config(EXAMPLE_PATH, env=env))

    assert routing.tiers["low"].model == "claude-sonnet-5-6"


def test_env_override_of_a_tier_table_must_be_a_table() -> None:
    env = {"KATA_MODEL_TIERS_LOW": '{ engine = "cloud"'}

    with pytest.raises(ConfigError, match="env override KATA_MODEL_TIERS_LOW is not a valid dict"):
        load_config(EXAMPLE_PATH, env=env)
