import tomllib
from pathlib import Path

from kata_core.config import EXAMPLE_PATH, load_config

ROOT = Path(__file__).resolve().parents[2]
TEST_CONFIG = ROOT / "config" / "kata.test.toml"
TEST_DB_PORT = 54329


def _load(path: Path) -> dict:
    with path.open("rb") as fh:
        return tomllib.load(fh)


def test_test_config_equals_example_except_database_port() -> None:
    example = _load(EXAMPLE_PATH)
    test_config = _load(TEST_CONFIG)
    assert test_config["database"]["port"] == TEST_DB_PORT
    test_config["database"]["port"] = example["database"]["port"]
    assert test_config == example


def test_load_config_reads_test_config_file() -> None:
    config = load_config(TEST_CONFIG, env={})
    assert config.get("database", "port") == TEST_DB_PORT
