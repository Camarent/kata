"""Unit checks for the screenshot helper: file name, opt-out when unset, and no stray files."""

from __future__ import annotations

import tempfile
from pathlib import Path
from typing import Any

import pytest

from tests.browser.shots import SHOTS_DIR_ENV, shoot


class FakeDriver:
    """Records each save and writes a placeholder file at the path it was given."""

    def __init__(self) -> None:
        self.saved: list[str] = []

    def save_screenshot(self, filename: str) -> bool:
        self.saved.append(filename)
        Path(filename).write_bytes(b"png")
        return True


def test_shoot_writes_screen_browser_width_name(monkeypatch: pytest.MonkeyPatch) -> None:
    driver = FakeDriver()
    with tempfile.TemporaryDirectory() as shots_dir:
        monkeypatch.setenv(SHOTS_DIR_ENV, shots_dir)
        path = shoot(driver, "panel", "chrome", 360)
        names = sorted(p.name for p in Path(shots_dir).iterdir())
    assert path is not None
    assert path.name == "panel-chrome-360.png"
    assert names == ["panel-chrome-360.png"]
    assert driver.saved == [str(path)]


def test_shoot_writes_nothing_when_env_unset(monkeypatch: pytest.MonkeyPatch) -> None:
    driver: Any = FakeDriver()
    monkeypatch.delenv(SHOTS_DIR_ENV, raising=False)
    result = shoot(driver, "panel", "firefox", 1280)
    assert result is None
    assert driver.saved == []


def test_shoot_writes_nothing_when_env_empty(monkeypatch: pytest.MonkeyPatch) -> None:
    driver = FakeDriver()
    monkeypatch.setenv(SHOTS_DIR_ENV, "")
    result = shoot(driver, "panel", "firefox", 1280)
    assert result is None
    assert driver.saved == []
