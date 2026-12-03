"""The worker's parsed config: read the TOML once per process, then reuse it.

Tests that change KATA_CONFIG call `worker_config.cache_clear()` before and after they run.
"""

from __future__ import annotations

from functools import cache

from kata_core.config import Config, load_config


@cache
def worker_config() -> Config:
    """The config from KATA_CONFIG, parsed on first call; raises ConfigError when it cannot be read."""
    return load_config()
