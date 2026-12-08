"""scripts/dev/check-all.sh: each test file runs in exactly one merge-side group.

The merge-side groups are the pytest job (the merge pytest expression over tests/) and the browser
job (its -m expression over tests/browser). The expressions are read from check-all.sh, so a change
to a mode is checked here without editing this file. A file's marks are its tier mark (set from its
directory by tests/conftest.py) plus the registered markers it names. This is a file-level
approximation: all marks of a file count as one set. Files under tests/e2e run in no merge-side
group (they run in the full gate only) and must run in none.
"""

from __future__ import annotations

import ast
import importlib.util
import re
from collections.abc import Callable
from pathlib import Path
from types import SimpleNamespace
from typing import Any

REPO_ROOT = Path(__file__).parents[2]
CHECK_ALL = REPO_ROOT / "scripts" / "dev" / "check-all.sh"
PYPROJECT = REPO_ROOT / "pyproject.toml"
TESTS_DIR = REPO_ROOT / "tests"
BROWSER_DIR = TESTS_DIR / "browser"
E2E_DIR = TESTS_DIR / "e2e"
# Tier mark per first directory under tests/, as set by tests/conftest.py.
TIER_MARK_BY_DIR = {"core": "integration", "e2e": "e2e", "browser": "browser"}


def _expression(pattern: str) -> str:
    """Return the group of `pattern` found in check-all.sh (the -m expression of one mode)."""
    match = re.search(pattern, CHECK_ALL.read_text(encoding="utf-8"))
    assert match is not None, f"check-all.sh has no line matching {pattern!r}"
    return match.group(1)


MERGE_PYTEST_EXPR = _expression(r"run_merge_tests\(\) \{ run_tests -m '([^']*)'")
# The -m expression of each engine job (run_browser_firefox, run_browser_chrome).
FIREFOX_M_EXPR = _expression(r"run_browser_firefox\(\) \{ run_browser_engine \w+ '([^']*)'")
CHROME_M_EXPR = _expression(r"run_browser_chrome\(\) \{ run_browser_engine \w+ '([^']*)'")
ENGINE_JOBS = (("firefox", FIREFOX_M_EXPR), ("chrome", CHROME_M_EXPR))
BROWSER_ENGINES = tuple(job for job, _ in ENGINE_JOBS)


def _registered_markers() -> frozenset[str]:
    """Return the marker names registered in pyproject.toml."""
    return frozenset(re.findall(r'^\s*"(\w+):', PYPROJECT.read_text(encoding="utf-8"), re.M))


def _selects(expression: str, marks: frozenset[str]) -> bool:
    """Evaluate a pytest -m expression (only names, not, and, or) over a set of marks."""
    return _evaluate(ast.parse(expression, mode="eval").body, lambda name: name in marks)


def _evaluate(node: ast.expr, has: Callable[[str], bool]) -> bool:
    if isinstance(node, ast.BoolOp):
        results = [_evaluate(value, has) for value in node.values]
        return all(results) if isinstance(node.op, ast.And) else any(results)
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.Not):
        return not _evaluate(node.operand, has)
    if isinstance(node, ast.Name):
        return has(node.id)
    raise ValueError(f"unsupported node in a check-all.sh expression: {ast.dump(node)}")


def _file_marks(path: Path, registered: frozenset[str]) -> frozenset[str]:
    """Return the tier mark of the file's directory plus the registered markers it names."""
    marks = {name for name in re.findall(r"pytest\.mark\.(\w+)", path.read_text(encoding="utf-8"))}
    marks &= registered
    tier = TIER_MARK_BY_DIR.get(path.relative_to(TESTS_DIR).parts[0])
    if tier is not None:
        marks.add(tier)
    return frozenset(marks)


def _merge_groups(path: Path, marks: frozenset[str]) -> int:
    """Count the merge-side groups (pytest job, browser job) that select the file."""
    pytest_job = _selects(MERGE_PYTEST_EXPR, marks)
    browser_job = path.is_relative_to(BROWSER_DIR) and any(
        _selects(expr, marks | {engine}) for engine, expr in ENGINE_JOBS
    )
    return int(pytest_job) + int(browser_job)


def _test_files() -> list[Path]:
    return sorted(TESTS_DIR.rglob("test_*.py"))


def test_each_test_file_runs_in_exactly_one_merge_side_group():
    registered = _registered_markers()
    problems = []
    for path in _test_files():
        merge_groups = _merge_groups(path, _file_marks(path, registered))
        rel = path.relative_to(REPO_ROOT).as_posix()
        if path.is_relative_to(E2E_DIR):
            if merge_groups:
                problems.append(f"{rel}: e2e file runs in a merge-side group")
        elif merge_groups != 1:
            problems.append(f"{rel}: runs in {merge_groups} merge-side groups, want 1")
    assert not problems, "\n".join(problems)


def _browser_cases() -> list[tuple[Path, str, str]]:
    """Return (file, test function, engine) for every browser test function, once per engine."""
    return [
        (path, node.name, engine)
        for path in sorted(BROWSER_DIR.rglob("test_*.py"))
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8")))
        if isinstance(node, ast.FunctionDef) and node.name.startswith("test_")
        for engine in BROWSER_ENGINES
    ]


class _CaseItem:
    """A collected browser case stand-in: its callspec parameters and the markers added to it."""

    def __init__(self, engine: str) -> None:
        self.callspec = SimpleNamespace(params={"browser_name": engine})
        self.marks: list[str] = []

    def add_marker(self, marker: Any) -> None:
        self.marks.append(marker.name)


def _engine_marks() -> dict[str, frozenset[str]]:
    """Return the marks tests/browser/conftest.py adds to one case of each engine."""
    spec = importlib.util.spec_from_file_location("browser_conftest", BROWSER_DIR / "conftest.py")
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    marks: dict[str, frozenset[str]] = {}
    for engine in BROWSER_ENGINES:
        item = _CaseItem(engine)
        module.pytest_collection_modifyitems([item])
        marks[engine] = frozenset(item.marks)
    return marks


def test_browser_engine_jobs_select_each_browser_case_exactly_once():
    cases = _browser_cases()
    assert cases, "no browser test functions found under tests/browser"
    registered = _registered_markers()
    engine_marks = _engine_marks()
    problems = []
    for path, func, engine in cases:
        # A case's marks: its file's marks plus the engine marks conftest.py gives it.
        marks = _file_marks(path, registered) | engine_marks[engine]
        picked = [job for job, expr in ENGINE_JOBS if _selects(expr, marks)]
        if len(picked) != 1:
            problems.append(
                f"{path.name}::{func}[{engine}] runs in {len(picked)} engine jobs, want 1"
            )
    assert not problems, "\n".join(problems)
