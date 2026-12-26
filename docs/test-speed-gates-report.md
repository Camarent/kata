# Test speed gates: before and after

This report compares the full gate run before the test-speed changes with the full runs made after them. The BEFORE numbers come from `docs/test-speed-gates-measure.md` (base commit `0dfefadf`). The AFTER numbers come from four full runs (runs 3 to 6) on this change's branch.

Result: this change does not meet its goal of two green full runs in a row. Only run 4 was green. The full-run wall time of runs 3 to 6 is longer than BEFORE. In those runs the Firefox job was not faster; after the reset fix it is (see "Firefox extra time: cause"). The causes and the open items are below.

## Conditions

- No artificial load was added. Load and MemAvailable were sampled at the start and end of each full run. The 1-minute load average is given.
- Run 3 started at load 0.44; run 4 at 1.45; run 5 at 0.90. Run 6 started at 9.73, the tail of run 5, so it did not start on an idle machine.
- MemAvailable stayed between about 12.5 GB and 14.2 GB in all four runs. The lowest value sampled at a run boundary was 12535600 kB (run 5 start). The floor for the gate is 4 GiB.
- BEFORE: the full run has one load reading taken before it (see `docs/test-speed-gates-measure.md`). The extension suite ran at load 11.81.
- Runs 3 to 6 ran before the last commits on the branch (the teardown fix and its test, and the sweep fix). The browser runs 3 and 4 also ran before the viewport fix (commit "end the viewport wait once a resize has taken effect"). Run 5 and run 6 include that fix.

## Full run: wall time and each step

Times in seconds. BEFORE values are from the BEFORE record. "Full run wall time" is the time between the start and end samples of each run.

| Step | BEFORE | Run 3 | Run 4 | Run 5 | Run 6 |
|---|---|---|---|---|---|
| setup_python, setup_extension, setup_editor, start_postgres | 0 | 0 | 0 | 0 | 0 |
| ruff | 0 | 0 | 0 | 0 | 0 |
| mypy | 3 | 3 | 3 | 3 | 3 |
| smoke | 9 | 8 | 9 | 8 | 8 |
| extension-build | 1 | 1 | 1 | 1 | 1 |
| browser-deps | 0 | 0 | 0 | 0 | 0 |
| pytest (non-browser job) | 364 | 241 | 255 | 323 | 346 (red) |
| extension-test | 276 | 70 | 76 | 103 | 95 |
| madge-circular | 3 | 3 | 3 | 3 | 3 |
| knip-files | 2 | 2 | 2 | 2 | 2 |
| browser_firefox (job) | 667.80 | 2239 (green) | 2458 (green) | 1155.22 (red) | 1237.81 (red) |
| browser_chrome (job) | 387.39 | 1257.66 (red) | 1295 | 409 | 468 |
| editor-build | 1 | 1 | 0 | 2 | 2 |
| editor-test | 1 | 3 | 3 | 4 | 4 |
| Full run wall time | about 680 | 2251 | 2472 | 1168 | 1252 |
| Result | red (firefox 5 failed, chrome 1 failed) | red (chrome 1 failed) | green | red (firefox 1 failed) | red (pytest 1 error, firefox 1 failed) |

Notes on the table:

- For runs 3, 5 and 6 the failed step line prints no time. The job times for those runs come from the pytest summary line of each job.
- Run 3 and run 4 browser times may be slow because `set_viewport` sat out its 5 s wait. This is a suspected cause: no expired-wait count was taken for those runs. The viewport fix ends the wait once a resize has taken effect. After the fix, Chrome took 409 s (run 5) and 468 s (run 6), against 1295 s in run 4.
- In runs 5 and 6 Firefox was slower than BEFORE (before the reset fix): about 1155 s and 1238 s in the full runs, and 859 s when run alone (376 passed). The cause of the extra time is named in the section "Firefox extra time: cause" above, and the reset fix is measured there.
- One Firefox run of one browser file after the viewport fix (`tests/browser/test_panel_header.py`, 3 tests, `-m "browser and firefox"`): 11 waits, 0 expired, 3.15 s in waits. This is one file and one run.
- A later count covers every Firefox browser case after the viewport fix (376 passed, `-m "browser and firefox"`, 2 workers): 889 viewport waits, 0 expired, 6.4 s in waits, longest wait 0.087 s. The cases ran alone, in four pytest calls (826 s of pytest time in total), not inside the full check. So expired viewport waits did not add time when the cases ran alone. No count was taken in the full run, so they are not ruled out as a cause of the extra full-run time. `tests/browser/shots.py` is unchanged. The per-process wait logs are local, not tracked: `.work/test-speed-gates/tmp/waitcount/full/`.

## Vitest (extension suite)

| Measure | BEFORE | Run 3 | Run 4 | Run 5 | Run 6 |
|---|---|---|---|---|---|
| Test files passed | 215 | not captured | 216 | not captured | 216 |
| Tests passed | 3280 | 3287 | 3287 | 3287 | 3287 |
| Vitest duration (s) | 122.01 | 69.27 | 75.09 | 101.36 | 93.30 |
| Failed | 0 | 0 | 0 | 0 | 0 |

Coverage totals are the same in every run after the change and equal the BEFORE totals:

- Statements: 90.8% (8876/9775)
- Branches: 86.71% (4790/5524)
- Functions: 87.36% (2565/2936)
- Lines: 93.65% (7881/8415)

## Pytest counts per job

| Job | BEFORE | Run 3 | Run 4 | Run 5 | Run 6 |
|---|---|---|---|---|---|
| Non-browser pytest | 4784 passed, 0 failed, 0 skipped | 4784 passed, 0 skipped | 4784 passed, 0 skipped | 4784 passed, 0 skipped | 4783 passed, 1 error, 0 skipped |
| browser_chrome | 378 passed, 1 failed, 0 skipped (379 cases) | 381 passed, 1 failed, 0 skipped (382 cases) | 382 passed, 0 skipped | 382 passed, 0 skipped | 382 passed, 0 skipped |
| browser_firefox | 368 passed, 5 failed, 0 skipped (373 cases) | not captured (step green) | not captured (step green) | 375 passed, 1 failed, 0 skipped (376 cases) | 375 passed, 1 failed, 0 skipped (376 cases) |

The junit files of runs 3 to 6 report `skipped="0"` for the non-browser job. No browser summary line shows a skipped count. Firefox run alone: 376 passed, 0 failed, 0 skipped, 859.31 s.

## Red runs: failing tests

- Run 3, browser_chrome: `tests/browser/test_panel_settings_390_buttons.py::test_local_model_buttons_inside_viewport_at_390[chrome]`. Cause: `StaleElementReferenceException`.
- Run 5, browser_firefox: `tests/browser/test_track_tree_e2e.py::test_pasted_source_failed_read_shows_reason_and_blocks_add[firefox-dark]`. Cause: selenium `TimeoutException` with an empty message.
- Run 6, non-browser pytest: `tests/e2e/test_fixtures.py::test_enrolled_users_bearer_reaches_auth_me`, one error at setup. Cause: `Failed: live core did not start`. The machine was under load at the start of this run.
- Run 6, browser_firefox: `tests/browser/test_panel_screens_layout.py::test_sign_out_confirm_danger_button_has_contrast_at_390[firefox-dark]`. Cause: `StaleElementReferenceException`.

## Count differences, test by test

No test was lost, and no test is newly skipped. The diff of tests since the base shows no removed test. Each count difference is named below.

- Vitest: +1 file and +7 tests.
  - New file `extension/tests/testEnv.test.ts`, with 3 tests: "lists each file once", "lists only files that exist", "lists only files the jsdom and node projects include".
  - `extension/tests/build.test.ts`, 4 tests: "resolveDistDir returns the default when the env var is unset", "resolveDistDir returns the env value when it is an absolute path", and "resolveDistDir throws when the env var is %j", which has 2 cases ("relative/out" and "").
- browser_chrome: +3 cases, 379 to 382.
  - `test_reset_walks_past_history_of_a_stopped_server[chrome]`.
  - `test_proto_exam_mode_shot[chrome-em-import-light]` and `test_proto_exam_mode_shot[chrome-em-import-dark]`. These come from the new `em-import` screen.
- browser_firefox: +3 cases, 373 to 376.
  - `test_reset_walks_past_history_of_a_stopped_server[firefox]`.
  - `test_proto_exam_mode_shot[firefox-em-import-light]` and `test_proto_exam_mode_shot[firefox-em-import-dark]`.
- Non-browser pytest: 4784 in runs 3 to 6, so no net change in the measured runs. One test was added after those runs: `test_run_root_teardown_quits_the_shared_browsers_before_removing_the_root` in `tests/scripts/test_shared_browser_kill.py`. It is not in any measured run. On the final code the count should be 4785. This is not measured.
- Browser tests in no gate job: 1 new test function, 1 case, run only with `-m browser`. No full-mode job selects them (browser_chrome and browser_firefox select by engine, and the non-browser job excludes the browser tier).
  - `test_sweep_keeps_dir_that_names_no_owner` in `tests/browser/test_profile_root.py`.
- Moved to the non-browser pytest job, which runs them: the 3 `set_viewport` tests moved to `tests/scripts/test_shots_helper.py`, where the 4th was already there, and `test_sweep_without_readable_pid_file_takes_owner_from_name` (3 cases: no-file, empty, garbage) in `tests/scripts/test_profile_root.py`.

## Cleanup check

- Runs 3 to 6 left empty kata-browser folders in `/tmp`. The session fixture removed the run root before the shared browsers quit. The fix is the commit "quit shared browsers before removing the run root". A later commit, "sweep dead browser roots that have no owner pid file", fixed the sweep.
- A test proves the teardown order: `test_run_root_teardown_quits_the_shared_browsers_before_removing_the_root` in `tests/scripts/test_shared_browser_kill.py`.
- The leftover reports of runs 3 to 6 list no TMPDIR entries and no process naming the worktree. Check at the time of writing: no `kata-browser` folders in `/tmp`, and no Firefox, Chrome or driver processes from the tests.

## Firefox extra time: cause

Firefox extra time: cause the reset ran its clearing navigations in the tab it handed to the next case, so that tab's history kept earlier origins and each reset loaded them all again (`tab_origins` and `clear_page_origins` in `tests/browser/shared_browser.py`). Fixed by the commit "stop the browser reset revisiting old origins".

Two faults were found by the after runs and fixed before the numbers below. The first after run was red: `test_ui_batch_flow` failed because the reset handed over a blank tab; fixed by the commit "hand the next case the extension panel tab again". The stop-scan race let an aborted scan report events when Stop landed during a page read; fixed by the commit "aborted scan reports no events when Stop lands during page read".

Browser timings from `scripts/dev/measure_browser_times.py` (the after measurement: alone and full run, both exit code 0). Times in seconds; load is the 1-minute load average at the end of the run.

| Run | Measure | wall s | load after | setup s | call s | tab_origins s | clear_page_origins s |
|---|---|---|---|---|---|---|---|
| browser_firefox alone | BEFORE | 820 | 1.25 | 804 | 753 | 386 | 383 |
| browser_firefox alone | AFTER | 460 | 1.36 | 109.5 | 723.5 | 11.2 | 10.8 |
| browser_firefox in full run | BEFORE | 1381 | 11.6 | 1719 | 943 | 825 | 775 |
| browser_firefox in full run | AFTER | 568 | 1.15 | 215.3 | 833.6 | 20.2 | 20.9 |

Target: the Firefox job wall time in the full run is 568 s after the change, against BEFORE 667.8 s (BEFORE job wall, 2-worker run, `docs/test-speed-gates-measure.md`; the table's 1381 s is the full-run BEFORE timing). The target is met, on one run. The after full run also has the new pytest worker cap (`check-all.sh` caps the pytest workers so the live core starts under a full run), so the full-run gain is not from the reset change alone.

Live-core start failure: in run 6 the non-browser pytest job errored at setup with `Failed: live core did not start`. Cause (inferred, not measured): the 10.0 s start deadline passed under CPU oversubscription. The failing case took 15.994 s, against 1.357 s for the first `live_core` case. Fix: the pytest step of the full gate now caps its workers in `check-all.sh`. Recurrence: the after measurement report holds browser timings only and records exit code 0 for both runs, so it cannot show whether the failure recurred in the after runs.

## Open items

- The goal of two green full runs in a row is not met. Runs 3, 5 and 6 were red, and run 4 was green.
- The full-run wall time is longer than BEFORE: 1168 to 2472 s against about 680 s. Firefox is the critical path in every run.
- The Firefox job is faster after the reset fix: 568 s in the full run against BEFORE 667.8 s (the after measurement, one run). The cause of the extra Firefox time and its before/after table are in the section "Firefox extra time: cause" above. A count over every Firefox browser case after the viewport fix, with the cases run alone, recorded 0 expired viewport waits (889 waits, 6.4 s in waits). No count was taken in the full run. Decision (2026-12-25, taken under the owner's instruction to continue without waiting; the owner has not reviewed it): merge with the slower job; the cause is named in the section above.
- One new browser-tier test runs in no gate job: `test_sweep_keeps_dir_that_names_no_owner` (see the count section).
- The run 4 Firefox summary line was not captured. Its step was green.
