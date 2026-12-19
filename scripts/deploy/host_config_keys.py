"""Compare the keys of the host config template with the VM's host config text.

Prints every dotted key path the template has and the VM text lacks, with whether the key has a
default (the core config loader fills it in) or none. Values are never printed. Keys the VM text
has and the template lacks are ignored.
"""

from __future__ import annotations

import argparse
import functools
import importlib.util
import sys
import tomllib
from pathlib import Path
from types import ModuleType
from typing import Any

CORE_CONFIG_RELATIVE = Path("core") / "kata_core" / "config.py"
CORE_CONFIG_MODULE = "_kata_host_config_keys_core_config"


def _flatten(table: dict[str, Any], prefix: str = "") -> set[str]:
    keys: set[str] = set()
    for key, value in table.items():
        path = f"{prefix}{key}"
        if isinstance(value, dict) and value:
            keys |= _flatten(value, f"{path}.")
        else:
            keys.add(path)
    return keys


def _core_config_path() -> Path:
    """Return the core config module, found by walking up from this script's file."""
    for parent in Path(__file__).resolve().parents:
        candidate = parent / CORE_CONFIG_RELATIVE
        if candidate.is_file():
            return candidate
    raise RuntimeError(f"no {CORE_CONFIG_RELATIVE.as_posix()} above this script")


@functools.cache
def _core_config() -> ModuleType:
    """Load the core config module by file path; it imports only the standard library."""
    path = _core_config_path()
    spec = importlib.util.spec_from_file_location(CORE_CONFIG_MODULE, path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"cannot load core config module {path}")
    module = importlib.util.module_from_spec(spec)
    # dataclasses resolve string annotations through sys.modules, so register before running.
    sys.modules[CORE_CONFIG_MODULE] = module
    spec.loader.exec_module(module)
    return module


def _has_default(key: str) -> bool:
    """Return True when the core loader fills the dotted key when the host file leaves it out."""
    config = _core_config()
    first, _, _ = key.partition(".")
    if first in config.OPTIONAL_SECTIONS:
        return True
    section, _, leaf = key.rpartition(".")
    return (section, leaf) not in config.NO_DEFAULT_KEYS


def main(template_path: Path, vm_text: str) -> int:
    """Return 0 when every missing template key has a default, 1 when any lacks one, 2 on bad input.

    Raises nothing: an unreadable template or invalid TOML is reported on stderr with exit 2.
    """
    try:
        with template_path.open("rb") as handle:
            template = tomllib.load(handle)
    except (OSError, ValueError) as exc:
        # TOMLDecodeError and UnicodeDecodeError are both ValueError subclasses.
        print(f"host_config_keys: cannot read template {template_path}: {exc}", file=sys.stderr)
        return 2
    try:
        vm = tomllib.loads(vm_text)
    except tomllib.TOMLDecodeError as exc:
        print(f"host_config_keys: VM host config is not valid TOML: {exc}", file=sys.stderr)
        return 2
    try:
        _core_config()
    except (ImportError, NameError, OSError, RuntimeError, SyntaxError, TypeError) as exc:
        # Any failure loading the core module (import, name, syntax or type error) is bad input here:
        # exit 2, so the shell does not read it as a template key without a default (exit 1).
        print(f"host_config_keys: cannot load core config defaults: {exc}", file=sys.stderr)
        return 2
    missing = sorted(_flatten(template) - _flatten(vm))
    lacking_default = False
    for key in missing:
        if _has_default(key):
            print(f"host-config: VM host config lacks key {key}: default used")
        else:
            lacking_default = True
            print(f"host-config: VM host config lacks key {key}: no default")
    return 1 if lacking_default else 0


def _parse_args(argv: list[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Report template keys missing from the VM host config."
    )
    parser.add_argument("template", type=Path, help="host config template (TOML)")
    parser.add_argument("vm_file", type=Path, help="the VM's host config (TOML)")
    return parser.parse_args(argv)


if __name__ == "__main__":
    args = _parse_args(sys.argv[1:])
    try:
        text = args.vm_file.read_text(encoding="utf-8")
    except (OSError, ValueError) as exc:
        print(
            f"host_config_keys: cannot read VM host config {args.vm_file}: {exc}", file=sys.stderr
        )
        sys.exit(2)
    sys.exit(main(args.template, text))
