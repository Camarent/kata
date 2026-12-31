"""Guard: only the learning-record storage modules write the learning tables, and no SQL names concept_marks.

The scan parses every Python file under the package root and reads its string constants, so a
query split over lines is still seen. `find_violations` takes the root so a decoy tree can prove
the guard reports a bad write.
"""

from __future__ import annotations

import ast
import re
from pathlib import Path

import kata_core

WRITE_PATTERN = re.compile(
    r"\b(insert\s+into|update|delete\s+from)\s+(study_known_history|study_known|study_lower_questions)\b",
    re.IGNORECASE,
)
CONCEPT_MARKS_PATTERN = re.compile(
    r"\b(from|into|update|join|table)\s+concept_marks\b", re.IGNORECASE
)
ALLOWED_WRITERS = frozenset(
    {
        Path("storage/learning_record.py"),
        Path("storage/lower_questions.py"),
        Path("storage/users.py"),
    }
)


def _string_constants(tree: ast.AST) -> list[tuple[int, str]]:
    found: list[tuple[int, str]] = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Constant) and isinstance(node.value, str):
            found.append((node.lineno, node.value))
    return found


def find_violations(root: Path) -> list[str]:
    """Return one line per SQL statement under `root` that writes a learning table outside the
    allowed storage modules, or names concept_marks."""
    problems: list[str] = []
    for path in sorted(root.rglob("*.py")):
        rel = path.relative_to(root)
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        for lineno, text in _string_constants(tree):
            if CONCEPT_MARKS_PATTERN.search(text):
                problems.append(f"{rel}:{lineno} names concept_marks in SQL")
            if WRITE_PATTERN.search(text) and rel not in ALLOWED_WRITERS:
                problems.append(f"{rel}:{lineno} writes a learning table outside storage")
    return problems


def test_only_storage_modules_write_learning_tables() -> None:
    assert find_violations(Path(kata_core.__path__[0])) == []


def test_guard_reports_a_decoy_write(tmp_path: Path) -> None:
    decoy = tmp_path / "study" / "decoy.py"
    decoy.parent.mkdir()
    decoy.write_text(
        'SQL = """\nDELETE FROM study_known\nWHERE user_id = %s\n"""\n', encoding="utf-8"
    )
    problems = find_violations(tmp_path)
    assert problems == ["study/decoy.py:1 writes a learning table outside storage"]


def test_guard_reports_a_concept_marks_name_in_sql(tmp_path: Path) -> None:
    decoy = tmp_path / "study" / "reader.py"
    decoy.parent.mkdir()
    decoy.write_text('SQL = "SELECT state FROM concept_marks"\n', encoding="utf-8")
    assert find_violations(tmp_path) == ["study/reader.py:1 names concept_marks in SQL"]
