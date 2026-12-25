# Gate timing: measurements before the test-speed changes

Status: partial. Extension, non-browser pytest and Chrome browser counts are measured. Firefox job timings come from earlier background runs (logs kept outside the repository). The lever comparison is measured from those logs; the 3-worker confirm runs are recorded in the candidate lever section.

## Setup

- Commit: `0dfefadf337a69e4a40a130d64270d569f6bbc61` (base of this change) for the BEFORE numbers. The reset fix (see the reset fix section) is in commit `49c67dff` and is not in the BEFORE numbers.
- Machine: 8 cores. Not idle for these rounds. Load average 11.81 and MemAvailable 12795948 kB at 07:05 UTC, before the extension run. Earlier round, before the BEFORE run: load average 1.26, MemAvailable 12990680 kB. Other work ran on the host. Numbers are recorded as they were, not corrected.
- Postgres: a scratch server from the repository's database script, with the `KATA_*` variables it prints passed to each pytest run.
- No artificial load was added. Each run below gives load and MemAvailable where they were sampled, and says so where they were not. The BEFORE full run has one reading taken before it; the Chrome run and the non-browser pytest run have none.

## BEFORE: full gate run (earlier round)

Run: the gate script in full mode, no flag, started in the background at about 06:41:50 UTC and finished at about 06:53:10 UTC. Wall time about 680 s. Result: red. The browser_firefox job failed (5 cases) and the browser_chrome job failed (1 case).

| Step | Time |
|---|---|
| setup_python | 0 s |
| setup_extension | 0 s |
| setup_editor | 0 s |
| start_postgres | 0 s |
| ruff | 0 s |
| mypy | 3 s |
| smoke | 9 s |
| extension-build | 1 s |
| browser-deps | 0 s |
| pytest (`-n auto`, `-m 'not flaky and not browser'`) | 364 s |
| extension-test | 276 s |
| madge-circular | 3 s |
| knip-files | 2 s |
| editor-build | 1 s |
| editor-test | 1 s |

Job durations as printed in the red job logs:

| Job | Duration | Cases | Result |
|---|---|---|---|
| browser_firefox (`-m 'browser and firefox'`, `-n auto --maxprocesses 2`) | 667.80 s | 373 | 5 failed, 368 passed, 0 skipped |
| browser_chrome (`-m 'browser and chrome'`, same flags) | 387.39 s | 379 | 1 failed, 378 passed, 0 skipped (pytest prints no skipped term) |

The passed and skipped counts of the non-browser pytest job of this run were not captured. The count in the next section (4784 passed, 0 skipped) is from a separate run on the same commit.

Load average and MemAvailable at the start of this run were not recorded.

## Counts measured in this round

Extension suite, `npm --prefix extension run test:cov`, exit 0, load 11.81 at start:

- Vitest: 215 test files passed, 3280 tests passed, 0 failed. The summary printed no skipped count.
- Vitest reported duration: 122.01 s.
- Coverage totals: statements 90.8% (8876/9775), branches 86.71% (4790/5524), functions 87.36% (2565/2936), lines 93.65% (7881/8415).

Non-browser pytest job, `-m 'not flaky and not browser' -n auto`, exit 0:

- 4784 passed, 0 failed, 0 skipped (junit file: `skipped="0"`, `errors="0"`, `failures="0"`).
- Summed test time in the junit file: 254.6 s. Pytest summary: `4784 passed in 254.61s`.

Chrome browser job, `tests/browser -m 'browser and chrome' -n auto --maxprocesses 2`, exit 0, load not recorded:

- 379 passed, 0 failed, 0 skipped. Pytest summary: `379 passed in 355.05s`.
- Slowest five cases: 7.51 s `test_cloud_key_round_trip[chrome]`, 7.48 s and 7.39 s `test_enabled_controls_trigger_a_message_or_navigation[chrome-1280-settings]` and `[chrome-390-settings]`, 6.57 s `test_stop_ends_the_scan_and_keeps_highlights[chrome]`, 5.70 s `test_proto_exam_mode_shot[chrome-em-proposals-dark]`.
- The case that failed in the BEFORE run (`test_proto_exam_mode_shot[chrome-em-result-dark]`) passed in this round. The Chrome job is load-sensitive too.

## Why browser_firefox is the longest job

- Case count: Firefox 373, Chrome 379. The counts are close, so the count alone does not explain the gap.
- Durations output per engine: Firefox has a `slowest 15 durations` block in each log, Chrome a `slowest 5` block. Not a full per-test list, so per-test totals are not available.
- Firefox slowest cases (ff-base run): 11.81 s and 11.73 s `test_enabled_controls_trigger_a_message_or_navigation[firefox-1280-settings]` and `[firefox-390-settings]`, 7.51 s `test_cloud_key_round_trip[firefox]`, 6.48 s `test_stop_ends_the_scan_and_keeps_highlights[firefox]`. On Chrome the `enabled_controls` settings cases take 7.48 s and 7.39 s, `test_cloud_key_round_trip` 7.51 s and `test_stop_ends_the_scan_and_keeps_highlights` 6.57 s. So of these cases only `enabled_controls` is clearly slower on Firefox.
- Measured wall time gap, both at `--maxprocesses 2`: Firefox 533 s to 699 s in the three 2-worker default-dist runs (533.01, 612.70, 698.79 s), Chrome 355 s in one run; about 180 s to 345 s more for Firefox. The Chrome run was not under the same load as the Firefox runs; load was not recorded for it.
- Job overlap in the full run (BEFORE table): all jobs start together after the shared steps. browser_firefox 667.80 s, pytest 364 s, extension 276 s, browser_chrome 387.39 s. browser_firefox sets the end of the run, so it is the critical path. Job start order was not measured.
- Peak memory: not sampled in the BEFORE run or the lever comparison runs. The 3-worker peak is in the candidate lever section (about 11.1 GiB used, lowest MemAvailable 1042 MB).
- Cause: not identified from the numbers. The Firefox failures in the BEFORE run were `about:neterror?e=connectionFailure` errors to the local test server (see the reset fix section); this is a cause for the failures, not for the extra time. The extra Firefox time is not split by cause.

## Lever comparison (browser jobs, earlier logs)

Runs: `pytest tests/browser -m 'browser and firefox'` with the listed flags, 373 cases, run in the background, before the reset fix. Every run had the same 5 shared-browser connection failures; two runs had one more failure, named in the table. Load was not recorded.

| Log | Workers | dist | pytest time | Result |
|---|---|---|---|---|
| ff-base.log | 2 | default | 533.01 s | 5 failed, 368 passed |
| fx2.log | 2 | default | 612.70 s | 5 failed, 368 passed |
| fx3.log | 3 | default | 395.62 s | 5 failed, 368 passed |
| fx4.log | 4 | default | 385.52 s | 6 failed (extra: `test_sign_out_confirm_danger_button_has_contrast_at_390[firefox-light]`) |
| fxws.log | 2 | worksteal | 534.98 s | 5 failed, 368 passed |
| ff-mp3.log | 2 | default | 698.79 s | 6 failed (extra: `test_enabled_controls_trigger_a_message_or_navigation[firefox-1280-settings]`) |

Notes on the table:

- The file name ff-mp3.log says 3 workers; the log header says `2 workers [373 items]`. The table uses the log.
- Same setting, different times: 2 workers default gave 533 s, 613 s and 699 s. The spread between identical runs is about 166 s; differences under about 170 s are not a result.
- maxprocesses 3 (395.62 s) and 4 (385.52 s) were the fastest runs, one run each. They are 137 s to 147 s below the fastest 2-worker run, inside that spread, so these single runs do not prove a gain. 3 and 4 differ by 10 s. 4 workers gave one more failure.
- worksteal at 2 workers (534.98 s) was not faster than default at 2 workers (533.01 s and 612.70 s).
- Job start order: not measured. Changing it needs a trial copy of the gate script; no such run was made in this round.

## The failing browser and vitest cases

The 8 browser failures named in the original report come from an earlier loaded-machine run. No log of that run is kept, so their test names are not recoverable, and neither is the cause of each one. The original report gives only two kinds: viewport size not reached, and Firefox connection errors.

The saved logs of this change show failures of both kinds and a third one (stale element). They are listed below; they are not claimed to be the same 8 cases.

- Shared-browser connection errors, 5 cases, in the BEFORE run and every lever comparison run:
  - `tests/browser/test_shared_browser.py::test_failed_storage_clear_raises[firefox]`
  - `tests/browser/test_shared_browser.py::test_reset_clears_extension_storage[firefox]`
  - `tests/browser/test_shared_browser_reset.py::test_reset_clears_page_origin_cookie_and_web_storage[firefox]`
  - `tests/browser/test_shared_browser_reset.py::test_reset_clears_every_origin_a_tab_navigated_through[firefox]`
  - `tests/browser/test_shared_browser_reset.py::test_reset_clears_origin_left_before_a_repeated_url[firefox]`
  - Cause: the logs show `Reached error page: about:neterror?e=connectionFailure ... Firefox can't establish a connection to the server at 127.0.0.1` (the first case reports it as a regex mismatch). The shared browser reset walked back into a stopped test server (see the reset fix section).
- Viewport size not reached, `tests/browser/test_shots_proto_exam_mode.py::test_proto_exam_mode_shot[chrome-em-result-dark]` (BEFORE run, `full-before-1.log`): `AssertionError: viewport is 1280x657, requested 1280x800 after 3 resize rounds`, raised by the viewport helper in `tests/browser/shots.py`. The window stayed off the requested size; why it did is not recoverable from the log. It passed in the later Chrome round.
- Stale element, `tests/browser/test_panel_screens_layout.py::test_sign_out_confirm_danger_button_has_contrast_at_390[firefox-light]` (fx4 run): `StaleElementReferenceException` on the click of `.open-connection` in `deep_click`. The element was replaced between the find and the click.
- Stale element, `tests/browser/test_ui_pass_2_controls.py::test_enabled_controls_trigger_a_message_or_navigation[firefox-1280-settings]` (ff-mp3 run): `StaleElementReferenceException` on the settings button click inside `go_to_view`. The page changed under the click.
- Both stale element cases are timing failures. A slow render under load is the likely cause; the logs do not confirm it.
- Vitest default-timeout failure: not recoverable. No saved artifact of it is in the tree or the scratch folder. The extension suite was green in this round (3280 passed, 0 failed).

One more case failed in the three-worker run 2: `tests/browser/test_ui_impl_scan.py::test_scan_highlights_mark_known_and_undo_on_the_sample_page[chrome]`. The log (`browser-run2.log`) shows `selenium.common.exceptions.TimeoutException` with an empty message, at the wait for the panel's Review tab to list the concept as Known. Why the row did not appear in time is not recoverable from the log.

## Reset fix for a stopped test server

- Cause: `_tab_origins` in `tests/browser/shared_browser.py` raised when the reset walked back into the history of a tab that still pointed at a stopped test server. An earlier case left such a tab open; the reset raised, the tab stayed open, and later cases in the same Firefox shared browser failed with the connection errors (see the failing cases section).
- Fix: going back into a stopped server no longer raises. Regression test: `test_reset_walks_past_history_of_a_stopped_server` in `tests/browser/test_shared_browser_reset.py`.
- Status: the fix and its test are committed (`49c67dff`). The three-worker runs below include the fix. The BEFORE and lever comparison numbers do not.

## Candidate lever, full gate runs (3 workers)

Candidate: `BROWSER_MAX_WORKERS=3` in an untracked trial copy of the gate script (the copy was deleted afterwards; nothing tracked was edited). Both runs were the full gate script, no flag, started with `bash` in the background, with the reset fix in place. Load average at the start of run 1: 2.36 (1 min), 11.99 (5 min). Load average at the start of run 2 was not recorded. MemAvailable was sampled every 15 s (`free`, available column) by two samplers: the first covered run 1 and the first part of run 2, the second covered run 2. Their output is kept as `memory-sampler-run1.log` and `memory-sampler-run2.log`. The samples carry no timestamps.

| Step | Run 1 | Run 2 |
|---|---|---|
| Result | CHECK-ALL OK (full) | CHECK-ALL FAILED at browser_chrome |
| pytest (`-n auto`, not flaky and not browser) | 401 s | 396 s |
| extension-test | 351 s | 291 s |
| browser_firefox (3 workers) | 735 s | 725 s |
| browser_chrome | 330 s | 302 s (1 failed, 379 passed) |

- Run 2 failure: `tests/browser/test_ui_impl_scan.py::test_scan_highlights_mark_known_and_undo_on_the_sample_page[chrome]`. Not green twice in a row.
- Full-run wall time: not recorded as one number; the run ends with browser_firefox, so the job time is the wall-time proxy (735 s in run 1, against 667.80 s for 2 workers in the BEFORE run). 3 workers was not faster in the full run.
- MemAvailable: the lowest sampled value was 1042 MB (about 1.0 GiB) in run 1, and 1468 MB in run 2 (the samples have no timestamps, so the split between runs follows the sampling order). The floor is 4 GiB. Peak used memory in the samples: 11353 MB (about 11.1 GiB).
- Job start order: not measured.

## Not done

- Job start order (lever comparison): not measured; no trial run.
- Peak memory for the BEFORE and lever comparison runs: not sampled.
- Vitest default-timeout failure (failing cases section): no artifact.
- Load average at the start of the three-worker run 2: not recorded.

## Recommendation

No edit (the exact edit: none): keep the 2-worker browser setting. No candidate is green in two runs in a row: the 3-worker candidate passed run 1 and failed run 2 on `test_scan_highlights_mark_known_and_undo_on_the_sample_page[chrome]`. The candidate also went below the 4 GiB MemAvailable floor (lowest 1042 MB). Its full-run browser_firefox time (735 s, 725 s) was not lower than the 2-worker BEFORE run (667.80 s).
