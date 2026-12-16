# test-speed-2 report

Status: C1 measured by the lead on the stage branch after all code tasks merged (head of the test-speed-2 stage branch, 2026-12-08). C2 is open until the stage's final gate runs. C3 repeat results are split to a follow-up stage.

## C1: `--merge` timing (three runs)

Three runs of `scripts/dev/check-all.sh --merge`, all green, target median under 300 s. The target is met.

| Run | Wall time (s) | Result |
|-----|---------------|--------|
| 1   | 150           | green  |
| 2   | 232           | green  |
| 3   | 167           | green  |
| Median | 167        |        |
| Max    | 232        |        |

The browser jobs left `--merge` except one smoke test (`tests/browser/test_panel_flow.py`), which is why the gate fell from about 376 s to 167 s.

Prior measurement, from the earlier stage (see `docs/test-speed-report.md`, section on the measured runs after the split): three green `--merge` runs, median wall 376 s, max 377 s. The browser job (about 373 s) is the long pole. That stage's target was not met. This number is not a result of test-speed-2.

## C2: final gate time and cap

Not measured yet. The stage's final gate runs after this report; its wall time is recorded in the pull request. No cap is set here, because a cap set before the measurement would be a guess.

## C3: flaky list and gate fit

- Flaky list with evidence: see `docs/test-speed-2-flaky-list.md`.
- Per-test 10-repeat results: items 1 to 3 and 4, 7, 11 were fixed and proven in their own tasks. Items 5, 6, 8, 9 and 10 are not fixed: they move to the follow-up stage `flaky-rest` (one task per item, 10 loaded repeats each). C3 is partial until it lands.
- Gate-fit table, including the browser smoke: see `docs/test-speed-2-gate-fit.md`.

## Open items

- Items 5, 6, 8, 9 and 10 of `docs/test-speed-2-flaky-list.md` are open (logged in `.notes/later.md`).
- C2 final gate wall time is recorded in the pull request.
