"""Config loader: TOML file plus KATA_<SECTION>_<KEY> env override.

The key set and the defaults live in config/kata.example.toml. This module
holds no default literals: a host file may leave out any key the example
defines that is not in NO_DEFAULT_KEYS (that key takes its example value),
and env vars override the file value, cast to its type.
"""

from __future__ import annotations

import functools
import logging
import os
import tomllib
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from types import MappingProxyType
from typing import Any

logger = logging.getLogger(__name__)
CONFIG_ENV = "KATA_CONFIG"
ENV_PREFIX = "KATA"
EXAMPLE_PATH = Path(__file__).resolve().parents[2] / "config" / "kata.example.toml"

_TRUE = {"1", "true", "yes", "on"}
_FALSE = {"0", "false", "no", "off"}

# trainer.max_courses_per_user: this value means no limit; any value below it is rejected.
MAX_COURSES_UNLIMITED = 0
_COURSE_LIMIT_KEY = ("trainer", "max_courses_per_user")

# [study].target_retention: the recall the scheduler aims for; a value outside the range is rejected.
_RETENTION_KEY = ("study", "target_retention")
TARGET_RETENTION_MIN = 0.70
TARGET_RETENTION_MAX = 0.85
# [study].misconception_retest_days: whole days before a misconception is retested; at least 1.
_RETEST_DAYS_KEY = ("study", "misconception_retest_days")

# [temperature]: per task class, the sampling temperature (0..2) sent with each call, or "" to send none.
TEMPERATURE_SECTION = "temperature"
TEMPERATURE_UNSET = ""
TEMPERATURE_MIN = 0
TEMPERATURE_MAX = 2

# Removed [targets] section: a host file that still holds it loads, and load_config logs one warning.
TARGETS_SECTION = "targets"
MODELS_SECTION = "models"
MODEL_TIERS_SECTION = "model_tiers"
MODEL_CHAINS_SECTION = "model_chains"
STUDY_SECTION = "study"
# A section a host file may leave out (or leave partly out): its missing keys take the example value.
OPTIONAL_SECTIONS = frozenset(
    {MODELS_SECTION, MODEL_TIERS_SECTION, MODEL_CHAINS_SECTION, STUDY_SECTION}
)
# Sections whose keys are names the host file picks (tier and task class names): every key the host
# file gives is read, not only the keys the example defines. load_routing checks their values.
DYNAMIC_SECTIONS = frozenset({MODEL_TIERS_SECTION, MODEL_CHAINS_SECTION})
# (section, key) pairs a host file must give: a missing one is a ConfigError naming it. These are the
# secrets, secret files and env names, hosts, URLs, endpoints, issuer and audience values, and the
# host-specific paths and dirs. Any other key the example defines takes its example value when the host
# file leaves it out.
NO_DEFAULT_KEYS = frozenset(
    {
        ("core", "host"),
        ("database", "host"),
        ("database", "password_env"),
        ("oidc", "issuer"),
        ("oidc", "audience"),
        ("oidc", "audiences"),
        ("learn_api", "base_url"),
        ("learn_api", "token_endpoint"),
        ("learn_api", "audience"),
        ("learn_api", "client_secret_env"),
        ("learn_api", "client_secret_file"),
        ("learn_api", "open_url_template"),
        ("term", "client_secret_env"),
        ("term", "client_secret_file"),
        ("modelhost", "info_url"),
        ("modelhost", "modelctl_path"),
        ("modelhost", "modelhost_dir"),
        ("reader", "spool_dir"),
        ("worker", "core_url"),
        ("worker", "core_hosts"),
        ("worker", "client_secret_env"),
        ("worker", "client_secret_file"),
    }
)


class ConfigError(Exception):
    """Config file missing, unreadable, incomplete, or holding a bad override."""


@dataclass(frozen=True)
class Config:
    sections: Mapping[str, Mapping[str, Any]]

    def get(self, section: str, key: str) -> Any:
        try:
            return self.sections[section][key]
        except KeyError as exc:
            raise ConfigError(f"no key {section}.{key}") from exc


def _read_toml(path: Path) -> dict[str, Any]:
    try:
        with path.open("rb") as fh:
            return tomllib.load(fh)
    except FileNotFoundError as exc:
        raise ConfigError(f"config file not found: {path}") from exc
    except (OSError, tomllib.TOMLDecodeError) as exc:
        raise ConfigError(f"cannot read config {path}: {exc}") from exc


def _inline_table(raw: str) -> dict[str, Any]:
    """Parse one inline TOML table from an env value. Raises ValueError (TOMLDecodeError too) if not one."""
    doc = tomllib.loads(f"value = {raw}")
    if list(doc) != ["value"] or not isinstance(doc["value"], dict):
        raise ValueError(raw)
    return doc["value"]


def _cast(raw: str, template: Any, name: str) -> Any:
    try:
        if isinstance(template, bool):
            lowered = raw.strip().lower()
            if lowered in _TRUE:
                return True
            if lowered in _FALSE:
                return False
            raise ValueError(raw)
        if isinstance(template, int):
            return int(raw)
        if isinstance(template, float):
            return float(raw)
        if isinstance(template, list):
            # Comma-separated list; an unsplit string would make list membership a substring test.
            return [item.strip() for item in raw.split(",") if item.strip()]
        if isinstance(template, dict):
            # A table (a [model_tiers] entry) takes one inline TOML table: {engine = "cloud", ...}.
            return _inline_table(raw)
        return raw
    except ValueError as exc:
        raise ConfigError(f"env override {name} is not a valid {type(template).__name__}") from exc


def _cast_temperature(raw: str, name: str) -> Any:
    """Env override of a [temperature] key: "" (blank) is TEMPERATURE_UNSET, anything else a float.

    Cast by the key's kind, not by the file default: a class whose default is "" still takes a number.
    """
    if raw.strip() == TEMPERATURE_UNSET:
        return TEMPERATURE_UNSET
    try:
        return float(raw)
    except ValueError as exc:
        raise ConfigError(f"env override {name} is not a number or empty: {raw!r}") from exc


def _is_temperature(value: Any) -> bool:
    """True for TEMPERATURE_UNSET, or a real number (not bool) from TEMPERATURE_MIN to TEMPERATURE_MAX."""
    if isinstance(value, str):
        return value == TEMPERATURE_UNSET
    if isinstance(value, bool) or not isinstance(value, int | float):
        return False
    return TEMPERATURE_MIN <= value <= TEMPERATURE_MAX


def _temperature_value(
    field: str, value: Any, env: Mapping[str, str], env_name: str, file_arg: object
) -> Any:
    """The [temperature] value of one key: its env override when set, else the file value; checked."""
    if env_name in env:
        value = _cast_temperature(env[env_name], env_name)
    if not _is_temperature(value):
        raise ConfigError(
            f"{TEMPERATURE_SECTION}.{field} must be a number from {TEMPERATURE_MIN} to "
            f'{TEMPERATURE_MAX}, or "" for none; got {value!r} in {file_arg}'
        )
    return value


def _is_course_limit(value: Any) -> bool:
    # bool is an int subclass in Python; TOML true/false must not pass as a limit.
    if isinstance(value, bool) or not isinstance(value, int):
        return False
    return value >= MAX_COURSES_UNLIMITED


def _is_target_retention(value: Any) -> bool:
    # bool is an int subclass in Python; TOML true/false must not pass as a retention.
    if isinstance(value, bool) or not isinstance(value, int | float):
        return False
    return TARGET_RETENTION_MIN <= value <= TARGET_RETENTION_MAX


def _is_positive_int(value: Any) -> bool:
    # bool is an int subclass in Python; TOML true/false must not pass as a day count.
    return isinstance(value, int) and not isinstance(value, bool) and value >= 1


def _section_values(
    section: str,
    keys: Mapping[str, Any],
    given: Mapping[str, Any],
    env: Mapping[str, str],
    file_arg: object,
) -> Mapping[str, Any]:
    """The checked values of one section: each key from the file, its env override applied."""
    values: dict[str, Any] = {}
    fields = given if section in DYNAMIC_SECTIONS else keys
    for field in fields:
        if field in given:
            value = given[field]
        elif (section, field) in NO_DEFAULT_KEYS:
            raise ConfigError(f"missing key {section}.{field} in {file_arg}")
        else:
            value = keys[field]
            logger.warning(
                "%s.%s is missing in %s: taking the example value", section, field, file_arg
            )
        env_name = f"{ENV_PREFIX}_{section}_{field}".upper()
        if section == TEMPERATURE_SECTION:
            value = _temperature_value(field, value, env, env_name, file_arg)
        elif env_name in env:
            value = _cast(env[env_name], value, env_name)
        if (section, field) == _COURSE_LIMIT_KEY and not _is_course_limit(value):
            raise ConfigError(
                f"{section}.{field} must be an integer >= {MAX_COURSES_UNLIMITED} "
                f"(0 = unlimited), got a {type(value).__name__}"
            )
        if (section, field) == _RETENTION_KEY and not _is_target_retention(value):
            raise ConfigError(
                f"{section}.{field} must be a number from {TARGET_RETENTION_MIN} to "
                f"{TARGET_RETENTION_MAX}, got {value!r} in {file_arg}"
            )
        if (section, field) == _RETEST_DAYS_KEY and not _is_positive_int(value):
            raise ConfigError(
                f"{section}.{field} must be a whole number of days >= 1, "
                f"got {value!r} in {file_arg}"
            )
        values[field] = value
    return MappingProxyType(values)


def load_config(
    path: str | os.PathLike[str] | None = None,
    env: Mapping[str, str] = os.environ,
) -> Config:
    """Load the config file at `path` (or env KATA_CONFIG), then apply env overrides."""
    file_arg = path if path is not None else env.get(CONFIG_ENV)
    if file_arg is None:
        raise ConfigError(f"no config path: pass path or set {CONFIG_ENV}")
    file_data = _read_toml(Path(file_arg))
    schema = _read_toml(EXAMPLE_PATH)
    sections: dict[str, Mapping[str, Any]] = {}
    for section, keys in schema.items():
        if not isinstance(keys, dict):
            raise ConfigError(f"example section {section} is not a table")
        given = file_data.get(section)
        if section in OPTIONAL_SECTIONS and given is None:
            given = {}
        if not isinstance(given, dict):
            raise ConfigError(f"missing section [{section}] in {file_arg}")
        if section in OPTIONAL_SECTIONS:
            # Example values first: a key the host file leaves out takes its example value.
            given = {**keys, **given}
        sections[section] = _section_values(section, keys, given, env, file_arg)
    if TARGETS_SECTION in file_data:
        logger.warning(
            "[%s] in %s is ignored: each task class takes its target from [%s] now",
            TARGETS_SECTION,
            file_arg,
            MODEL_CHAINS_SECTION,
        )
    return Config(sections=MappingProxyType(sections))


@functools.cache
def process_config() -> Config:
    """The Config of this process, read once: job handlers reuse it instead of re-reading per job."""
    return load_config()
