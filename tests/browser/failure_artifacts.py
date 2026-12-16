"""Failure artifacts for a failed browser test: a screenshot, the page source and the console log.

save_failure_artifacts writes the three files into one folder named by the test id. Each save is
guarded on its own: a dead browser, or a driver without get_log (Firefox), loses that one file and
never raises, so the failing test keeps its own outcome.
"""

from __future__ import annotations

import json
import logging
import re
from collections.abc import Callable
from pathlib import Path
from typing import Any

logger = logging.getLogger(__name__)

SCREENSHOT_NAME = "screenshot.png"
PAGE_SOURCE_NAME = "page-source.html"
CONSOLE_LOG_NAME = "console-log.json"
_UNSAFE_CHARS = re.compile(r"[^A-Za-z0-9_-]+")


def artifact_folder_name(test_id: str) -> str:
    """A single path component built from test_id: dots and separators become underscores."""
    cleaned = _UNSAFE_CHARS.sub("_", test_id).strip("_")
    return cleaned or "unnamed"


def _save_one(path: Path, produce: Callable[[], bytes | str]) -> None:
    """Write produce() to path; a failure is logged and dropped, never raised."""
    try:
        content = produce()
        path.parent.mkdir(parents=True, exist_ok=True)
        if isinstance(content, bytes):
            path.write_bytes(content)
        else:
            path.write_text(content, encoding="utf-8")
    # A diagnostic save must never change the outcome of the failing test: the error is logged here.
    except Exception:
        logger.exception("browser failure artifact %s not saved", path)


def save_failure_artifacts(driver: Any, test_id: str, root: Path) -> Path:
    """Save a screenshot, the page source and the browser console log of driver under root.

    The folder is root / artifact_folder_name(test_id). Returns that folder. Never raises.
    """
    folder = root / artifact_folder_name(test_id)
    _save_one(folder / SCREENSHOT_NAME, lambda: driver.get_screenshot_as_png())
    _save_one(folder / PAGE_SOURCE_NAME, lambda: driver.page_source)
    _save_one(folder / CONSOLE_LOG_NAME, lambda: json.dumps(driver.get_log("browser"), indent=2))
    return folder


def record_if_failed(item: Any, call: Any, report: Any, root: Path) -> Any:
    """Save the artifacts of a failed call phase that has a driver; return report unchanged.

    item needs funcargs and nodeid, call needs when, report needs failed (pytest objects in a hook).
    Only the call phase of a failed test with a driver fixture saves anything.
    """
    if call.when == "call" and report.failed and "driver" in item.funcargs:
        save_failure_artifacts(item.funcargs["driver"], item.nodeid, root)
    return report
