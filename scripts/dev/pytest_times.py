"""Print the pytest wall time, the budget warning and the slowest tests for check-all.

Usage: pytest_times.py JUNIT_XML SECONDS BUDGET_SECONDS
JUNIT_XML is the junit report pytest wrote; SECONDS is the wall time of the pytest step (whole
seconds); BUDGET_SECONDS is the time budget. Every printed line starts with "check-all: " so
run_parallel keeps it for a green job. Exit 0 always: a time over the budget is a WARNING line,
never a red gate, and a missing or broken report is one "unavailable" line.
"""

from __future__ import annotations

import sys
import xml.etree.ElementTree as ET
from pathlib import Path

PREFIX = "check-all: "
SLOWEST_COUNT = 10
EXIT_OK = 0
EXIT_USAGE = 2


def slowest_tests(junit_xml: Path, count: int) -> list[tuple[float, str]]:
    """Return the count slowest testcases of junit_xml as (seconds, name), slowest first.

    Raises OSError when the file cannot be read and ET.ParseError or ValueError when it is not a
    junit report with numeric testcase times.
    """
    root = ET.parse(junit_xml).getroot()
    cases: list[tuple[float, str]] = []
    for case in root.iter("testcase"):
        name = f"{case.get('classname', '')}::{case.get('name', '')}"
        cases.append((float(case.get("time", "")), name))
    cases.sort(key=lambda item: item[0], reverse=True)
    return cases[:count]


def report(junit_xml: Path, seconds: int, budget: int) -> list[str]:
    """Return the check-all lines: the wall time, the WARNING over budget, the slowest tests."""
    lines = [f"{PREFIX}pytest wall time {seconds}s (budget {budget}s)"]
    if seconds > budget:
        lines.append(
            f"{PREFIX}WARNING pytest wall time {seconds}s is over the budget {budget}s; "
            "set KATA_PYTEST_BUDGET_SECONDS to change the budget"
        )
    try:
        slowest = slowest_tests(junit_xml, SLOWEST_COUNT)
    except (OSError, ET.ParseError, ValueError) as err:
        lines.append(f"{PREFIX}pytest slowest tests unavailable: {junit_xml}: {err}")
        return lines
    lines.append(f"{PREFIX}pytest slowest {len(slowest)} tests:")
    lines.extend(f"{PREFIX}  {item_seconds:8.3f}s {name}" for item_seconds, name in slowest)
    return lines


def main(argv: list[str]) -> int:
    if len(argv) != 3:
        print("usage: pytest_times.py JUNIT_XML SECONDS BUDGET_SECONDS", file=sys.stderr)
        return EXIT_USAGE
    try:
        seconds = int(argv[1])
        budget = int(argv[2])
    except ValueError:
        print(
            f"{PREFIX}pytest times unavailable: SECONDS and BUDGET_SECONDS must be integers",
            file=sys.stderr,
        )
        return EXIT_USAGE
    for line in report(Path(argv[0]), seconds, budget):
        print(line)
    return EXIT_OK


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
