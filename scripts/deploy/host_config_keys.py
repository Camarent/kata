"""Compare the keys of the host config template with the VM's host config text.

Prints every dotted key path the template has and the VM text lacks. Values are never
printed. Keys the VM text has and the template lacks are ignored.
"""

from __future__ import annotations

import argparse
import sys
import tomllib
from pathlib import Path
from typing import Any


def _flatten(table: dict[str, Any], prefix: str = "") -> set[str]:
    keys: set[str] = set()
    for key, value in table.items():
        path = f"{prefix}{key}"
        if isinstance(value, dict) and value:
            keys |= _flatten(value, f"{path}.")
        else:
            keys.add(path)
    return keys


def main(template_path: Path, vm_text: str) -> int:
    """Return 0 when the VM text has every template key, 1 when keys are missing, 2 on bad input.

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
    missing = sorted(_flatten(template) - _flatten(vm))
    for key in missing:
        print(f"host-config: VM host config lacks key {key}")
    return 1 if missing else 0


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
