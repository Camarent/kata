import dataclasses
import logging
import shutil
import tomllib
from pathlib import Path

import pytest
from kata_core.config import EXAMPLE_PATH, Config, ConfigError, load_config

ROOT = Path(__file__).resolve().parents[2]
CURRENT_HOST = ROOT / "deploy" / "kata.host.toml"
OLD_HOST = Path(__file__).resolve().parent / "fixtures" / "old_host.toml"


def _copy_example(tmp_path: Path) -> Path:
    target = tmp_path / "kata.toml"
    shutil.copyfile(EXAMPLE_PATH, target)
    return target


def _drop_key(path: Path, section: str, key: str) -> None:
    data = tomllib.loads(path.read_text(encoding="utf-8"))
    del data[section][key]
    lines = []
    for name, table in data.items():
        lines.append(f"[{name}]")
        for k, v in table.items():
            lines.append(f"{k} = {_toml_value(v)}")
        lines.append("")
    path.write_text("\n".join(lines), encoding="utf-8")


def _toml_value(v: object) -> str:
    if isinstance(v, str):
        return '"' + v.replace('"', '\\"') + '"'
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, list):
        return "[" + ", ".join(_toml_value(item) for item in v) + "]"
    if isinstance(v, dict):
        return "{ " + ", ".join(f"{k} = {_toml_value(item)}" for k, item in v.items()) + " }"
    return str(v)


def _cut_section(path: Path, section: str) -> None:
    lines = path.read_text(encoding="utf-8").splitlines(keepends=True)
    start = lines.index(f"[{section}]\n")
    end = next(
        (i for i in range(start + 1, len(lines)) if lines[i].startswith("[")),
        len(lines),
    )
    path.write_text("".join(lines[:start] + lines[end:]), encoding="utf-8")


def test_example_has_required_sections() -> None:
    data = tomllib.loads(EXAMPLE_PATH.read_text(encoding="utf-8"))
    assert set(data) == {
        "core",
        "targets",
        "models",
        "model_tiers",
        "model_chains",
        "database",
        "worker",
        "jobs",
        "importing",
        "scan",
        "retrieval",
        "lesson_check",
        "temperature",
        "policy",
        "trainer",
        "knowledge",
        "syllabus",
        "planning",
        "smoke",
        "smoke_local",
        "modelhost",
        "exams",
        "quiz",
        "summary",
        "reader",
        "jokes",
        "relay",
        "exam_mode",
        "oidc",
        "learn_api",
        "term",
    }
    assert set(data["smoke"]) == {"allowed_models", "budget_micro_usd"}
    assert set(data["smoke_local"]) == {
        "models",
        "case_timeout_seconds",
        "warmup_timeout_seconds",
        "num_ctx",
    }
    assert set(data["policy"]) == {
        "quiet_mark_enabled",
        "quiet_mark_idle_seconds",
        "nudge_enabled",
        "nudge_error_threshold",
        "nudge_window_seconds",
        "stop_enabled",
        "stop_error_threshold",
        "rate_limit_seconds",
        "late_event_seconds",
    }
    assert set(data["core"]) == {"host", "port"}
    assert set(data["database"]) == {"host", "port", "name", "user", "password_env"}
    assert set(data["worker"]) == {
        "poll_interval_seconds",
        "request_timeout_seconds",
        "model_attempts",
        "extract_concurrency",
        "core_url",
        "core_hosts",
        "client_id",
        "scope",
        "resource",
        "client_secret_env",
        "client_secret_file",
    }
    assert set(data["jobs"]) == {
        "lease_seconds",
        "source_read_lease_seconds",
        "max_attempts",
        "runner_poll_seconds",
        "max_output_bytes",
    }
    assert set(data["scan"]) == {
        "classify_pass_bar",
        "max_candidates",
        "alias_merge_threshold",
        "min_block_chars",
        "max_blocks_per_job",
    }
    assert set(data["retrieval"]) == {
        "embedder",
        "model_name",
        "rrf_k",
        "candidate_limit",
        "dimensions",
    }
    assert set(data["lesson_check"]) == {"min_score", "known_hits", "search_limit"}
    assert data["core"]["host"] == "127.0.0.1"
    assert data["database"]["host"] == "127.0.0.1"


def test_load_returns_frozen_dataclass(tmp_path: Path) -> None:
    cfg = load_config(_copy_example(tmp_path), env={})
    assert Config.__dataclass_params__.frozen is True  # type: ignore[attr-defined]  # dataclass params are not in typeshed
    assert cfg.get("core", "port") == 8080
    with pytest.raises(dataclasses.FrozenInstanceError):
        cfg.sections = {}  # type: ignore[misc]  # frozen-check test needs a write


def test_load_reads_scan_defaults(tmp_path: Path) -> None:
    cfg = load_config(_copy_example(tmp_path), env={})
    assert cfg.get("scan", "classify_pass_bar") == 0.8
    assert cfg.get("scan", "max_candidates") == 5
    assert cfg.get("scan", "min_block_chars") == 40
    assert cfg.get("scan", "max_blocks_per_job") == 40


def test_load_reads_trainer_defaults(tmp_path: Path) -> None:
    cfg = load_config(_copy_example(tmp_path), env={})
    assert cfg.get("trainer", "command") == ["/opt/trainer/dojo"]
    assert cfg.get("trainer", "max_progress_bytes") == 4194304


def test_load_reads_course_limit_default(tmp_path: Path) -> None:
    cfg = load_config(_copy_example(tmp_path), env={})
    assert cfg.get("trainer", "max_courses_per_user") == 10


@pytest.mark.parametrize("limit", [0, 10])
def test_course_limit_zero_and_positive_load(tmp_path: Path, limit: int) -> None:
    path = _copy_example(tmp_path)
    cfg = load_config(path, env={"KATA_TRAINER_MAX_COURSES_PER_USER": str(limit)})
    assert cfg.get("trainer", "max_courses_per_user") == limit


def test_course_limit_negative_in_file_raises(tmp_path: Path) -> None:
    path = _copy_example(tmp_path)
    text = path.read_text(encoding="utf-8")
    path.write_text(
        text.replace("max_courses_per_user = 10", "max_courses_per_user = -1"), encoding="utf-8"
    )
    with pytest.raises(ConfigError, match="max_courses_per_user"):
        load_config(path, env={})


def test_course_limit_negative_env_override_raises(tmp_path: Path) -> None:
    path = _copy_example(tmp_path)
    with pytest.raises(ConfigError, match="max_courses_per_user"):
        load_config(path, env={"KATA_TRAINER_MAX_COURSES_PER_USER": "-1"})


@pytest.mark.parametrize("bad", ['"10"', "true", "1.5"])
def test_course_limit_non_int_in_file_raises_config_error(tmp_path: Path, bad: str) -> None:
    path = _copy_example(tmp_path)
    text = path.read_text(encoding="utf-8")
    path.write_text(
        text.replace("max_courses_per_user = 10", f"max_courses_per_user = {bad}"),
        encoding="utf-8",
    )
    with pytest.raises(ConfigError, match="max_courses_per_user"):
        load_config(path, env={})


def test_load_reads_smoke_section(tmp_path: Path) -> None:
    cfg = load_config(_copy_example(tmp_path), env={})
    assert cfg.get("smoke", "allowed_models") == "claude-haiku-5-5"
    assert cfg.get("smoke", "budget_micro_usd") == 500000


def test_path_from_env_when_no_arg(tmp_path: Path) -> None:
    path = _copy_example(tmp_path)
    cfg = load_config(env={"KATA_CONFIG": str(path)})
    assert cfg.get("core", "host") == "127.0.0.1"


def test_no_path_raises() -> None:
    with pytest.raises(ConfigError):
        load_config(env={})


def test_env_overrides_each_key_with_cast(tmp_path: Path) -> None:
    path = _copy_example(tmp_path)
    env = {
        "KATA_CORE_PORT": "9000",
        "KATA_DATABASE_HOST": "127.0.0.2",
        "KATA_WORKER_POLL_INTERVAL_SECONDS": "7",
        "KATA_WORKER_REQUEST_TIMEOUT_SECONDS": "90",
    }
    cfg = load_config(path, env=env)
    assert cfg.get("core", "port") == 9000
    assert isinstance(cfg.get("core", "port"), int)
    assert cfg.get("database", "host") == "127.0.0.2"
    assert cfg.get("worker", "poll_interval_seconds") == 7
    assert cfg.get("worker", "request_timeout_seconds") == 90


@pytest.mark.parametrize("value", ["local", "cloud"])
def test_targets_accepts_known_values(tmp_path: Path, value: str) -> None:
    path = _copy_example(tmp_path)
    cfg = load_config(path, env={"KATA_TARGETS_SUMMARY": value})
    assert cfg.get("targets", "summary") == value


@pytest.mark.parametrize("bad", ["kata-l", "", "Cloud"])
def test_targets_bad_env_value_raises(tmp_path: Path, bad: str) -> None:
    path = _copy_example(tmp_path)
    with pytest.raises(ConfigError, match="targets.summary"):
        load_config(path, env={"KATA_TARGETS_SUMMARY": bad})


def test_targets_error_does_not_echo_env_value(tmp_path: Path) -> None:
    path = _copy_example(tmp_path)
    with pytest.raises(ConfigError) as info:
        load_config(path, env={"KATA_TARGETS_SUMMARY": "s3cret-x"})
    message = str(info.value)
    assert "s3cret-x" not in message
    assert "got a str" in message
    assert "targets.summary" in message


def test_course_limit_error_does_not_echo_file_value(tmp_path: Path) -> None:
    path = _copy_example(tmp_path)
    text = path.read_text(encoding="utf-8")
    path.write_text(
        text.replace("max_courses_per_user = 10", 'max_courses_per_user = "s3cret-x"'),
        encoding="utf-8",
    )
    with pytest.raises(ConfigError) as info:
        load_config(path, env={})
    message = str(info.value)
    assert "s3cret-x" not in message
    assert "got a str" in message
    assert "trainer.max_courses_per_user" in message


def test_example_has_no_cloud_switch(tmp_path: Path) -> None:
    # The cloud turns on from the token alone: the example has no separate cloud switch section.
    cfg = load_config(_copy_example(tmp_path), env={})
    assert "providers" not in cfg.sections


def test_example_relay_timeout_fits_model_swap() -> None:
    # A local model swap takes about 50 s; the relay caller must wait at least 60 s for it.
    data = tomllib.loads(EXAMPLE_PATH.read_text(encoding="utf-8"))
    assert data["relay"]["timeout_seconds"] >= 60


def test_env_override_bad_cast_raises(tmp_path: Path) -> None:
    path = _copy_example(tmp_path)
    with pytest.raises(ConfigError, match="KATA_CORE_PORT"):
        load_config(path, env={"KATA_CORE_PORT": "not-a-number"})


def test_missing_file_raises(tmp_path: Path) -> None:
    with pytest.raises(ConfigError, match="not found"):
        load_config(tmp_path / "absent.toml", env={})


def test_missing_key_raises_naming_key(tmp_path: Path) -> None:
    path = _copy_example(tmp_path)
    _drop_key(path, "worker", "poll_interval_seconds")
    with pytest.raises(ConfigError, match="worker.poll_interval_seconds"):
        load_config(path, env={})


def test_no_default_literals_in_module() -> None:
    source = (ROOT / "core" / "kata_core" / "config.py").read_text(encoding="utf-8")
    assert "127.0.0.1" not in source
    assert "8080" not in source


def test_decoy_unknown_env_key_ignored(tmp_path: Path) -> None:
    path = _copy_example(tmp_path)
    cfg = load_config(path, env={"KATA_UNKNOWN_KEY": "x"})
    assert "unknown" not in cfg.sections
    with pytest.raises(ConfigError):
        cfg.get("unknown", "key")


def test_host_file_without_targets_takes_example_values(tmp_path: Path) -> None:
    path = _copy_example(tmp_path)
    _cut_section(path, "targets")
    cfg = load_config(path, env={})
    assert cfg.get("targets", "vision") == "cloud"
    assert cfg.get("targets", "tag") == "local"


def test_host_targets_key_overrides_and_rest_take_example_values(tmp_path: Path) -> None:
    path = _copy_example(tmp_path)
    _cut_section(path, "targets")
    path.write_text(
        path.read_text(encoding="utf-8") + '[targets]\ntag = "cloud"\n', encoding="utf-8"
    )
    cfg = load_config(path, env={})
    assert cfg.get("targets", "tag") == "cloud"
    assert cfg.get("targets", "explain") == "local"
    assert cfg.get("targets", "vision") == "cloud"


def test_targets_value_outside_allowed_raises_naming_key(tmp_path: Path) -> None:
    path = _copy_example(tmp_path)
    _cut_section(path, "targets")
    path.write_text(
        path.read_text(encoding="utf-8") + '[targets]\ntag = "maybe"\n', encoding="utf-8"
    )
    with pytest.raises(ConfigError, match="targets.tag"):
        load_config(path, env={})


def test_host_file_missing_core_still_raises(tmp_path: Path) -> None:
    # Decoy: only [targets] is optional, so a missing required section still fails.
    path = _copy_example(tmp_path)
    _cut_section(path, "core")
    with pytest.raises(ConfigError, match=r"missing section \[core\]"):
        load_config(path, env={})


def _config_warnings(caplog: pytest.LogCaptureFixture) -> list[logging.LogRecord]:
    return [r for r in caplog.records if r.name == "kata_core.config"]


def _old_section_names(path: Path) -> set[str]:
    """Top-level sections a host file holds that the example does not define."""
    host = tomllib.loads(path.read_text(encoding="utf-8"))
    schema = tomllib.loads(EXAMPLE_PATH.read_text(encoding="utf-8"))
    return set(host) - set(schema)


def test_host_file_with_old_sections_loads_without_warning(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    path = _copy_example(tmp_path)
    path.write_text(
        path.read_text(encoding="utf-8")
        + '\n[routing]\ntag = "local"\n\n[provider_relay]\ntask_classes = "tag"\n',
        encoding="utf-8",
    )
    with caplog.at_level(logging.WARNING, logger="kata_core.config"):
        cfg = load_config(path, env={})
    assert _config_warnings(caplog) == []
    assert "routing" not in cfg.sections
    assert "provider_relay" not in cfg.sections
    assert cfg.get("core", "host") == "127.0.0.1"


def test_host_file_with_only_current_sections_logs_nothing(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level(logging.WARNING, logger="kata_core.config"):
        load_config(_copy_example(tmp_path), env={})
    assert _config_warnings(caplog) == []


def test_current_host_file_loads_without_warnings(caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level(logging.WARNING, logger="kata_core.config"):
        load_config(CURRENT_HOST, env={})
    assert _config_warnings(caplog) == []


def test_old_host_file_loads_and_ignores_every_old_section(
    caplog: pytest.LogCaptureFixture,
) -> None:
    old = _old_section_names(OLD_HOST)
    assert old
    with caplog.at_level(logging.WARNING, logger="kata_core.config"):
        cfg = load_config(OLD_HOST, env={})
    assert _config_warnings(caplog) == []
    assert not old & set(cfg.sections)
    assert cfg.get("targets", "vision") == "cloud"
