"""Study settings: the one reader of the [study] config section.

Each study module names its key and default; this module does the lookup and the parse.
"""

from __future__ import annotations

from kata_core.config import STUDY_SECTION, ConfigError, process_config


def study_setting_int(key: str, default: int) -> int:
    """Return [study].`key` as an int, or `default` when the config lacks the key.

    Raises ConfigError when the value is present but is not a whole number.
    """
    study = process_config().sections.get(STUDY_SECTION, {})
    if key not in study:
        return default
    value = study[key]
    try:
        return int(value)
    except (TypeError, ValueError) as err:
        raise ConfigError(f"study.{key} must be a whole number, got {value!r}") from err
