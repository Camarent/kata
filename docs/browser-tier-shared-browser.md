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
- Repeats were not run under load. `scripts/dev/repeat-loaded.sh` is not part of this record; the load run is task-7.
