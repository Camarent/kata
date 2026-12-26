"""scripts/dev/check-all.sh: each test file runs in exactly one merge-side group.

The merge-side groups are the pytest job (the merge pytest expression over tests/) and the browser
smoke job (its -m expression over tests/browser). The expressions are read from check-all.sh, so a
change to a mode is checked here without editing this file. A file's marks are its tier mark (set
from its directory by tests/conftest.py) plus the registered markers it names. This is a file-level
approximation: all marks of a file count as one set. Files under tests/e2e run in no merge-side
group (they run in the full gate only) and must run in none. Browser files run in the merge-side
group only when the smoke expression selects them; the rest run in the full gate.

Each test file is also selected by at least one of the unit, merge or final gate: the gate
expressions nest, so the first of them (in unit, merge, final order) that selects a file owns
it, and a file that no gate expression selects has fallen out of every mode and fails the test.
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
FINAL_PYTEST_EXPR = _expression(r"run_full_tests\(\) \{ run_tests -m '([^']*)'")
UNIT_PYTEST_EXPR = _expression(r"unit\)\s+run_lint; run_tests -m '([^']*)'")
# The three gates in priority order, most specific first. The gate expressions nest (a file the
# unit expression selects is also selected by the merge and final expressions), so the first gate
# whose expression selects a file owns it; a file no gate expression selects owns nothing.
GATE_EXPRS = (
    ("unit", UNIT_PYTEST_EXPR),
    ("merge", MERGE_PYTEST_EXPR),
    ("final", FINAL_PYTEST_EXPR),
)
# The -m expression of each engine job (run_browser_firefox, run_browser_chrome).
FIREFOX_M_EXPR = _expression(r"run_browser_firefox\(\) \{[\s\S]*?run_browser_engine \w+ '([^']*)'")
CHROME_M_EXPR = _expression(r"run_browser_chrome\(\) \{[\s\S]*?run_browser_engine \w+ '([^']*)'")
ENGINE_JOBS = (("firefox", FIREFOX_M_EXPR), ("chrome", CHROME_M_EXPR))
BROWSER_ENGINES = tuple(job for job, _ in ENGINE_JOBS)
# The -m expression of the merge browser job (run_browser_smoke): the one browser case in --merge.
MERGE_BROWSER_M_EXPR = _expression(r"run_browser_smoke\(\) \{ run_browser_engine \w+ '([^']*)'")
# The -m expressions of the final mode's engine jobs (run_final_browser_firefox, run_final_browser_chrome).
FINAL_ENGINE_M_EXPRS = (
    _expression(r"run_final_browser_firefox\(\) \{[\s\S]*?run_browser_engine \w+ '([^']*)'"),
    _expression(r"run_final_browser_chrome\(\) \{[\s\S]*?run_browser_engine \w+ '([^']*)'"),
)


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
    """Count the merge-side groups (pytest job, browser smoke job) that select the file."""
    pytest_job = _selects(MERGE_PYTEST_EXPR, marks)
    browser_job = path.is_relative_to(BROWSER_DIR) and _selects(MERGE_BROWSER_M_EXPR, marks)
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
        elif path.is_relative_to(BROWSER_DIR):
            # Only the smoke file runs in --merge; every other browser file runs in the full gate.
            if merge_groups != int(_selects(MERGE_BROWSER_M_EXPR, _file_marks(path, registered))):
                problems.append(
                    f"{rel}: merge-side groups {merge_groups} do not match the smoke job"
                )
        elif merge_groups != 1:
            problems.append(f"{rel}: runs in {merge_groups} merge-side groups, want 1")
    assert not problems, "\n".join(problems)


def test_merge_browser_smoke_selects_exactly_the_named_smoke_file():
    """--merge runs only the browser smoke file named in the gate-fit report, and it is not empty.

    An empty selection would make the merge browser job run zero cases and still pass, so the
    selected set is pinned to exactly the named file.
    """
    registered = _registered_markers()
    selected = {
        path.relative_to(REPO_ROOT).as_posix()
        for path in _test_files()
        if path.is_relative_to(BROWSER_DIR)
        and _selects(MERGE_BROWSER_M_EXPR, _file_marks(path, registered))
    }
    assert selected == {"tests/browser/test_panel_flow.py"}


def _owning_gate(marks: frozenset[str]) -> str | None:
    """Return the one gate in GATE_EXPRS that owns a file with these marks, or None.

    The gate expressions nest, so ownership goes to the first gate in GATE_EXPRS order whose
    expression selects the file. None means no gate expression selects the file at all: the
    file has fallen out of every mode.
    """
    for name, expr in GATE_EXPRS:
        if _selects(expr, marks):
            return name
    return None


def test_each_test_file_is_selected_by_at_least_one_gate():
    """Every test file under tests/ is selected by at least one of unit, merge or final.

    Ownership goes to the first gate in precedence order that selects the file. The gate
    expressions are read from check-all.sh. A file selected by no gate expression
    fails the test, so a moved test cannot fall out of every mode. Files under tests/browser
    run in the browser engine jobs instead of the pytest expressions (the per-case test below
    pins exactly one engine job per browser case); files under tests/e2e belong to the final
    gate only (their browser cases are opt-in, -m browser).
    """
    registered = _registered_markers()
    problems = []
    for path in _test_files():
        marks = _file_marks(path, registered)
        rel = path.relative_to(REPO_ROOT).as_posix()
        if path.is_relative_to(BROWSER_DIR):
            if not any(_selects(expr, marks | {job}) for job, expr in ENGINE_JOBS):
                problems.append(f"{rel}: selected by no browser engine job")
        elif path.is_relative_to(E2E_DIR):
            selected = [name for name, expr in GATE_EXPRS if _selects(expr, marks)]
            if any(name != "final" for name in selected):
                problems.append(f"{rel}: e2e file selected by {selected}, want final only")
        elif _owning_gate(marks) is None:
            problems.append(f"{rel}: selected by no gate (unit, merge or final)")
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


def _full_mode_line(text: str) -> str:
    """Return the commands of the full) case of check-all.sh, up to its closing ;;."""
    match = re.search(r"^[ \t]*full\)(.*);;", text, re.M)
    assert match is not None, "check-all.sh has no full) mode line"
    return match.group(1)


def _runs_both_engines(mode_line: str) -> bool:
    """Return True when the mode line runs both the firefox and the chrome browser job."""
    engines = set(re.findall(r"\brun_browser_(\w+)", mode_line))
    return {"firefox", "chrome"} <= engines


def test_full_mode_runs_both_browser_engine_jobs():
    """The full gate runs run_browser_firefox and run_browser_chrome, so both engines run there."""
    mode_line = _full_mode_line(CHECK_ALL.read_text(encoding="utf-8"))
    assert _runs_both_engines(mode_line)


def test_full_mode_check_rejects_decoy_line_without_chrome():
    """Mutation check: a copy of the full line without run_browser_chrome fails the engine check."""
    mode_line = _full_mode_line(CHECK_ALL.read_text(encoding="utf-8"))
    decoy = mode_line.replace("browser_chrome=run_browser_chrome", "")
    assert decoy != mode_line
    assert not _runs_both_engines(decoy)


def _decorator_marks(node: ast.FunctionDef) -> frozenset[str]:
    """Return the names of the pytest.mark.<name> decorators on one test function."""
    names = set()
    for decorator in node.decorator_list:
        target = decorator.func if isinstance(decorator, ast.Call) else decorator
        if isinstance(target, ast.Attribute) and isinstance(target.value, ast.Attribute):
            if target.value.attr == "mark":
                names.add(target.attr)
    return frozenset(names)


def test_final_engine_jobs_select_exactly_the_core_browser_cases():
    """The final gate's engine jobs run a browser case only when the case carries the core marker.

    A case's marks are its file's registered marks, its own decorators and its engine marks. The
    core marker is not registered in pyproject.toml, so it comes from the decorators.
    """
    registered = _registered_markers()
    engine_marks = _engine_marks()
    problems = []
    for path in sorted(BROWSER_DIR.rglob("test_*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8"))
        file_marks = _file_marks(path, registered)
        for node in ast.walk(tree):
            if not (isinstance(node, ast.FunctionDef) and node.name.startswith("test_")):
                continue
            decorators = _decorator_marks(node)
            for engine in BROWSER_ENGINES:
                marks = file_marks | decorators | engine_marks[engine]
                selected = any(_selects(expr, marks) for expr in FINAL_ENGINE_M_EXPRS)
                if selected != ("core" in decorators):
                    problems.append(f"{path.name}::{node.name}[{engine}] final selected={selected}")
    assert not problems, "\n".join(problems)


def test_each_non_smoke_browser_file_is_selected_by_an_engine_job():
    """Every browser file except the smoke file is selected by an engine job with its own marks.

    Each engine job selects a case by the file's marks plus that engine's marks (set by
    tests/browser/conftest.py). A file no engine job selects would run in no full-gate browser job.
    """
    registered = _registered_markers()
    engine_marks = _engine_marks()
    problems = []
    for path in sorted(BROWSER_DIR.rglob("test_*.py")):
        marks = _file_marks(path, registered)
        if _selects(MERGE_BROWSER_M_EXPR, marks):
            continue
        picked = [job for job, expr in ENGINE_JOBS if _selects(expr, marks | engine_marks[job])]
        if not picked:
            problems.append(f"{path.name}: selected by no engine job (firefox or chrome)")
    assert not problems, "\n".join(problems)
