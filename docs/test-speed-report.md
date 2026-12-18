# Test speed report

## Baseline

One `check-all.sh --merge` run in this worktree (log not kept: no `merge.log` exists in `<stage-work>/test-speed-build/tmp/`, so its job seconds are from that run's output only). The step helper prints
`check-all: step <name> took <N>s` on each green step. The run ended red at pytest (1 failed, 3300 passed in 320.64 s,
`tests/scripts/test_ship.py::test_rollback_ships_the_given_tag_without_building`), so the merge wall below is partial:
the extension job and the editor job ran, but the gate did not finish green.

A second `--merge` run (qrun log: `<stage-work>/test-speed-build/tmp/qrun-3572958-1796691050155261347.log`) gave the setup seconds.
It stopped after the pytest job (1 failed in 184.61 s, `test_editor_mode_is_a_flag_and_runs_in_full_merge_and_ext`, caused by
a wording pin on the `merge)` arm of `check-all.sh`; the arm was restored). Its extension and browser jobs did not run,
so the job seconds above come from the first run only.

### Serial steps of `check-all.sh --merge`

First column: function name. Parenthesis: step name printed by check-all.sh. The setup steps and `start_postgres` are timed by the `timed` helper.

| Step | Seconds |
|---|---|
| setup_python | 0 (`.venv` on the 3.14 pin already; no install ran) |
| setup_extension | 0 (`extension/node_modules` present) |
| setup_editor | 0 (`editor/node_modules` present) |
| start_postgres | 0 (shared server already running) |
| run_lint (ruff + mypy) | 5 (ruff 0, mypy 5; first-run values, the qrun-3572958 log is a later warm run: mypy 2) |
| build_extension (`extension-build`) | 2 (first run; the qrun-3572958 warm run: 1) |
| prepare_browser (`browser-deps`) | 0 |

The setup rows are warm-start values. A cold setup (no `.venv`, no `node_modules`) is timed in `### Skipped/unchecked` below (cold setup seconds, warm caches).
Source for the setup and lint rows: qrun log `<stage-work>/test-speed-build/tmp/qrun-3572958-1796691050155261347.log`.

### Concurrent jobs of `check-all.sh --merge`

| Job | Seconds |
|---|---|
| pytest | 320.64 (wall of the failed run, with coverage) |
| vitest (`extension-test` step) | 143 |
| browser (single `browser` step, before the split into `browser_firefox` and `browser_chrome`) | 553 |
| editor (`editor-build` 1 + `editor-test` 3) | 4 |

The extension job is `extension-test` (143 s) followed by `browser` (553 s, the single step measured before the split). Its wall is about 696 s here, so this run
is slower than the audit estimate (402 s): the vitest step alone is 143 s, not 47 s.

### Measured `check-all.sh --merge` runs after the split (task-21)

Three sequential runs, after the `browser_firefox` and `browser_chrome` split. Seconds are the `check-all: step <name> took <N>s` lines of each qrun log. A failed step prints no time.

| Item | Run 1 | Run 2 | Run 3 |
|---|---|---|---|
| qrun log | `qrun-3885999-1796705834520152994.log` | `qrun-3975300-1796706137122344785.log` | `qrun-4065038-1796706551833499742.log` |
| Result | OK | FAILED at `browser_firefox` | FAILED at `browser_firefox` |
| setup_python / setup_extension / setup_editor | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 |
| start_postgres | 0 | 0 | 0 |
| ruff / mypy | 0 / 2 | 0 / 2 | 0 / 3 |
| extension-build / browser-deps | 1 / 0 | 1 / 0 | 0 / 0 |
| pytest | 182 | 177 | 163 |
| extension (`extension-test` + `madge-circular` + `knip-files`) | 84 + 2 + 0 | 82 + 1 + 1 | 76 + 1 + 0 |
| browser_firefox | 293 | failed (no time) | failed (no time) |
| browser_chrome | 139 | 138 | 133 |
| editor (`editor-build` + `editor-test`) | 1 + 1 | 0 + 2 | 1 + 1 |

The red runs both fail the same test: `tests/browser/test_scan_quality_flow.py::test_failed_chunk_shows_one_row_then_retry_clears_it[firefox]`
(browser pytest run: 1 failed, 154 passed, 1 skipped). Run 1 passed it. The failure is recorded here, not fixed by this stage.

Wall per run is taken from each qrun log: start is the epoch in the log file name (ns), end is the log's last-write time (UTC).
Run 1: 296 s (04:57:14.5 to 05:02:10.8). Run 2: 410 s (05:02:17.1 to 05:09:06.7). Run 3: 338 s (05:09:11.8 to 05:14:49.6).
The end time is the last write to the log, so it is accurate to about 1 s.
Median wall over the three runs is 338 s (run 3). It is not under 300 s. Runs 2 and 3 are red, but their merge jobs still run to the end, so their walls are full runs.
The slowest job is `browser_firefox`: 293 s on run 1. On runs 2 and 3 it failed and printed no time, so its duration there is unknown.

### Coverage

| Measure | Value |
|---|---|
| Python (`core` and `worker`) | 97% (10177 statements, 355 missed; TOTAL line of the pytest coverage table) |
| Extension (lines) | 93.87% before (baseline value from `docs/development.md`, Coverage baseline; different denominator, see Coverage); 93.02% after (Coverage section) |
| Gate floor | none enforced (see `docs/development.md`, Coverage baseline) |

### Tests the stage touches

Per-test before-times are the audit sums from `<stage-work>/test-speed/audits/test-speed-findings.md`, table C5 (not re-timed
here; the merge run does not print per-test times). Source for every row: that table, column "sum s".

| C5 row | Test or group | Before (s) |
|---|---|---|
| 3 | UI test_ui_impl_account offline probe | 31.9 (audit value; its parts 15.40 + 15.47 do not sum to it) |
| 4 | tests/foundation/test_conftest_tiers.py three tests | 17.2 (11.09, 3.63, 2.46) |
| 5 | vitest oidcSettings REQUEST_TIMEOUT_MS abort | 5.01 |
| 8 | vitest sidepanelBoot (103 tests) | 3.55 |
| 10 | vitest sidepanel + wiring (186 tests) | 2.19 |
| 11 | test_shots_helper two tests | 3-5 per browser run |
| 12 | tests/e2e lesson_round_trip + fixtures | 4.3 (2.18, 2.14) |
| 13 | tests/scripts/test_check_all_browser.py merge tests | 4.1 (2.06 x2) |
| 14 | tests/worker/test_loop.py (run_forever, run_once) | about 2.0 each + 1.0 teardown |
| 16 | tests/core/test_api_progress_wire + course_progress | 1.42, 1.01 |
| 17 | tests/worker/test_providers.py::test_local_timeout_raises_provider_error | 1.01 |
| 18 | relaxed `match=` pins (test_providers, test_core_client, test_quiz_fetch) | audit sum <0.1 each (audit C5 row 18, est wall ~0) |
| 19 | per-file `importorskip("selenium")` removal (browser tests) | audit sum 0 in gate (audit C5 row 19, est wall 0) |
| flaky | float test | no value: the test is skipped on master by the owner; the lead accepts this, so no before-time is recorded |

## After

Three consecutive `scripts/dev/check-all.sh --merge` runs on this worktree, each green (`CHECK-ALL OK (merge)`, exit 0).
Wall is measured from the start to the end of each test-wrapper call.

| Run | Wall (s) | pytest (s) | extension-test (s) | browser (s) |
|---|---|---|---|---|
| 1 | 377 | 152 | 66 | 372 |
| 2 | 376 | 152 | 66 | 373 |
| 3 | 376 | 147 | 67 | 373 |

Median wall: 376 s. Max wall: 377 s. The target median under 300 s is not met. The browser job (about 373 s) is the
longest concurrent job, so the wall stays above 370 s with the current setup.

### Before-after per touched test and mode

Per-test after times come from one timing run of the touched files (`pytest --durations=0`, qrun log
`<stage-work>/test-speed-build/tmp/qrun-3104669-1796701175421310089.log`, 216 passed in the default-marker files and 17 passed, 2 skipped in the browser files).
Browser tests run only with exactly `-m browser` (`tests/conftest.py`), so the browser files ran in a second pytest call of the same
run, with `-m ""` for the other files. The 2 skipped cases are the float test that the owner disabled (reason in the log).
Pytest hides durations under 0.005 s; a cell "under 0.005" means that case. The before values are the Baseline values above.
Row 4 before is three tests (11.09, 3.63, 2.46); after is one test: the rows compare unlike sets.

| Test or group | Mode | Before (s, unit per row in the cell) | After (s) |
|---|---|---|---|
| C5 row 3 UI test_ui_impl_account offline probe | browser | 31.9 | 5.77 (firefox setup 0.81, call 2.70, teardown 0.36; chrome setup 0.16, call 1.71, teardown 0.03) |
| C5 row 4 test_conftest_tiers | default | 17.2 (11.09, 3.63, 2.46: three tests) | 4.67 (setup 4.66, call 0.01; one test) |
| C5 row 5 vitest oidcSettings abort | extension-test | 5.01 (audit sum, one named test) | 0.002 (named test `maps the REQUEST_TIMEOUT_MS abort`, verbose run, qrun-3263091; file total 0.301 s) |
| C5 row 8 vitest sidepanelBoot | extension-test | 3.55 (audit sum, file of 103 tests) | 4.52 (file `tests/sidepanelBoot.test.ts` alone, 103 tests, run total, qrun-3263182; audit sum vs run total: not the same measure) |
| C5 row 10 vitest sidepanel + wiring | extension-test | 2.19 (audit sum, two files) | 2.87 (`tests/sidepanel.test.ts` and `tests/wiring.test.ts` together, 186 tests, run total, qrun-3263351) |
| C5 row 11 test_shots_helper (four cases) | browser | 3-5 | 4.17 (setup 1.96, call 1.44, teardown 0.77) |
| C5 row 12 tests/e2e lesson round trip | e2e | 4.3 | 3.10 (setup 0.22, call 2.18, teardown 0.70) |
| C5 row 13 test_check_all_browser merge tests | default | 4.1 | 0.13 (two calls, 0.07 and 0.06) |
| C5 row 14 tests/worker/test_loop.py run_forever and run_once | default | about 2.0 each + 1.0 teardown | run_forever polls lane 2.50 (call 2.00, teardown 0.50); run_forever retries 2.00 (call 1.00, teardown 1.00); run_once tags job 0.55 (call 0.05, teardown 0.50) |
| C5 row 16 test_api_progress_wire + course_progress | default | 2.43 (1.42, 1.01) | 2.43 (wire call 1.42, course progress call 1.01) |
| C5 row 17 test_local_timeout_raises_provider_error | default | 1.01 | under 0.005 (hidden by pytest) |
| C5 row 18 relaxed `match=` pins (test_providers, test_core_client, test_quiz_fetch) | default | audit sum <0.1 each | not timed separately: the pin edits change wording only; the per-file lines for test_providers and test_core_client are 0.50 s fixture teardowns, not isolated to the pins |
| C5 row 19 per-file `importorskip("selenium")` removal | browser | audit sum 0 in gate | not timed separately: removing the guard lines changes no test body; the browser files are timed in rows 3 and 11 |
| flaky float test (`test_pin_keeps_spot_and_card_opens[firefox]`) | browser | no value (skipped on master by the owner) | 2 cases skipped by the owner, no timing in the run |

Vitest rows are timed with `npx vitest run` in `extension/` (npm, the `extension-test` job), not the pytest run.

### Coverage

Coverage before: 97% Python, 10177 statements, 355 missed (TOTAL line, pytest coverage table of the second `--merge`
run, qrun log `<stage-work>/test-speed-build/tmp/qrun-3572958-1796691050155261347.log`, line 329). That run was red: 1 failed
(`test_editor_mode_is_a_flag_and_runs_in_full_merge_and_ext`), 3300 passed of 3301 tests. The after run passed all tests,
so the test sets differ; the TOTAL values are identical. Extension before: 93.87% (cited from `docs/development.md`; this stage did not re-run the before state).
Extension after: 89.92% statements (4998 of 5558), 93.02% lines (4462 of 4797). Measured with `npx vitest run --coverage` in `extension/`:
82 files, 1633 tests, all passed (qrun log `<stage-work>/test-speed-build/tmp/qrun-3261361-1796702713501322745.log`).
`docs/development.md` records the baseline on a different denominator (statements 351 of 390, lines 322 of 343). The denominators
differ, so the gap to that record (about 0.08 points on statements) is not a like-for-like comparison. `docs/development.md` says no coverage floor is enforced, so the value is not blocked by a gate.

Coverage after: 97% Python, 10177 statements, 355 missed. TOTAL line of the merge pytest step with coverage
(`-m "not e2e and not browser"`, 3304 passed, no failures; qrun log `<stage-work>/test-speed-build/tmp/qrun-3109172-1796701265222786202.log`,
line 300). The value equals the before value. The gate floor is not enforced (see the Coverage table above).

### Dropped items

Dropped by the lead, with reasons (from the stage prompt, Dropped by the lead section):

- C5 row 1 (one browser engine per task gate): medium risk of missing an engine-specific bug; the owner wants coverage.
- C5 row 2 (dedupe screenshot matrix): dropping it drops visual combinations.
- C5 rows 6, 7, 9, 15, 20: overlap with row 1, or medium risk for 1 to 4 s saved.
- C4 items 1 to 10 (pipeline tools outside this repo: gate-runs duration field, driver duplicate gates, caps): the lead
  sends them to the owner as a proposal list; not built here.

Removed and relaxed tests are logged in `docs/test-removal-log.md`.

### End-to-end flows

Before the split, the single `browser` step ran `pytest tests/browser -m browser` in Firefox and Chrome. Since the split, the browser tests run as `browser_firefox` (`-m 'browser and firefox'`) and `browser_chrome` (`-m 'browser and chrome'`). The other tests/e2e files run in the merge pytest step, except tests/e2e/test_relay_point_to_point.py, which is browser-marked and not part of these jobs. The three merge runs below were measured before the split and passed. Step result lines
(`CHECK-ALL OK (merge)` and `check-all: step browser took <N>s`) per run:

- Run 1, `qrun-2814178-1796699348010353097.log`: `check-all: step browser took 372s`, then `CHECK-ALL OK (merge)`.
- Run 2, `qrun-2902993-1796699731826382414.log`: `check-all: step browser took 373s`, then `CHECK-ALL OK (merge)`.
- Run 3, `qrun-2991930-1796700110491336320.log`: `check-all: step browser took 373s`, then `CHECK-ALL OK (merge)`.

## Skipped/unchecked

- Cold setup seconds (no caches, fresh dirs): `npm ci --ignore-scripts` of the lock file into an empty scratch dir (`<stage-work>/test-speed-build/tmp/cold/ext`) with an empty npm cache (`<stage-work>/test-speed-build/tmp/cold/npm-cache`) took 1.7 s. The run used `--ignore-scripts`, so postinstall scripts are not in that time: it is a lower bound on a real cold install (qrun-3261051; the run filled that cache with 53 MB). `python3 -m venv` creation of `<stage-work>/test-speed-build/tmp/cold/venv` took 1.2 s, then `pip install --no-cache-dir` of the pinned runtime and dev dependencies took 5.9 s (qrun-3261215). Both runs used copies of the manifests in tmp, not a git worktree (a worktree add is not a stage action), and the pip list is the pyproject pins, not the `uv.lock` set. The repo `.venv` and `node_modules` were not built here. Network speed decides the real cold time.
- Per-test after time for row 18: not isolated (see the before-after table).
- Vitest after times for rows 5, 8, 10 are file or test totals from the verbose and plain runs qrun-3263091, qrun-3263182 and qrun-3263351 (see the before-after table).
- Coverage after: measured, see `### Coverage`.
- Baseline coverage 97% is cited from qrun-3572958 line 329; the Baseline section's first run has no kept log.
