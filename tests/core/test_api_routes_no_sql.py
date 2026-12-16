"""Guard: no route module calls `.execute(` on a connection. SQL belongs in the storage modules.

Parsed with `ast`, so a mention of `execute` in a comment or a string, or a method named `executor`,
does not count. Only a call whose function is an attribute named `execute` is a violation.
"""

from __future__ import annotations

import ast
from pathlib import Path

ROUTES_DIR = Path(__file__).resolve().parents[2] / "core" / "kata_core" / "api" / "routes"


def _execute_call_lines(source: str) -> list[int]:
    """Line numbers of every call whose function is an attribute named `execute`."""
    return [
        node.lineno
        for node in ast.walk(ast.parse(source))
        if isinstance(node, ast.Call)
        and isinstance(node.func, ast.Attribute)
        and node.func.attr == "execute"
    ]


def _route_violations() -> list[str]:
    """`file:line` for each `execute` call in a route module, sorted by path."""
    found: list[str] = []
    for path in sorted(ROUTES_DIR.rglob("*.py")):
        for lineno in _execute_call_lines(path.read_text(encoding="utf-8")):
            found.append(f"{path.relative_to(ROUTES_DIR.parents[2])}:{lineno}")
    return found


def test_route_modules_make_no_execute_calls() -> None:
    violations = _route_violations()
    assert violations == [], (
        "SQL must move to a storage module; execute calls in routes: " + ", ".join(violations)
    )


def test_guard_detects_an_execute_call() -> None:
    source = 'def route(conn):\n    conn.execute("select 1")\n'
    assert _execute_call_lines(source) == [2]


def test_guard_ignores_execute_in_comment_string_and_executor_name() -> None:
    source = (
        "# conn.execute('select 1') in a comment\n"
        "text = \"conn.execute('select 2')\"\n"
        "executor = make_executor()\n"
        "executor.run()\n"
        "pool.executor()\n"
    )
    assert _execute_call_lines(source) == []
