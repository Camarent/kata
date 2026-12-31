#!/usr/bin/env bash
# Every gate for one checkout, safe to run in several worktrees at the same time.
# Sequential modes stop at the first red step; merge, final and full run their concurrent jobs to the end,
# then exit 1 for the first red job.
#
#   scripts/dev/check-all.sh          full chain: ruff, mypy, smoke tests (-m smoke), extension build,
#                                     then the concurrent jobs (pytest with coverage, -m 'not flaky and
#                                     not browser'; extension test and js audit; editor test; browser
#                                     tests), then the jscpd duplication report. The pytest job fails
#                                     below 90 percent line coverage of core and worker (final and full only)
#   scripts/dev/check-all.sh --unit   ruff, mypy, pytest -m 'not integration and not e2e and not smoke'
#   scripts/dev/check-all.sh --py     ruff, mypy, pytest (with coverage) only: the Python part of the
#                                     full run, without the -m filter
#   scripts/dev/check-all.sh --merge  ruff, mypy, pytest -m 'not e2e and not browser' (no coverage), extension
#                                     build and test, editor test, and the browser smoke (-m 'browser and
#                                     smoke', one case per engine), run as concurrent jobs. The browser tier
#                                     is always the smoke, whatever the diff touches; the full browser tier
#                                     runs in the full gate. The browser cases need browsers installed;
#                                     without them the firefox job skips.
#   scripts/dev/check-all.sh --final  the merge jobs plus one browser job per engine selecting the core
#                                     marker (-m 'browser and firefox and core', -m 'browser and chrome and
#                                     core'). Same build and browser deps as merge; the core cases add to
#                                     the smoke, so the final gate runs more of the browser tier than merge. The
#                                     two engine jobs run concurrently with each other, and start only after every
#                                     merge job passed (memory limit): a red merge job ends the run before them.
#   merge, final and full: the extension build runs once, and the browser deps install once, before the
#                                     jobs start. The jobs (pytest, extension tests and js audit, browser
#                                     tests, editor tests) run concurrently, except the final engine jobs
#                                     (--final). The browser tests read a
#                                     private copy of the built extension/dist, so the extension tests'
#                                     rebuild cannot race them. The script waits for every
#                                     job and exits 1 with CHECK-ALL FAILED at <job> for the first red one.
#                                     Each job logs to its own file under the run dir; a red job's log is
#                                     printed, a green job prints only its "check-all:" notice lines (skip
#                                     lines). Ctrl-C kills the jobs before the run dir is removed.
#   scripts/dev/check-all.sh --ext    extension build and test (with coverage) only; also the editor
#   scripts/dev/check-all.sh --editor editor build and test (with coverage) only
#   scripts/dev/check-all.sh --browser  browser tests (tests/browser, -m browser) through selenium.
#                                     Needs scripts/dev/install-browsers.sh; without it nothing is
#                                     built or installed, the step prints a skip line and exits 0.
#                                     Starts the shared Postgres: the OIDC sign-in test runs a real core.
#   scripts/dev/check-all.sh --relay  the relay stub e2e files (tests/e2e/test_relay_stub_ok.py and
#                                     tests/e2e/test_relay_stub_cases.py, -m browser) through the browser
#                                     opt-in. Builds the extension and starts the shared Postgres. Without
#                                     firefox or geckodriver it exits 1 (never a skip: a relay gate with no run is red).
#                                     Not part of merge, final, unit, py or full: the relay changes gate it by path
#                                     (scripts/dev/relay_changed.py, scripts/dev/relay-paths.txt).
#   Modes unit and py, and the smoke and pytest steps of full, exclude the browser marker
#   (-m 'not browser'); only merge, final, full, --browser and --relay run the browser tests.
#   Screenshot tests (marker shots, the test_shots_*.py files) run only when a UI file changed. Modes
#   final, full and --browser call scripts/dev/ui_changed.py once before the jobs (select_shots):
#   exit 10 (no UI change) skips them and prints one "check-all:" line; exit 0 runs them and saves the
#   pictures to <shots dir>/<short HEAD sha>, with REVIEW.txt (the scope) written there. Any other exit,
#   or a missing selector or git sha, runs them without a picture folder. A caller that sets
#   KATA_BROWSER_SHOTS_DIR always runs them into that folder. Modes merge, unit, py, ext, editor and
#   relay do not change.
#   Coverage prints term tables into the log. The jscpd report prints a duplicate summary and
#   never fails the gate: it has no threshold and its exit code is ignored.
#   scripts/dev/check-all.sh --setup  create .venv and extension/node_modules when missing, run nothing
#                                     (the pipeline's worktree_setup uses it, so a new worktree starts ready)
#   scripts/dev/check-all.sh --ci-python  the CI python job: ruff, mypy, setup, then pytest -m 'not e2e and not
#                                     browser' with the final coverage minimum (--cov-fail-under=90), then pytest
#                                     -m 'e2e and not browser' (no coverage). Never starts Postgres: the CI
#                                     workflow postgres service provides it.
#   scripts/dev/check-all.sh --ci-js  the CI js job: extension build, extension test:cov with madge and knip,
#                                     then editor build and test:cov (no Python setup).
#   scripts/dev/check-all.sh --ci-chrome  the CI chrome job: the full chrome browser tier (-m 'browser and
#                                     chrome'). Exits 1 with CHECK-ALL FAILED when no google-chrome, chromium or
#                                     chromium-browser, or no chromedriver, is on PATH (never a skip).
#   scripts/dev/check-all.sh --ci-firefox  the CI firefox job: the full firefox browser tier (-m 'browser and
#                                     firefox'). Exits 1 with CHECK-ALL FAILED when install-browsers.sh --status
#                                     fails (never a skip).
#   The --ci-chrome and --ci-firefox modes select the screenshot tests through scripts/dev/ui_changed.py --ci
#   (exit 10 drops them; any other exit keeps them, into tests/browser-shots).
#   Mode flags exclude each other: a combination exits 2.
#   scripts/dev/check-all.sh --py tests/scripts/test_x.py  --py also takes test paths (tests/*.py or
#                                     tests/*/*.py); they select the pytest run. Other modes exit 2 on them.
#   Smoke tests (-m smoke) live in tests/e2e/test_fixtures.py (2 today). An empty selection is red.
#
# Isolation between concurrent runs:
#   - .venv and extension/node_modules are per checkout, created when missing.
#   - One shared Postgres serves all runs. It is started under a lock, reused, and never stopped
#     here (stop it by hand with scripts/dev/pg.sh stop). Tests create and drop their own
#     scratch databases (kata_dev_t<random>), so runs do not see each other's data.
#   - Each run gets its own TMPDIR, removed on exit.
#
# Env read by this script:
#   KATA_QRUN   path to qrun.py. Set: each step runs as python3 -I "$KATA_QRUN" -- <step> (one
#               OK line, or the failing pieces with the log path). Unset or missing: steps run
#               directly. The exit code decides red or green either way.
#   KATA_PG_*   passed to scripts/dev/pg.sh (port, data directory, mode, image).
#   KATA_PYTEST_BUDGET_SECONDS  time budget of the pytest step, in unit seconds (default 480). Over it:
#               one WARNING line, the exit code stays 0.
# Env set by this script (only when not already set):
#   GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=safe.directory GIT_CONFIG_VALUE_0='*'  (git in worktrees)
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
QRUN="${KATA_QRUN:-}"
# Upper bound on the browser test workers (-n auto picks one per core): each worker starts a Firefox
# and a Chrome, so a big core count would overload the box. Two workers keep the browser load below
# the pytest and extension jobs that run alongside it.
BROWSER_MAX_WORKERS=2

MODE_FLAG=""
PYTEST_TARGETS=()
for arg in "$@"; do
  case "$arg" in
    --unit|--py|--merge|--final|--ext|--editor|--setup|--browser|--relay)
      if [ -n "$MODE_FLAG" ]; then
        echo "check-all: mode flags cannot be combined: $MODE_FLAG $arg" >&2
        exit 2
      fi
      MODE_FLAG="$arg"
      ;;
    --ci-python|--ci-js|--ci-chrome|--ci-firefox)
      if [ -n "$MODE_FLAG" ]; then
        echo "check-all: mode flags cannot be combined: $MODE_FLAG $arg" >&2
        exit 2
      fi
      MODE_FLAG="$arg"
      ;;
    tests/*.py|tests/*/*.py) PYTEST_TARGETS+=("$arg") ;;
    *) echo "check-all: unknown argument: $arg" >&2; exit 2 ;;
  esac
done
if [ "${#PYTEST_TARGETS[@]}" -gt 0 ] && [ "$MODE_FLAG" != "--py" ]; then
  echo "check-all: test paths need --py: ${PYTEST_TARGETS[*]}" >&2
  exit 2
fi
MODE="${MODE_FLAG#--}"
MODE="${MODE:-full}"

# Python coverage (PY_COV_ARGS) is reported only by py, final and full. Only final and full enforce its
# 90 percent minimum (--cov-fail-under) for core and worker; py reports it without a minimum, so a
# partial run is never held to it. unit and merge run no coverage: nobody reads the number there.
# The extension and editor test:cov scripts (JS_TEST_SCRIPT) run only where coverage is wanted: the
# extension in final, full and ext; the editor in final, full, ext and editor. Merge runs the plain
# test scripts. The extension's vitest minimum applies wherever its test:cov runs. The editor's vitest
# minimum (85 percent lines) applies wherever the editor test:cov runs (final, full, ext, editor).
# The --ci-* modes enforce the same pytest 90 percent minimum (ci-python) and the same extension and
# editor vitest minimums (ci-js) as final and full. Wiring them into the CI workflow is pending:
# ci.yml runs the steps directly today and does not call the --ci-* modes yet.
case "$MODE" in
  ci-python) PY_COV_ARGS=(--cov=core --cov=worker --cov-report=term --cov-fail-under=90); JS_TEST_SCRIPT=test:cov ;;
  unit|merge) PY_COV_ARGS=(); JS_TEST_SCRIPT=test ;;
  final|full) PY_COV_ARGS=(--cov=core --cov=worker --cov-report=term --cov-fail-under=90); JS_TEST_SCRIPT=test:cov ;;
  *) PY_COV_ARGS=(--cov=core --cov=worker --cov-report=term); JS_TEST_SCRIPT=test:cov ;;
esac

export GIT_CONFIG_COUNT="${GIT_CONFIG_COUNT:-1}"
export GIT_CONFIG_KEY_0="${GIT_CONFIG_KEY_0:-safe.directory}"
export GIT_CONFIG_VALUE_0="${GIT_CONFIG_VALUE_0:-*}"
export PYTHONDONTWRITEBYTECODE=1

cd "$REPO_ROOT"

RUN_TMP="$(mktemp -d "${TMPDIR:-/tmp}/kata-check.XXXXXX")"
trap 'rm -rf "$RUN_TMP"' EXIT
export TMPDIR="$RUN_TMP"
# mypy and ruff caches live under the run dir too, so a run leaves no cache behind and runs do not share one.
export MYPY_CACHE_DIR="$RUN_TMP/mypy"
export RUFF_CACHE_DIR="$RUN_TMP/ruff"

# Run one command through qrun when KATA_QRUN is set, else directly.
run_cmd() {
  if [ -n "$QRUN" ] && [ -f "$QRUN" ]; then
    python3 -I "$QRUN" -- "$@"
  else
    "$@"
  fi
}

# step <name> <command...>: run one command through run_cmd; exit 1 on red. Outside a job it prints
# CHECK-ALL FAILED at <name>. Inside a job (CHECK_ALL_JOB set) it prints one "check-all:" line
# instead: run_parallel prints the CHECK-ALL FAILED line for the job, once.
# On green it prints "check-all: step <name> took <N>s" (whole seconds); run_parallel keeps that line.
step() {
  local name="$1" start="$SECONDS"
  shift
  if ! run_cmd "$@"; then
    if [ -n "${CHECK_ALL_JOB:-}" ]; then
      echo "check-all: step $name failed"
      exit 1
    fi
    echo "CHECK-ALL FAILED at $name"
    exit 1
  fi
  echo "check-all: step $name took $((SECONDS - start))s"
}

# timed <name> <function>: run one setup or serial function without run_cmd, then print the same
# "check-all: step <name> took <N>s" line as step. A failing function ends the script (set -e).
timed() {
  local name="$1" start="$SECONDS"
  shift
  "$@"
  echo "check-all: step $name took $((SECONDS - start))s"
}

setup_python() {
  if [ -x .venv/bin/python ]; then
    # A venv on another minor than the 3.14 pin is stale: rebuild it. A matching one is kept.
    case "$(.venv/bin/python --version 2>&1)" in
      "Python 3.14."*) return 0 ;;
    esac
    uv venv -q --clear --python 3.14 .venv
  else
    uv venv -q --python 3.14 .venv
  fi
  python3 - > .venv/requirements.txt <<'PY'
import tomllib

with open("pyproject.toml", "rb") as f:
    data = tomllib.load(f)
print("\n".join(data["project"]["dependencies"] + data["dependency-groups"]["dev"]))
PY
  # uv pip install ignores [tool.uv.sources]: pass the project's own extra index (the CPU torch index) by hand.
  extra_index="$(python3 - <<'PY'
import tomllib

with open("pyproject.toml", "rb") as f:
    uv = tomllib.load(f).get("tool", {}).get("uv", {})
# The index the torch source names, not the first index listed.
name = uv.get("sources", {}).get("torch", {}).get("index")
if name:
    url = next((i["url"] for i in uv.get("index", []) if i.get("name") == name), None)
    if url is None:
        # A source naming an undeclared index must not fall back to the default (CUDA) torch wheels.
        raise SystemExit(f"pyproject: torch source index {name!r} has no [[tool.uv.index]] entry")
    print(url)
PY
)" || return 1
  if [ -n "$extra_index" ]; then
    # torch alone comes from the CPU index; every other package keeps the default index (no best-match across indexes).
    uv pip install -q --python .venv/bin/python --index-url "$extra_index" torch
  fi
  uv pip install -q --python .venv/bin/python -r .venv/requirements.txt
  # Browser test deps: installed only on this fresh-venv path, so an existing .venv is untouched.
  if [ -f requirements-browser.txt ]; then
    uv pip install -q --python .venv/bin/python -r requirements-browser.txt
  fi
}

setup_extension() {
  [ -d extension/node_modules ] || npm --prefix extension ci --no-audit --no-fund
}

setup_editor() {
  [ -d editor/node_modules ] || npm --prefix editor ci --no-audit --no-fund
}

# start_postgres: timed wrapper, so the step line prints for every mode that starts the server.
start_postgres() {
  timed start_postgres start_postgres_server
}

# One shared server for every worktree. The lock stops two runs from running initdb together.
start_postgres_server() {
  local state="${XDG_STATE_HOME:-$HOME/.local/state}/kata"
  mkdir -p "$state"
  (
    flock 9
    # 9>&- keeps the daemonized server from inheriting the lock, or the lock is never released.
    scripts/dev/pg.sh start >/dev/null 9>&-
  ) 9>"$state/pg.lock"
  eval "$(scripts/dev/pg.sh env)"
}

run_lint() {
  step ruff .venv/bin/ruff check .
  step mypy env MYPYPATH=worker:scripts/dev .venv/bin/mypy core worker/kata_worker scripts/smoke/local_model.py scripts/smoke/smoke_core.py
}

# pytest, one xdist worker per core (-n auto), capped at the cores minus the browser
# workers (never below 1) so the live core starts under a full run. Each test owns its TMPDIR and scratch
# database, so workers do not share state. Extra arguments select tests, for example -m 'not flaky'.
run_tests() {
  local start="$SECONDS" junit="$RUN_TMP/pytest-junit.xml" cap
  cap=$(( $(nproc) - BROWSER_MAX_WORKERS ))
  if [ "$cap" -lt 1 ]; then cap=1; fi
  if [ "${#PYTEST_TARGETS[@]}" -gt 0 ]; then
    step pytest .venv/bin/python -m pytest "${PYTEST_TARGETS[@]}" -n auto --maxprocesses "$cap" "${PY_COV_ARGS[@]}" "$@" --junitxml="$junit"
  else
    step pytest .venv/bin/python -m pytest tests -n auto --maxprocesses "$cap" "${PY_COV_ARGS[@]}" "$@" --junitxml="$junit"
  fi
  # Called directly, not through run_cmd: qrun would trim the report lines. A failing script
  # only costs the report, never the gate.
  if ! python3 -I scripts/dev/pytest_times.py "$junit" "$((SECONDS - start))" "${KATA_PYTEST_BUDGET_SECONDS:-480}"; then
    echo "check-all: pytest times unavailable: scripts/dev/pytest_times.py failed"
  fi
}

run_python() {
  run_lint
  run_tests -m 'not browser'
}

run_smoke() {
  step smoke .venv/bin/python -m pytest tests -m 'smoke and not browser'
}

# Runs once before any job that loads extension/dist (run_extension, run_browser). It also copies the
# built dist into RUN_TMP: the browser job loads that copy, so the extension job's rebuild cannot race it.
build_extension() {
  step extension-build npm --prefix extension run build
  BROWSER_EXTENSION_DIST="$RUN_TMP/extension-dist"
  cp -R extension/dist "$BROWSER_EXTENSION_DIST"
  export KATA_BROWSER_EXTENSION_DIST="$BROWSER_EXTENSION_DIST"
}

run_extension_tests() {
  step extension-test npm --prefix extension run "$JS_TEST_SCRIPT"
  run_js_audit
}

run_extension() {
  build_extension
  run_extension_tests
}

# madge (cycles) and knip (unused files) run from extension/tools-js, an isolated tree with its own
# typescript 5: madge 8 cannot load the extension's typescript 7. knip reads extension/knip.json.
# baseline-gate.mjs runs each tool and fails only on a finding missing from its tracked baseline file
# (extension/tools-js/madge-baseline.txt, knip-baseline.txt).
run_js_audit() {
  [ -d extension/tools-js/node_modules ] || npm --prefix extension/tools-js ci --no-audit --no-fund
  step madge-circular node extension/tools-js/baseline-gate.mjs madge
  step knip-files node extension/tools-js/baseline-gate.mjs knip
}

run_editor() {
  step editor-build npm --prefix editor run build
  step editor-test npm --prefix editor run "$JS_TEST_SCRIPT"
}

# Browser tests need Firefox and geckodriver from install-browsers.sh. Without them: print the skip
# line and return 0, so a job or the run goes on. The browser cases load extension/dist, which
# build_extension has built before this runs.
# Runs in the parent before the jobs start, so only one process installs into .venv: the pytest job
# and the browser job share it. Without browsers it installs nothing; run_browser prints the skip.
prepare_browser() {
  if scripts/dev/install-browsers.sh --status; then
    step browser-deps uv pip install -q --python .venv/bin/python -r requirements-browser.txt
  fi
}

# run_browser_engine <name> <-m expression>: the browser cases of one engine, as one job. Each case
# carries its engine marker (tests/browser/conftest.py), so the two engine expressions select every
# browser case in exactly one job. The firefox and smoke jobs need install-browsers.sh (Firefox and
# geckodriver); the chrome job runs without that gate.
run_browser_engine() {
  local name="$1" expr="$2" dir
  if [ "$name" != chrome ] && ! scripts/dev/install-browsers.sh --status; then
    dir="$(scripts/dev/install-browsers.sh --print-dir)"
    echo "check-all: browser tests skipped: firefox or geckodriver missing from $dir; run scripts/dev/install-browsers.sh"
    return 0
  fi
  # With KATA_BROWSER_TIMING_DIR set, this job's timing files, junit.xml and durations go to
  # <KATA_BROWSER_TIMING_DIR>/browser_<name>, outside RUN_TMP, so they survive the run. Unset: no extra args.
  local -a timing_env=() timing_args=()
  if [ -n "${KATA_BROWSER_TIMING_DIR:-}" ]; then
    dir="$KATA_BROWSER_TIMING_DIR/browser_$name"
    mkdir -p "$dir"
    timing_env=(env "KATA_BROWSER_TIMING_DIR=$dir")
    timing_args=(--junitxml="$dir/junit.xml" --durations=0)
  fi
  # One xdist worker per core, at most BROWSER_MAX_WORKERS. Each driver fixture owns its profile dir,
  # driver port and temp dir (tests/browser/conftest.py), so workers do not share browser state.
  step "browser_$name" "${timing_env[@]}" .venv/bin/python -m pytest tests/browser -m "$expr" -n auto --maxprocesses "$BROWSER_MAX_WORKERS" "${timing_args[@]}"
}

# SHOTS_RUN: 1 when the screenshot tests run in this run, 0 when select_shots skips them.
SHOTS_RUN=1

# select_shots: decide once, before the jobs start, whether the screenshot tests (marker shots) run and
# where their pictures go. The rule is in the header comment. Sets SHOTS_RUN and exports
# KATA_BROWSER_SHOTS_DIR when the pictures get a folder.
select_shots() {
  local selector="scripts/dev/ui_changed.py" base sha dir code scope
  SHOTS_RUN=1
  if [ -n "${KATA_BROWSER_SHOTS_DIR:-}" ]; then
    echo "check-all: screenshot tests run: pictures to $KATA_BROWSER_SHOTS_DIR (set by the caller)"
    return 0
  fi
  if [ ! -f "$selector" ]; then
    echo "check-all: screenshot tests run: $selector missing, no picture folder"
    return 0
  fi
  base="$(python3 -I "$selector" --shots-dir 2>/dev/null)" || base=""
  sha="$(git rev-parse --short HEAD 2>/dev/null)" || sha=""
  if [ -z "$base" ] || [ -z "$sha" ]; then
    echo "check-all: screenshot tests run: no picture folder (shots dir or git sha unavailable)"
    return 0
  fi
  dir="$base/$sha"
  code=0
  python3 -I "$selector" --review-dir "$dir" || code=$?
  if [ "$code" -eq 10 ]; then
    SHOTS_RUN=0
    echo "check-all: screenshot tests not selected: no UI change"
    return 0
  fi
  if [ "$code" -ne 0 ]; then
    echo "check-all: screenshot tests run: selector exit $code, no picture folder"
    return 0
  fi
  export KATA_BROWSER_SHOTS_DIR="$dir"
  IFS= read -r scope < "$dir/REVIEW.txt" || scope="scope unknown"
  echo "check-all: screenshot tests run: pictures to $dir ($scope)"
}

# full and --browser: the engine jobs take the shots cases only when select_shots runs them.
run_browser_firefox() {
  if [ "$SHOTS_RUN" = 1 ]; then run_browser_engine firefox 'browser and firefox'; else run_browser_engine firefox 'browser and firefox and not shots'; fi
}
run_browser_chrome() {
  if [ "$SHOTS_RUN" = 1 ]; then run_browser_engine chrome 'browser and chrome'; else run_browser_engine chrome 'browser and chrome and not shots'; fi
}
# The merge job: only the browser smoke (tests/browser/test_panel_flow.py, marked smoke), in both
# engines. The other browser files run in the full gate (docs/test-speed-2-gate-fit.md).
run_browser_smoke() { run_browser_engine smoke 'browser and smoke'; }

# The final-gate browser jobs: the core-marked cases of one engine (tests/browser/conftest.py adds
# the engine marker and the core marker is set by hand on a case), and the shots cases when they run.
run_final_browser_firefox() {
  if [ "$SHOTS_RUN" = 1 ]; then run_browser_engine firefox 'browser and firefox and (core or shots)'; else run_browser_engine firefox 'browser and firefox and core'; fi
}
run_final_browser_chrome() {
  if [ "$SHOTS_RUN" = 1 ]; then run_browser_engine chrome 'browser and chrome and (core or shots)'; else run_browser_engine chrome 'browser and chrome and core'; fi
}

# The merge jobs after the shared build. The browser tier of merge is the smoke alone, whatever the
# diff touches.
run_merge_jobs() {
  run_parallel pytest=run_merge_tests extension=run_extension_tests browser_smoke=run_browser_smoke editor=run_editor
}

# --browser mode: the firefox job prints its skip line when browsers are missing. Chrome runs
# only with the browser build and deps prepared (the browser arm of the mode case gates it).
run_browser() {
  run_browser_firefox
  run_browser_chrome
}

# The relay stub e2e files: they need the browser opt-in (-m browser) and the built extension. Unlike
# run_browser_engine, without firefox or geckodriver it fails (exit 1): the relay gate must never pass
# with zero relay e2e run, so a missing browser is red here.
run_relay() {
  if ! scripts/dev/install-browsers.sh --status; then
    echo "check-all: relay e2e cannot run: firefox or geckodriver missing; run scripts/dev/install-browsers.sh" >&2
    echo "CHECK-ALL FAILED at relay_e2e"
    exit 1
  fi
  step relay_e2e .venv/bin/python -m pytest tests/e2e/test_relay_stub_ok.py tests/e2e/test_relay_stub_cases.py -m browser
}

# run_parallel <label=function>...: run each function as a background job, wait for every job, then
# exit 1 with CHECK-ALL FAILED at <label> for the first red job in argument order. Each job logs to
# RUN_TMP/<label>.log: a red job's log is printed in full, a green job's only its "check-all:" lines.
run_parallel() {
  local spec label fn failed="" i
  local -a labels=() pids=()
  for spec in "$@"; do
    label="${spec%%=*}"
    fn="${spec#*=}"
    ( CHECK_ALL_JOB="$label"; "$fn" ) >"$RUN_TMP/$label.log" 2>&1 &
    labels+=("$label")
    pids+=("$!")
  done
  # Ctrl-C or a kill: stop the jobs before the EXIT trap removes RUN_TMP under their logs.
  trap 'kill "${pids[@]}" 2>/dev/null || true; exit 130' INT TERM
  for i in "${!labels[@]}"; do
    if wait "${pids[$i]}"; then
      grep -h '^check-all: ' "$RUN_TMP/${labels[$i]}.log" || true
    else
      cat "$RUN_TMP/${labels[$i]}.log"
      failed="${failed:-${labels[$i]}}"
    fi
  done
  trap - INT TERM
  if [ -n "$failed" ]; then
    echo "CHECK-ALL FAILED at $failed"
    exit 1
  fi
}

# The final-gate engine jobs: parallel with each other, and started only after the merge jobs pass.
# Beside the merge jobs they took the run over its memory limit.
run_final_engine_jobs() {
  run_parallel browser_firefox=run_final_browser_firefox browser_chrome=run_final_browser_chrome
}

# The CI python e2e job: no coverage. run_tests appends PY_COV_ARGS, so the local empty array drops it.
run_e2e_tests() {
  local -a PY_COV_ARGS=()
  run_tests -m 'e2e and not browser'
}

# The CI firefox job fails (never skips) without Firefox and geckodriver.
ci_require_firefox() {
  if ! scripts/dev/install-browsers.sh --status; then
    echo "check-all: firefox or geckodriver missing; run scripts/dev/install-browsers.sh" >&2
    echo "CHECK-ALL FAILED at browser_firefox"
    exit 1
  fi
}

# The CI chrome job fails (never skips) without a Chrome-family browser and chromedriver on PATH.
ci_require_chrome() {
  local name found=""
  for name in google-chrome chromium chromium-browser; do
    if command -v "$name" >/dev/null 2>&1; then found="$name"; break; fi
  done
  if [ -z "$found" ] || ! command -v chromedriver >/dev/null 2>&1; then
    echo "check-all: chrome or chromedriver missing from PATH" >&2
    echo "CHECK-ALL FAILED at browser_chrome"
    exit 1
  fi
}

# select_ci_shots: the CI browser modes choose the screenshot tests with ui_changed.py --ci. Exit 10
# drops them; any other exit runs them, into tests/browser-shots.
select_ci_shots() {
  local code=0
  .venv/bin/python -I scripts/dev/ui_changed.py --ci --review-dir tests/browser-shots || code=$?
  if [ "$code" -eq 10 ]; then
    SHOTS_RUN=0
    echo "check-all: screenshot tests not selected: no UI change"
    return 0
  fi
  SHOTS_RUN=1
  export KATA_BROWSER_SHOTS_DIR=tests/browser-shots
  echo "check-all: screenshot tests run: pictures to tests/browser-shots (CI, selector exit $code)"
}

run_merge_tests() { run_tests -m 'not e2e and not browser'; }
run_full_tests() { run_tests -m 'not flaky and not browser'; }

# Report only: jscpd has no threshold here, and a finding must not turn the gate red.
run_reports() {
  extension/node_modules/.bin/jscpd --reporters console core worker extension/src \
    || echo "jscpd: report step could not run (non-blocking)"
}

case "$MODE" in
  ci-js) SETUP_FNS=(setup_extension setup_editor) ;;
  ci-python|ci-chrome|ci-firefox) SETUP_FNS=(setup_python setup_extension) ;;
  *) SETUP_FNS=(setup_python setup_extension setup_editor) ;;
esac
for setup_fn in "${SETUP_FNS[@]}"; do timed "$setup_fn" "$setup_fn"; done
case "$MODE" in
  setup) ;;
  ci-python) run_lint; run_merge_tests; run_e2e_tests ;;
  ci-js) build_extension; run_extension_tests; run_editor ;;
  ci-chrome) ci_require_chrome; select_ci_shots; build_extension; prepare_browser; run_browser_chrome ;;
  ci-firefox) ci_require_firefox; select_ci_shots; build_extension; prepare_browser; run_browser_firefox ;;
  unit)  run_lint; run_tests -m 'not integration and not e2e and not smoke and not browser' ;;
  py)    start_postgres; run_python ;;
  merge) start_postgres; run_lint; build_extension; prepare_browser; run_merge_jobs ;;
  final) select_shots; start_postgres; run_lint; build_extension; prepare_browser; run_merge_jobs; run_final_engine_jobs ;;
  ext)   run_extension; run_editor ;;
  editor) run_editor ;;
  browser) select_shots; if scripts/dev/install-browsers.sh --status; then start_postgres; build_extension; prepare_browser; run_browser; else run_browser_firefox; fi ;;
  relay) start_postgres; build_extension; prepare_browser; run_relay ;;
  full)  select_shots; start_postgres; run_lint; run_smoke; build_extension; prepare_browser; run_parallel pytest=run_full_tests extension=run_extension_tests browser_firefox=run_browser_firefox browser_chrome=run_browser_chrome editor=run_editor; run_reports ;;
esac
echo "CHECK-ALL OK ($MODE)"
