---
paths: [tools/]
summary: Quality gate definitions (ruff, mypy, smoke, pytest, extension build and test) as plain commands
---
# tools

## Purpose
Declares the repo's quality gates. Each gate is a plain command and mirrors the full [scripts/dev/check-all.sh](../../scripts/dev/check-all.sh) chain. The full chain runs its pytest, extension, editor and browser jobs concurrently (see [docs/development.md](../development.md)). The browser step runs under pytest-xdist, `-n auto` capped at 4 workers. The gate's `--setup` also installs [requirements-browser.txt](../../requirements-browser.txt) into a fresh `.venv` when that file exists.

## Public surface
- [tools/gates.json](../../tools/gates.json) - top-level key `gates` ([tools/gates.json](../../tools/gates.json)); list of `{name, cmd}`:
  - `ruff` - `.venv/bin/ruff check .` ([tools/gates.json](../../tools/gates.json))
  - `mypy` - `.venv/bin/mypy core` ([tools/gates.json](../../tools/gates.json))
  - `smoke` - `.venv/bin/python -m pytest tests -m smoke` ([tools/gates.json](../../tools/gates.json)); runs the marker tests only, the dojo smoke script is removed
  - `pytest` - `.venv/bin/python -m pytest tests --cov=core --cov=worker --cov-report=term -m 'not flaky'` ([tools/gates.json](../../tools/gates.json))
  - `extension-build` - `npm --prefix extension run build` ([tools/gates.json](../../tools/gates.json))
  - `extension-test` - `npm --prefix extension run test:cov` ([tools/gates.json](../../tools/gates.json))

## Key files
- [tools/gates.json](../../tools/gates.json) - the only file. Gate names are checked exactly by [tests/foundation/test_gates.py](../../tests/foundation/test_gates.py).

## Invariants and gotchas
- Gate names are exact (`test_entry_names_are_exact`); renaming breaks the test.
- No `cmd` may contain the qrun wrapper (`test_no_cmd_runs_through_qrun`, [tests/foundation/test_gates.py](../../tests/foundation/test_gates.py)); the expected list lives in `EXPECTED_GATES` ([tests/foundation/test_gates.py](../../tests/foundation/test_gates.py)), so change both together.
- Lint and type config live in [pyproject.toml](../../pyproject.toml) (`[tool.ruff]` line length 100; `[tool.mypy]` strict on `core`). Runtime dependencies sit in `[project]` `dependencies`, which includes `PyJWT[crypto]==2.13.0` (the OIDC token check in `core`; device tokens are gone); tools do not read them.

## Depends on / used by
- Depends on: `.venv` tools (ruff, mypy, pytest), npm in `extension/` (versions TODO(verify): no `engines` field in any `package.json`; root `.nvmrc` pins Node 26).
- Used by: [tests/foundation/test_gates.py](../../tests/foundation/test_gates.py).
