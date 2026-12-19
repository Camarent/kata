# Flaky test list (test-speed-2, task 1)

Built from evidence, not guesses. Each entry names the test id, what the evidence shows, and what is still unproven. The root-cause fixes are the later tasks of the stage; this list does not decide them.

Sources read:

- `.git/gate-runs.jsonl`: one record per gate command with its exit code. It has no test ids, so it shows which browser commands failed, not which test. It gave no per-test evidence.
- `<stage-work>/*/tmp` stage logs: `FAILED tests/...` lines and selenium timeouts, grepped across all stages.
- `.notes/later.md`: SKIP LOG entries of 2026-12-07 and 2026-12-08 and the two FLAKE entries of 2026-12-08.
- `<stage-work>/test-speed-build/audits/audit-arch-3.md` (finding W3 and item 3 of the fix list).
- Stage reports named in each entry.

## Known members (named in the stage brief)

1. `tests/browser/test_float_overlay_fixes.py::test_pin_keeps_spot_and_card_opens[firefox]`
   - Disabled by the owner (`skip` mark, 2026-12-07). Earlier fix attempt (`test-speed-build` task-2, report-a134): 1 TimeoutException in 21 firefox runs at the PIN_COLLAPSED wait; 20 counted runs under load passed; the load run hit the 540 s limit. Cause not found.
   - Status: flaky, cause unproven, skipped.
   - Stage later-sweep task-10 (pin card-open listener): commit `0e59bd01` ("fix(extension): pin press handlers work while the stored position loads"), report-a87 final PASS. No repeat line quoted in that report, so no repeat proof is recorded here.
2. `tests/browser/test_scan_quality_flow.py::test_failed_chunk_shows_one_row_then_retry_clears_it[firefox]`
   - Red in 2 of 3 split merge runs of `test-speed-build` (audit-arch-3, finding W3). Timing wait suspected; not yet traced.
   - Test name corrected: the function in `tests/browser/test_scan_quality_flow.py` is `test_failed_chunk_shows_failed_line_then_retry_clears_it`.
   - Cause not found: the failed chunk answers `JOB_FAILED` on its first extract job only and the retry answers with output, but no wait was traced to a missed panel redraw, which needs a real browser run to confirm.
   - Status: flaky, open, blocks the merge gate.
   - Stage later-sweep task-9 (scan quality flow, firefox): report-a150 final PASS, change in `tests/browser/test_scan_quality_flow.py`. Stage commit `bd7a2225`: the only commit since base that touches this file (matched by file; its subject names repeat-loaded.sh, not this test). No repeat line quoted in that report, so no repeat proof is recorded here.
3. `tests/browser/test_scan_quality_flow.py::test_stop_ends_the_scan_and_keeps_highlights[firefox]`
   - FLAKE entry 2026-12-08 (preflight run 2 of test-speed-2, 446 s). Also a `FAILED` line in the `addon-cloud-key` stage logs.
   - Cause not found. Read: the stop test waits for the core-side quiet window (`_scan_ended_condition`), which is time-based and reads only the stub's poll count, so the panel strip redraw does not gate it. The strip's stopped text is waited on last. Ruled out by reading: a missing held-poll baseline (the test asserts a poll ran before the stop click). Not traced to a timing edge; needs a real browser run.
   - Status: flaky, open, blocks the planner preflight.
   - Stage later-sweep task-9 (same file, firefox): report-a150 final PASS. Stage commit `bd7a2225` (see item 2; matched by file). No repeat line quoted in that report, so no repeat proof is recorded here.

## Extras (found in the evidence; not named in the brief)

Entries are ordered by how strong the evidence is. Cause column: what the report already says.

4. `tests/browser/test_panel_cloud_key.py::test_cloud_key_round_trip[firefox]` and `[chrome]`
   - Selenium timeouts in several `addon-cloud-key` stage runs.
   - Report-a135 (addon-cloud-key) named an append race in the stub server. That race is ruled out: `_answer` in the stub appends bodies, queries, headers and received under `record_lock`, so overlapping requests cannot misalign them. Cause not found.
   - Status: flaky, open.
   - Stage later-sweep task-11 (cloud key round trip): commit `2069e7e7` ("fix(tests): cloud key round trip sends the neutral request and leases only cloud polls"), report-a105 (commit `03b92c08` in that report). Repeat proof in report-a105: "repeat-loaded: 10 repeats, 10 passed of 10" for firefox and chrome.
5. `tests/browser/test_loopback_spike.py::test_background_reaches_loopback_model[chrome-granted]`
   - Red in `addon-local-model` runs ("no extension service worker within the deadline") and in `addon-model-host` report-a134 and report-a135: "flake under full-gate load, green alone (84 passed)".
   - Status: fixed before this phase. Base `e42c8e3f` already waits for the extension service worker on the browser's `Target.targetCreated` event with one overall deadline, not a `/json/list` clock poll. The commit that added it, `bd1d6756`, is not reachable from any branch.
   - Stage later-sweep task-3: report-a193 final PASS, repeat run green on the tree. Stage commit `9bfe4384` (matched by file: the only commit since base that touches `tests/browser/test_loopback_spike.py`; its subject names the worker wait). The report does not quote a count line ("repeat-loaded: 10 repeats, 10 passed of 10"), so no repeat count is recorded here.
6. `tests/browser/test_list_picker.py::test_list_picker_opens_from_block_menu_and_pick_sends_add[chrome]`
   - `exam-mode` report-a37: red once on the gate, green on an unchanged rerun.
   - Status: not reproduced. 6 loaded repeats (4 CPU burners, both browser variants) were green on 2026-12-09, and every wait in the test is a `WebDriverWait.until` on an observable condition. No code change.
   - Stage later-sweep task-4: report-a69 final PASS, the only change is the helper `scripts/dev/repeat-loaded.sh`, which adds the browser marker. Repeat run green, and the report quotes no count line. Not reproduced, so no test change. Stage commit not named by the report: no stage commit since base touches `tests/browser/test_list_picker.py`; the only file the report names, `scripts/dev/repeat-loaded.sh`, is touched by `348cb195` and `1cefbe87` (candidates, not confirmed).
7. Component pin drag test in `tests/browser/test_ui_flow.py` [firefox] (exact test id not given in the report)
   - `review-fixes` report-a225: run A failed only `test_image_menu` [firefox]; run B also failed this test, which passed in run A.
   - Test id: `tests/browser/test_ui_flow.py::test_component_pin_drag_is_kept_after_reload` (browser parameter from the driver fixture).
   - Probable cause, unproven: the test reads the pin box right after the drag and again right after the reload's ready marker. The stored position is applied after load (see the pin press change), so the post-reload read can land before it. Not reproduced; a fix would wait for the position to equal the moved box, which is a narrow wait and no wider timeout. Open until a repeat run shows it.
   - Status: flaky, open, probable cause known.
   - Stage later-sweep task-8 (Firefox component pin drag and image pin hover menu): report-a72 final PASS, both test files untouched, change in `scripts/dev/repeat-loaded.sh` and its test. Repeat proof in report-a72: "repeat-loaded: 10 repeats, 10 passed of 10", twice. Stage commit not named by the report; candidates touching `scripts/dev/repeat-loaded.sh` or `tests/scripts/test_repeat_loaded.py` since base: `348cb195`, `1cefbe87`, `89390b87` (not confirmed).
8. `tests/e2e/test_lesson_round_trip.py::test_lesson_round_trip`
   - `coverage` report-a31: 2 of 4 gate runs red ("no block got a topic", `r["topic"]` is None). The e2e `_test_conn` fixture commits per request; teardown timing against the worker's next request is the suspected cause. Not proven.
   - `audit-cleanup` report-3: passes alone, fails in e2e-only runs.
   - Status: fixed before this phase. Base `e42c8e3f` already has the autocommit test db connection in `tests/e2e/conftest.py`, so a write is durable before its response. The commit that added it, `a0e59587`, is not reachable from any branch.
   - Stage later-sweep task-5 (lesson round trip): report-a70 final PASS, repeat green; the report quotes only the helper template "repeat-loaded: N repeats, K passed of N", not a count. No stage commit touches `tests/e2e/test_lesson_round_trip.py` or `tests/e2e/conftest.py` since base, so no stage commit is named.
9. `tests/e2e/test_fixtures.py::test_running_worker_tags_a_queued_job`
   - `audit-cleanup` report-3: fails in e2e-only runs, passes alone. Uses a wall-clock deadline poll in the running-worker fixture. Not proven as the cause.
   - Status: not reproduced. 6 loaded repeats (4 CPU burners) were green on 2026-12-09. The test polls the job status, an observable condition. The failure seen earlier was the commit race fixed under item 8. No code change.
   - Stage later-sweep task-6 (running worker fixture): commit `e58d143a` ("fix(tests): fail fast on failed job and bound queued wait to 20 s of polls") is the stage commit that matches report-a164 (final PASS, `tests/e2e/test_fixtures.py`). No repeat line quoted in report-a164, so no repeat proof is recorded here.
10. `tests/browser/test_panel_local_model.py::test_queued_call_is_relayed_and_answer_posted` [firefox] and [chrome]
    - Selenium TimeoutException in several runs (`addon-model-host`, `addon-cloud-key` logs). No report names it as a flake, and the gate-fail pattern may be a real defect.
    - Status: fixed before this phase. Base `e42c8e3f` already sends a contract v2 relay request in `tests/browser/test_panel_local_model.py`; the add-on drops v1, so the answer never posted. It was a real defect, not a flake. The commit that added the v2 request, `d2dc9731`, is not reachable from any ref.
    - Stage later-sweep task-7 (local model panel relay answer): no stage commit touches this test since base. Report-a107 records `1cefbe87` as the hand merge of task-7, but that commit changes `scripts/dev/repeat-loaded.sh`, so it is not named here. Report-a75 final PASS, but its cause check on the earlier red was UNCLEAR and the report quotes no repeat line. No repeat proof is recorded here.
11. `tests/browser/test_panel_contrast.py::test_panel_signin_theme_contrast[firefox-dark]` and one light-scheme contrast test (name not given in `exam-mode` report-a185; the test is in `test_panel_contrast.py`, not a file of the name the earlier entry gave)
    - `setup-vision` audit-context: red once under load, green on rerun. `exam-mode` report-a185: did not reproduce on rerun, no code change in stage.
    - Cause not found. Read: the test disables CSS transitions and animations before the first colour read and reads again until two reads agree. Ruled out: a colour read mid-fade (both guards are in place). The one red is not repeated, so no further cause can be named.
    - Status: intermittent, open, not repeated.

## Count

Known members: 3. Extras: 8 entries (items 4 to 11). The extras exceed three, so the lead adds tasks for them per the stage rule. Items 10 and 11 are candidates with one or no repeat; check them before fixing.

Per-test proof (10 repeats alone under load) is not in this list. Each fix task produces it.

## Closing (later-sweep phase 03-tests-flaky)

Each entry names the evidence: a task report (`report-aN`), a commit, or a test id.

### Already done

- Browser gate worker cap and single extension build (L34 item of the phase goal): task-2, report-a15, final PASS.
- BROWSER_OPT_IN_PATTERN pin, `not (browser)` fix (L171 item): task-12, report-a24, final PASS.
- Held flag on the relay stub so the swap mutant fails (L191 and L192 items): task-13, report-a151, final PASS.
- Item 5 (loopback spike, chrome-granted): wait fix already in base `e42c8e3f` (commit `bd1d6756`, not reachable from any ref); stage task-3 reworked the timeout in `9bfe4384`; report-a193, final PASS.
- Item 8 (lesson round trip): autocommit fix already in base `e42c8e3f` (commit `a0e59587`, not reachable from any ref); stage task-5 made no commit; report-a70, final PASS.
- Item 10 (local model panel relay answer): v2 request already in base `e42c8e3f` (commit `d2dc9731`, not reachable from any ref); stage task-7 made no commit to this test; report-a75, final PASS.

### Not reproducible

- Item 6 (list picker, chrome): stage task-4, report-a69, final PASS. Repeat run green, no test change.
- Item 9 (running worker fixture): not reproduced in the earlier evidence; the stage change in task-6 (report-a164, final PASS) bounds the queued wait. The report quotes no repeat count, so this is not yet proven by repeat.

### Needs a human

- Item 1 (`test_pin_keeps_spot_and_card_opens[firefox]`): skipped by the owner (skip mark, 2026-12-07). Un-skipping is the owner's decision; the fix itself needs no person.
- Merge-gate-only e2e browser tests: checked, none listed. Check run 2026-12-15: a grep of all phase reports for `merge gate only`, `only in the merge`, `only (in|on|under) the merge`, `human-only`, `owner-only`, `needs a person` and `by hand` found no report that names a test as merge-gate-only or blocked on a person. Hits are report-a208 and report-a214 (quote the words), and report-a107 (a hand git merge of task-7, not a job).

### Task reports lacking the repeat-proof phrase

The phase done_when greps the reports for the literal `10 repeats under load`. No report of this phase contains that text. The helper prints `repeat-loaded: 10 repeats, 10 passed of 10`, which does not match the grep. Filter: every task report of this phase, tasks 1 to 16 (task-17 is this report). Checked with three patterns: `10 repeats under load`, `repeat-loaded: 10 repeats` and `10 passed of 10`. Each report below matches none of the phrase or matches only a non-literal form (the note says which). Reports that lack the phrase:

- task-3 report-a193 (no count line quoted)
- task-4 report-a69 (no count line quoted)
- task-5 report-a70 (helper template only)
- task-6 report-a164 (no count line quoted)
- task-7 report-a75 (no count line quoted)
- task-8 report-a72 (count line quoted, not the literal phrase)
- task-9 report-a150 (no count line quoted)
- task-10 report-a87 (no count line quoted)
- task-11 report-a105 (count line quoted, not the literal phrase)
- task-1 report-a30 (no count line; helper task)
- task-2 report-a15 (no count line)
- task-12 report-a24 (no count line; pin task, no repeat run named)
- task-13 report-a151 (no count line; relay stub task)
- task-14 report-a179 (no count line)
- task-15 report-a205 (no count line)
- task-16 report-a102 (no count line)
