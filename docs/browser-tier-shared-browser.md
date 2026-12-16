# Browser tier, Chrome: shared-browser measurement

Stage `browser-tier/phases/02-shared-browser`, task-6 (plain repeats). Before numbers: the phase 1 closing record in `docs/browser-tier-failures.md` (three chunks, same file globs). This record covers the tier after the shared-browser tasks 1 to 5.

## Method

- Command per chunk: `.venv/bin/python -m pytest -q -m "browser and chrome" tests/browser/<glob>`, run serially (no xdist), after `npm --prefix extension run build`.
- Chunks: `test_[a-h]*.py`, `test_[i-p]*.py`, `test_[q-z]*.py`. Same chunks as the phase 1 record.
- Three repeats, run back to back on the same worktree.
- Times are the pytest summary wall time per chunk.
- Host load average at the start of the repeats was about 2.8 to 3.2 on 8 cores; it was about 8.0 at the end of repeat 3. Other sessions shared the host. No load was added by this task.

## Results

Each repeat ran 337 chrome cases (29 + 64 + 244 selected; 29 + 65 + 258 deselected).

| Repeat | a-h (s) | i-p (s) | q-z (s) | Total (s) | Passed | Failed |
|---|---|---|---|---|---|---|
| 1 | 35.57 | 66.88 | 312.05 | 414.50 | 337 | 0 |
| 2 | 36.32 | 70.55 | 311.83 | 418.70 | 337 | 0 |
| 3 | 35.51 | 72.38 | 373.98 | 481.87 | 337 | 0 |
| Mean | 35.80 | 69.94 | 332.62 | 438.36 | | |

Total over the three repeats: 1011 passed, 0 failed, 0 skipped. No case failed in any repeat, so no flake was seen in this sample of three.

## Before numbers (phase 1 record)

| Chunk | Before (s) | After phase 1 (s) |
|---|---|---|
| a-h | 16.74 | 19.37 |
| i-p | 41.25 | 33.19 |
| q-z | 81.00 | 73.80 |
| Total | 138.99 | 126.36 |

Phase 1 before: 330 cases, 24 failed, 306 passed. Phase 1 after: 330 cases, 0 failed.

## Reading

- The shared-browser repeats are slower than the phase 1 after numbers on every chunk: a-h mean about 1.8x, i-p mean about 2.1x, q-z mean about 4.5x, total mean about 3.5x (438.36 s against 126.36 s).
- The case count changed: 337 selected now against 330 in phase 1. The 7 extra cases are not identified here.
- This record does not show the cause of the slowdown. Candidates are host load from other sessions (load 8.0 at the end of repeat 3) and the shared-browser change itself. The repeats here do not separate them. A run on an idle host, and a run of the phase 1 base, would be needed to decide.
- The gate time goal of the phase is not met by these numbers.
- The loaded repeats and the leak check are in the next section (task-7).

## Loaded repeats and leak check (task-7)

Loaded repeats use `scripts/dev/repeat-loaded.sh`. Each repeat runs the named file under `-m browser`, while `tests/browser/test_panel_flow.py` runs in parallel as the load.

| File | Repeats | Passed |
|---|---|---|
| `tests/browser/test_scan_quality_flow.py` | 5 | 5 |
| `tests/browser/test_panel_tabs.py` | 5 | 5 |
| `tests/browser/test_quiz_pin.py` | 5 | 5 |

Total: 15 loaded repeats, 15 passed, 0 failed. No repeat was retried.

Full tier run for the leak check, same chunks as above, run serially with `-m "browser and chrome"`:

| Chunk | Passed | Deselected | Wall (s) |
|---|---|---|---|
| a-h | 29 | 29 | 44.59 |
| i-p | 64 | 65 | 78.95 |
| q-z | 244 | 258 | 384.30 |

Total: 337 passed, 0 failed, 507.84 s. Host load average at the start of this run was about 18.6, well above the 2.8 to 3.2 of the task-6 repeats, so these times are not comparable with the table above.

Leak check:

- `ls /tmp | wc -l`: 252 before the tier run, 243 after it, 244 after the loaded repeats. The count did not grow across the tier run. The `qrun-*.log` files that `cs-qrun` writes per call account for most of the count and move between calls.
- `ls /tmp` without `qrun-*` entries: 143 before a re-run of chunk a-h, 142 after it.
- Browser and driver processes: after the tier run and the loaded repeats, the `ps` list showed no process started by this run. Two `chromedriver` trees, parent PID 1, were about 29 hours old. They belong to another session. They were not killed by this task and are the first thing to check if the leak check is rerun.
