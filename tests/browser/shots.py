"""Screenshot helper for browser tests: one PNG per screen, written only when a directory is configured.

The directory comes from the environment variable named by SHOTS_DIR_ENV. When it is unset or empty,
shoot() writes nothing and returns None, so a normal browser run leaves no files behind.
"""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any

SHOTS_DIR_ENV = "KATA_BROWSER_SHOTS_DIR"


def shoot(driver: Any, screen: str, browser_name: str, width: int) -> Path | None:
    """Save the driver's current page as <screen>-<browser>-<width>.png and return its path.

    Returns None without touching the driver when SHOTS_DIR_ENV is unset or empty.
    """
    directory = os.environ.get(SHOTS_DIR_ENV)
    if not directory:
        return None
    path = Path(directory) / f"{screen}-{browser_name}-{width}.png"
    driver.save_screenshot(str(path))
    return path
