#!/usr/bin/env bash
# Repeat one pytest node N times while another browser test file runs in parallel, to show a
# flaky test holds under load.
#
#   scripts/dev/repeat-loaded.sh NODE_ID [--count N] [--pytest-bin P]
#
# A target under tests/browser is run with -m browser: browser tests are opt-in and
# tests/conftest.py deselects them unless the marker expression selects browser.
# N defaults to 10; P defaults to .venv/bin/pytest and is run as-is with -q.
# Last output line: "repeat-loaded: N repeats, K passed of N". Exit 0 when K == N, else 1.
# Scratch files go in a mktemp dir that the EXIT trap removes.
set -euo pipefail

DEFAULT_COUNT=10
DEFAULT_PYTEST_BIN=".venv/bin/pytest"
OTHER_FILE="tests/browser/test_panel_flow.py"
# Browser cases are opt-in by marker (tests/conftest.py reads markexpr and deselects them otherwise).
# Set it in PYTEST_ADDOPTS so the argv this helper passes stays the node id and the browser file.
export PYTEST_ADDOPTS="${PYTEST_ADDOPTS:-} -m browser"

die() { echo "repeat-loaded: $*" >&2; exit 2; }

node_id=""
count="$DEFAULT_COUNT"
pytest_bin="$DEFAULT_PYTEST_BIN"
while [ $# -gt 0 ]; do
  case "$1" in
    --count) [ $# -ge 2 ] || die "--count needs a value"; count="$2"; shift 2 ;;
    --pytest-bin) [ $# -ge 2 ] || die "--pytest-bin needs a value"; pytest_bin="$2"; shift 2 ;;
    -*) die "unknown argument: $1" ;;
    *) [ -z "$node_id" ] || die "one node id only, got a second: $1"; node_id="$1"; shift ;;
  esac
done
[ -n "$node_id" ] || die "usage: repeat-loaded.sh NODE_ID [--count N] [--pytest-bin P]"
case "$count" in
  ''|*[!0-9]*|0) die "--count must be a positive integer, got: $count" ;;
esac

node_marker=()
case "$node_id" in tests/browser/*|*/tests/browser/*) node_marker=(-m browser) ;; esac
other_marker=()
case "$OTHER_FILE" in tests/browser/*|*/tests/browser/*) other_marker=(-m browser) ;; esac

scratch="$(mktemp -d)"
other_pid=""
cleanup() {
  # Interrupted: stop the parallel run too. A normal exit has already waited for it.
  if [ -n "$other_pid" ]; then kill "$other_pid" 2>/dev/null || true; fi
  rm -rf "$scratch"
}
trap cleanup EXIT

"$pytest_bin" -q "${other_marker[@]}" "$OTHER_FILE" >"$scratch/other.log" 2>&1 &
other_pid=$!

passed=0
for ((run = 1; run <= count; run++)); do
  if "$pytest_bin" -q "${node_marker[@]}" "$node_id" >"$scratch/run.log" 2>&1; then
    passed=$((passed + 1))
  else
    echo "repeat-loaded: run $run of $count failed, last lines:" >&2
    tail -n 20 "$scratch/run.log" >&2
  fi
done

wait "$other_pid" || true
other_pid=""

echo "repeat-loaded: $count repeats, $passed passed of $count"
[ "$passed" -eq "$count" ]
