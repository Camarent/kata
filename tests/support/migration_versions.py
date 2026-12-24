"""Migration version names read from the migrations folder, so a test needs no edit when a migration is added."""

from __future__ import annotations

from pathlib import Path

from kata_core.storage.provision import MIGRATION_GLOB, MIGRATIONS_DIR


def versions_from(first: str, migrations_dir: Path = MIGRATIONS_DIR) -> list[str]:
    """Return the version names from `first` to the newest migration, oldest first.

    Raises ValueError when `first` is not a migration in `migrations_dir`.
    """
    names = [path.stem for path in sorted(migrations_dir.glob(MIGRATION_GLOB))]
    if first not in names:
        raise ValueError(f"migration {first} not found in {migrations_dir}")
    return names[names.index(first) :]
