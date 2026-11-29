"""Admin CLI: create users. Sign-in is OIDC; users also appear on their first signed-in request.

    python -m kata_core.auth.admin create-user NAME

Config comes from KATA_CONFIG. There is no self sign-up path: an admin runs create-user for each person.
"""

from __future__ import annotations

import argparse
import sys
from collections.abc import Sequence
from typing import Any

import psycopg

from kata_core.config import ConfigError, load_config
from kata_core.storage.provision import connect
from kata_core.storage.users import create_user


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="kata_core.auth.admin", description="Kata admin CLI.")
    commands = parser.add_subparsers(dest="command", required=True)
    create = commands.add_parser("create-user", help="create a user named NAME")
    create.add_argument("name")
    return parser


def run(conn: psycopg.Connection[Any], argv: Sequence[str]) -> str:
    """Run one admin command on `conn`. Return the text to print."""
    args = build_parser().parse_args(argv)
    user_id = create_user(conn, args.name)
    return f"created user {user_id} {args.name}"


def main(argv: Sequence[str] | None = None) -> int:
    """Entry point: load config, run one command in its own transaction, print the result."""
    args = sys.argv[1:] if argv is None else list(argv)
    try:
        cfg = load_config()
        with connect(cfg) as conn:
            output = run(conn, args)
    except ConfigError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    print(output)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
