# Browser tier: closing report

Stages: `browser-tier/phases/01-red-fix`, `02-shared-browser`, `03-ci-browser`. Detail records: [Chrome failures](browser-tier-failures.md), [Firefox failures](browser-tier-failures-firefox.md), [shared-browser measurement](browser-tier-shared-browser.md).

## Summary

- The Chrome and Firefox browser tiers went from 24 failing cases each to 0 failing cases. Causes were test drift, missing test data, and four product bugs.
- The shared browser cut no time. The Chrome tier ran slower after it on the measured host, and the phase 2 goal of a shorter gate time was not met. The cause is not isolated.
- Chrome now runs in a secretless CI job. The merge gate runs the full browser tier when extension paths change.
- One merge-gate run (a35, for task-2) was red: `browser_firefox` had 5 browser failures (`.work/browser-tier/phases/03-ci-browser/fixes/fix-task-1.md`). The cause is unconfirmed. No later full merge-gate run is recorded in this stage. That item is open.

## Failures fixed in phase 1

Before: 24 failing cases on Chrome (330 cases) and 24 on Firefox (329 cases). After: 0 failing on both. No case was skipped, marked xfail or flaky, or given a longer timeout.

| Cause kind | Cases | Fix |
|---|---|---|
| Test drift from the scan-ui redesign: selectors, copy, tab order, Settings home list, Models page, goal endpoint, track POST | 16 (cases 2, 4-11, 13-18, 24) | tests updated to the current panel |
| Test data missing a product rule: the section quiz pin needs two new concepts | 4 (cases 1, 19, 20, 23) | stubs give two concepts |
| Product bugs | 4 (cases 3, 12, 21, 22) | fixed in product code (below) |

Counts: 16 + 4 + 4 = 24. Case numbers are those of `docs/browser-tier-failures.md`.

Per case (Chrome; cause kind, fix):

- 1, 19, 20, 23: test data. The quiz pin stubs gave one new concept; a second was added.
- 2: drift. Header has no app name; test asserts count 0.
- 3: product bug 1 (`SCAN_ROWS_CSS`).
- 4: drift. Stub on `/v1/tracks/goals`.
- 5: drift. Test waits for the course preview, asserts version, clicks Open course page.
- 6, 9, 11, 14, 17: drift. Settings tab opens to a home list; the test opens the Models page first.
- 7: drift. Expected list replaced with the Settings home button list.
- 8, 15: drift. Host input and engine select are on the Models page; the test opens it.
- 10: drift. `TAB_ORDER` matches the panel.
- 12: product bug 3 (`HEADER_CSS`).
- 13: drift. Strip copy is `Failed`.
- 16: drift. Regex matches `1 of 1 done`.
- 18: drift. Stub answers the track POST and `/v1/tracks/2/goals`.
- 21: product bug 4 (`.panel-head`).
- 22: product bug 2 (`createProgress`); the test also waits for chunk 2 or 3.
- 24: drift. `SCAN_REASON_SELECTOR` and `GENERATE_BUTTON_SELECTOR` updated.

The Firefox record (24 cases) matches the Chrome record case for case.

### Product bugs found and fixed

1. Scan row label squeezed at 390 px. `SCAN_ROWS_CSS` wraps the row and the name takes `flex: 1 1 8rem`.
2. Scan chunk label moved back when parallel extract chunks finished out of order. `createProgress` in `cardProgress` keeps the latest chunk that started.
3. Tab label gap too small at 390 px (3.75 px to the highlight edge). `HEADER_CSS` sets tab labels to the xs size; tab padding raised to `--space-2`.
4. Panel control overflow at 320 px: the Settings button ended at 333 px in a 320 px panel. `.panel-head` wraps below 360 px.

Also changed: the header chip's `min-width: 0` was removed from `HEADER_CSS` (commit `d6e51c2a`) so the 36 px control rule holds. This was a product change, not a failure fix.

### Test harness fix (Firefox only)

Two header one-row cases failed after the red fix because the Firefox viewport stayed at 192 px, not 390 px. The test now sets the viewport to 390 px in `set_viewport`. The header rule was not changed.

## Gate time and flake rate, before and after the shared browser

Chrome, `-m "browser and chrome"` in three file chunks, run serially.

| Measurement | Cases | Failed | Time |
|---|---|---|---|
| Phase 1 before (red) | 330 | 24 | 138.99 s |
| Phase 1 after (red fix) | 330 | 0 | 126.36 s |
| Phase 2, three plain repeats (after shared browser) | 337 | 0 in 3 runs | mean 438.36 s |
| Phase 2, leak-check full run | 337 | 0 | 507.84 s |

Reading the table:

- The phase 2 repeats ran on a host with load average 2.8 to 3.2 at the start and about 8.0 at the end. The leak-check run started at load about 18.6. These times are not comparable with the phase 1 numbers.
- On each chunk the shared-browser repeats were slower: total mean about 3.5 times the phase 1 after number. The phase 2 record does not separate host load from the shared-browser change. An idle-host run and a run of the phase 1 base are needed to decide.
- The case count rose from 330 to 337. The seven extra cases are not identified.
- Flake rate: the phase 1 before failures were deterministic, with no flaky case on serial re-run. After the shared browser, 1011 plain repeat cases and 15 loaded repeats passed with no failure. Sample size: three full repeats and three loaded files of five repeats each. This is small.
- Firefox time was not measured again after the shared browser. Its before time was 724.59 s over five chunks. The after chunks used other globs, so the totals are not comparable.

Leak check (phase 2): the temp-entry count in `/tmp` did not grow across the tier run. No browser, driver or profile process started by the run was left behind. Two `chromedriver` trees from another session were seen and not touched.

## CI job and merge gate

### CI job `browser-chrome` (`.github/workflows/ci.yml`)

- Secretless. Runs on `ubuntu-latest` with a 20-minute timeout.
- Installs the pinned Python deps and the browser requirements, then runs `npm --prefix extension ci` and the extension build.
- Requires Chrome and chromedriver before pytest. Added in `fa2e219d`, because the browser tests skip when those binaries are missing and the job could otherwise go green with zero tests run.
- Runs `pytest tests/browser -m 'browser and chrome' -n auto --maxprocesses 2`. The worker count is bounded.
- Firefox is not installed in CI. The geckodriver download is not yet proven stable, so Firefox stays local.

### Merge gate (`scripts/dev/check-all.sh --merge`)

- Default: the browser smoke, `-m 'browser and smoke'`, one case per engine.
- When the diff from `KATA_MERGE_BASE` touches a path in `scripts/dev/extension-paths.txt`: the full browser tier, both engines, with the worker count bounded.
- If git cannot diff the base, the path check exits 2 and the full tier runs.
- The path decision is made by `scripts/dev/paths_changed.py`.
- Every other mode excludes the marker with `-m 'not browser'`.

## Open items

- Merge-gate failures: merge gate a35 (task-2) had 5 failures on `browser_firefox`, including a viewport 394x429 error (`.work/browser-tier/phases/03-ci-browser/fixes/fix-task-1.md`). The cause is unconfirmed (load flake or a real browser-tier problem). No merge-gate run after that is recorded in this stage. Status: unverified.
- Gate time goal: not met. The shared-browser slowdown is not yet explained.
- Firefox in CI: not run. Its geckodriver download is not proven stable.
- Firefox q-s chunk: serial run exceeds the 540 s run limit. Timed only with `-n 4`.
