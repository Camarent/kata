"""scripts/dev/shots-report.py: exit codes and missing-shot output against a temp dir.

The screen list is read from tests/browser/shot_screens.json; the expected names here are built
from that file with plain code, so the test does not import the script under test.
"""

from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
from itertools import product
from pathlib import Path
from types import ModuleType
from unittest.mock import patch

REPO_ROOT = Path(__file__).parents[2]
SCRIPT = REPO_ROOT / "scripts" / "dev" / "shots-report.py"
SCREEN_LIST = REPO_ROOT / "tests" / "browser" / "shot_screens.json"

EXPECTED_SCREENS = [
    "signin",
    "home",
    "scan-idle",
    "scan-running",
    "scan-done",
    "scan-done-partial",
    "scan-failed",
    "scan-failed-noreason",
    "scan-failed-no-engine",
    "scan-failed-server-down",
    "scan-fatal",
    "scan-too-large",
    "results",
    "settings",
    "settings-home",
    "local-model-ok",
    "local-model-failed",
    "server-down",
    "courses",
    "courses-states",
    "courses-wait-ended",
    "course-detail",
    "tracks",
    "track-detail",
    "track-delete",
    "exam",
    "settings-sites",
    "settings-jokes",
    "settings-appearance",
    "settings-cloud-key",
    "settings-cloud-setups",
    "settings-cloud-setup-edit",
    "settings-cloud-test",
    "scan-answered-by",
    "settings-transcripts",
    "ignored-list",
    "signout-confirm",
    "pin",
    "pin-collapsed",
    "card-main",
    "page-changed",
    "signed-out",
    "conn-detail",
    "offline-queue",
    "settings-connection",
    "settings-allowlist",
    "scan-results",
    "review",
    "card-scan",
    "card-summary",
    "card-scan-done",
    "card-summary-filled",
    "card-summary-failed",
    "card-quiz",
    "card-assistant",
    "card-daily",
    "card-explain-back",
    "card-study-quiz",
    "card-calibrate",
    "course-generate",
    "course-page",
    "list-detail",
    "list-edit",
    "list-rename",
    "list-delete",
    "course-regenerate",
    "quiz-run",
    "quiz-run-loading",
    "track-create",
    "track-create-budget-error",
    "source-add",
    "source-add-no-goal",
    "source-confirm-tree",
    "exam-result-entry",
    "focus-confirm",
    "joke-cloud",
    "failure-pending",
    "hl-hover-menu",
    "hl-which-one",
    "block-menu",
    "image-pin-menu",
    "inline-quiz-pin",
    "list-picker",
    "page-marks",
    "em-switch",
    "em-pin",
    "em-result",
    "em-proposals",
    "em-proposals-empty",
    "em-error",
    "em-unreadable",
    "em-import",
    "em-import-preview",
]


def _expected_pngs() -> list[str]:
    plan = json.loads(SCREEN_LIST.read_text(encoding="utf-8"))
    matrix = [
        f"{screen}-{scheme}-{browser}-{width}.png"
        for screen, scheme, browser, (width, _height) in product(
            plan["screens"], plan["schemes"], plan["browsers"], plan["sizes"]
        )
    ]
    scan_quality = [
        f"scan-quality-{state}-{browser}-{scheme}-{surface}.png"
        for state, browser, scheme, surface in product(
            plan["scan_quality"]["states"],
            plan["browsers"],
            plan["schemes"],
            plan["scan_quality"]["surfaces"],
        )
    ]
    return matrix + scan_quality


def _run(shot_dir: Path) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(SCRIPT), str(shot_dir)],
        capture_output=True,
        text=True,
        check=False,
    )


def _write_all(shot_dir: Path, names: list[str]) -> None:
    for name in names:
        (shot_dir / name).write_bytes(b"png")


def _load_report_module() -> ModuleType:
    """Import scripts/dev/shots-report.py by path. Caller patches sys.path so its own imports resolve."""
    spec = importlib.util.spec_from_file_location("shots_report", SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_screen_list_names_every_screen() -> None:
    plan = json.loads(SCREEN_LIST.read_text(encoding="utf-8"))
    assert plan["screens"] == EXPECTED_SCREENS


def test_report_requires_exactly_the_json_screens() -> None:
    # sys.path is restored when the block ends: the script inserts REPO_ROOT into it on import.
    with patch.object(sys, "path", [str(REPO_ROOT), *sys.path]):
        report = _load_report_module()
        plan = report.load_shot_plan()
        required = set(report.expected_names(plan))
    assert required == set(_expected_pngs())
    # EXPECTED_SCREENS is the independent source: a json drop turns this red.
    assert set(plan.screens) == set(EXPECTED_SCREENS)


def test_screen_list_has_browsers_sizes_and_schemes() -> None:
    plan = json.loads(SCREEN_LIST.read_text(encoding="utf-8"))
    assert plan["browsers"] == ["firefox", "chrome"]
    assert plan["sizes"] == [[390, 844], [1280, 800]]
    assert plan["schemes"] == ["light", "dark"]


def test_scan_quality_block_lists_states_and_surfaces() -> None:
    plan = json.loads(SCREEN_LIST.read_text(encoding="utf-8"))
    assert plan["scan_quality"] == {
        "states": ["running", "done", "failed"],
        "surfaces": ["panel", "page"],
    }


def test_scan_quality_shot_names_are_required(tmp_path: Path) -> None:
    names = _expected_pngs()
    gone = "scan-quality-failed-chrome-dark-page.png"
    assert gone in names
    names.remove(gone)
    _write_all(tmp_path, names)
    result = _run(tmp_path)
    assert result.returncode == 1
    assert f"missing {gone}" in result.stderr


def test_complete_dir_exits_0(tmp_path: Path) -> None:
    _write_all(tmp_path, _expected_pngs())
    result = _run(tmp_path)
    assert result.returncode == 0, result.stderr


def test_missing_shot_exits_1_and_names_it(tmp_path: Path) -> None:
    names = _expected_pngs()
    missing = "home-light-firefox-390.png"
    names.remove(missing)
    _write_all(tmp_path, names)
    result = _run(tmp_path)
    assert result.returncode == 1
    assert f"missing {missing}" in result.stderr


def test_every_missing_shot_is_listed(tmp_path: Path) -> None:
    names = _expected_pngs()
    gone = ["signin-dark-chrome-1280.png", "pin-light-firefox-390.png"]
    names = [name for name in names if name not in gone]
    _write_all(tmp_path, names)
    result = _run(tmp_path)
    assert result.returncode == 1
    for name in gone:
        assert f"missing {name}" in result.stderr


def test_zero_byte_shot_is_reported_missing(tmp_path: Path) -> None:
    names = _expected_pngs()
    empty = "home-light-firefox-390.png"
    _write_all(tmp_path, names)
    (tmp_path / empty).write_bytes(b"")
    result = _run(tmp_path)
    assert result.returncode == 1
    assert f"missing {empty}" in result.stderr
    assert f"found {empty}" not in result.stdout


def test_no_argument_exits_2() -> None:
    result = subprocess.run(
        [sys.executable, str(SCRIPT)], capture_output=True, text=True, check=False
    )
    assert result.returncode == 2
