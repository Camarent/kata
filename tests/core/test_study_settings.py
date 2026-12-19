from unittest.mock import patch

import pytest

from kata_core.config import STUDY_SECTION, Config, ConfigError
from kata_core.study.settings import study_setting_int

KEY = "some_days"


def _config(study: dict[str, object]) -> Config:
    return Config(sections={STUDY_SECTION: study})


def test_missing_key_returns_the_default() -> None:
    with patch("kata_core.study.settings.process_config", return_value=_config({})):
        assert study_setting_int(KEY, 9) == 9


def test_present_key_is_parsed_as_an_int() -> None:
    with patch("kata_core.study.settings.process_config", return_value=_config({KEY: "14"})):
        assert study_setting_int(KEY, 9) == 14


def test_int_value_is_returned_as_is() -> None:
    with patch("kata_core.study.settings.process_config", return_value=_config({KEY: 3})):
        assert study_setting_int(KEY, 9) == 3


@pytest.mark.parametrize("bad", ["soon", "", "1.5", None], ids=["word", "empty", "float", "none"])
def test_bad_value_raises_config_error_naming_the_key(bad: object) -> None:
    with patch("kata_core.study.settings.process_config", return_value=_config({KEY: bad})):
        with pytest.raises(ConfigError, match=f"study.{KEY} must be a whole number"):
            study_setting_int(KEY, 9)
