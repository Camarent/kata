"""Summarise the per-request latency log written by the core API middleware.

Reads log text from a file argument or from stdin. Each matching line gives the route template,
server_ms and wait_ms. The output has one line per route: the request count, and the median and
p95 of server_ms and of wait_ms. Lines that do not match are skipped and counted once at the end.
"""

from __future__ import annotations

import math
import re
import statistics
import sys
from collections import defaultdict
from collections.abc import Iterable

LINE_RE = re.compile(
    r"request method=(?P<method>\S+) route=(?P<route>\S+) status=(?P<status>\d+)"
    r" server_ms=(?P<server_ms>\d+(?:\.\d+)?) wait_ms=(?P<wait_ms>\d+)"
)


def p95(values: list[float]) -> float:
    """Nearest-rank 95th percentile of a non-empty list."""
    ordered = sorted(values)
    rank = math.ceil(0.95 * len(ordered))
    return ordered[rank - 1]


def summarise(lines: Iterable[str]) -> list[str]:
    """Return the report lines for the given log lines."""
    server: dict[str, list[float]] = defaultdict(list)
    wait: dict[str, list[float]] = defaultdict(list)
    skipped = 0
    for line in lines:
        match = LINE_RE.search(line)
        if match is None:
            skipped += 1
            continue
        route = match.group("route")
        server[route].append(float(match.group("server_ms")))
        wait[route].append(float(match.group("wait_ms")))

    report: list[str] = []
    for route in sorted(server):
        s_values = server[route]
        w_values = wait[route]
        report.append(
            f"{route} requests={len(s_values)}"
            f" server_ms median={statistics.median(s_values):.1f} p95={p95(s_values):.1f}"
            f" wait_ms median={statistics.median(w_values):.1f} p95={p95(w_values):.1f}"
        )
    if not report:
        report.append("no request lines found")
    if skipped:
        report.append(f"skipped {skipped} non-matching line(s)")
    return report


def main(argv: list[str] | None = None) -> int:
    args = sys.argv[1:] if argv is None else argv
    if args:
        try:
            with open(args[0], encoding="utf-8") as handle:
                lines = handle.readlines()
        except OSError as exc:
            print(f"latency_summary: cannot read {args[0]}: {exc}", file=sys.stderr)
            return 2
    else:
        lines = sys.stdin.readlines()
    for text in summarise(lines):
        print(text)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
