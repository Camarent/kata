# Test speed report

## Baseline

One `check-all.sh --merge` run in this worktree (log not kept: no `merge.log` exists in `.work/test-speed-build/tmp/`, so its job seconds are from that run's output only). The step helper prints
`check-all: step <name> took <N>s` on each green step. The run ended red at pytest (1 failed, 3300 passed in 320.64 s,
`tests/scripts/test_ship.py::test_rollback_ships_the_given_tag_without_building`), so the merge wall below is partial:
the extension job and the editor job ran, but the gate did not finish green.

A second `--merge` run (qrun log: `.work/test-speed-build/tmp/qrun-3572958-1796691050155261347.log`) gave the setup seconds.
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

The setup rows are warm-start values. A cold setup (no `.venv`, no `node_modules`) is not measured here.
Source for the setup and lint rows: qrun log `.work/test-speed-build/tmp/qrun-3572958-1796691050155261347.log`.

### Concurrent jobs of `check-all.sh --merge`

| Job | Seconds |
|---|---|
| pytest | 320.64 (wall of the failed run, with coverage) |
| vitest (`extension-test` step) | 143 |
| browser (`browser` step) | 553 |
| editor (`editor-build` 1 + `editor-test` 3) | 4 |

The extension job is `extension-test` (143 s) followed by `browser` (553 s). Its wall is about 696 s here, so this run
is slower than the audit estimate (402 s): the vitest step alone is 143 s, not 47 s.

### Coverage

| Measure | Value |
|---|---|
| Python (`core` and `worker`) | 97% (10177 statements, 355 missed; TOTAL line of the pytest coverage table) |
| Extension (lines) | 93.87% (baseline value from `docs/development.md`, Coverage baseline; not measured in this run) |
| Gate floor | none enforced (see `docs/development.md`, Coverage baseline) |

### Tests the stage touches

Per-test before-times are the audit sums from `.work/test-speed/audits/test-speed-findings.md`, table C5 (not re-timed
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
| flaky | float test | no value: the test is skipped on master by the owner; the lead accepts this, so no before-time is recorded |

## Skipped/unchecked

- Cold setup seconds (fresh `.venv` and `node_modules`): not measured.
- Full `--merge` wall with the current change: not measured; the second run stopped at pytest.
- Per-test times for rows 11 and the flaky float test: no re-timing.
