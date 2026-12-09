# Flaky test list (test-speed-2, task 1)

Built from evidence, not guesses. Each entry names the test id, what the evidence shows, and what is still unproven. The root-cause fixes are the later tasks of the stage; this list does not decide them.

Sources read:

- `.git/gate-runs.jsonl`: one record per gate command with its exit code. It has no test ids, so it shows which browser commands failed, not which test. It gave no per-test evidence.
- `.work/*/tmp` stage logs: `FAILED tests/...` lines and selenium timeouts, grepped across all stages.
- `.notes/later.md`: SKIP LOG entries of 2026-12-07 and 2026-12-08 and the two FLAKE entries of 2026-12-08.
- `.work/test-speed-build/audits/audit-arch-3.md` (finding W3 and item 3 of the fix list).
- Stage reports named in each entry.

## Known members (named in the stage brief)

1. `tests/browser/test_float_overlay_fixes.py::test_pin_keeps_spot_and_card_opens[firefox]`
   - Disabled by the owner (`skip` mark, 2026-12-07). Earlier fix attempt (`test-speed-build` task-2, report-a134): 1 TimeoutException in 21 firefox runs at the PIN_COLLAPSED wait; 20 counted runs under load passed; the load run hit the 540 s limit. Cause not found.
   - Status: flaky, cause unproven, skipped.
2. `tests/browser/test_scan_quality_flow.py::test_failed_chunk_shows_one_row_then_retry_clears_it[firefox]`
   - Red in 2 of 3 split merge runs of `test-speed-build` (audit-arch-3, finding W3). Timing wait suspected; not yet traced.
   - Status: flaky, blocks the merge gate.
3. `tests/browser/test_scan_quality_flow.py::test_stop_ends_the_scan_and_keeps_highlights[firefox]`
   - FLAKE entry 2026-12-08 (preflight run 2 of test-speed-2, 446 s). Also a `FAILED` line in the `addon-cloud-key` stage logs.
   - Status: flaky, blocks the planner preflight.

## Extras (found in the evidence; not named in the brief)

Entries are ordered by how strong the evidence is. Cause column: what the report already says.

4. `tests/browser/test_panel_cloud_key.py::test_cloud_key_round_trip[firefox]` and `[chrome]`
   - Selenium timeouts in several `addon-cloud-key` stage runs.
   - Report-a135 (addon-cloud-key): the stub server appends bodies, received and headers from separate threads in separate statements. Overlapping requests misalign the lists, so the test reads the wrong body. Shared state; proven by reading the code, not yet by a repro.
   - Status: flaky, probable cause known.
5. `tests/browser/test_loopback_spike.py::test_background_reaches_loopback_model[chrome-granted]`
   - Red in `addon-local-model` runs ("no extension service worker within the deadline") and in `addon-model-host` report-a134 and report-a135: "flake under full-gate load, green alone (84 passed)".
   - Status: fixed in bd1d6756. The test waited for the extension service worker by polling `/json/list` on a fixed clock and missed a short-lived worker target; it now waits for the browser's `Target.targetCreated` event with one overall deadline.
6. `tests/browser/test_list_picker.py::test_list_picker_opens_from_block_menu_and_pick_sends_add[chrome]`
   - `exam-mode` report-a37: red once on the gate, green on an unchanged rerun.
   - Status: not reproduced. 6 loaded repeats (4 CPU burners, both browser variants) were green on 2026-12-09, and every wait in the test is a `WebDriverWait.until` on an observable condition. No code change.
7. Component pin drag test in `tests/browser/test_ui_flow.py` [firefox] (exact test id not given in the report)
   - `review-fixes` report-a225: run A failed only `test_image_menu` [firefox]; run B also failed this test, which passed in run A.
   - Status: flaky, id to confirm before the fix task.
8. `tests/e2e/test_lesson_round_trip.py::test_lesson_round_trip`
   - `coverage` report-a31: 2 of 4 gate runs red ("no block got a topic", `r["topic"]` is None). The e2e `_test_conn` fixture commits per request; teardown timing against the worker's next request is the suspected cause. Not proven.
   - `audit-cleanup` report-3: passes alone, fails in e2e-only runs.
   - Status: fixed in a0e59587. The test db connection now autocommits, so a write is durable before its response; the old per-request commit ran in the dependency teardown, after the response.
9. `tests/e2e/test_fixtures.py::test_running_worker_tags_a_queued_job`
   - `audit-cleanup` report-3: fails in e2e-only runs, passes alone. Uses a wall-clock deadline poll in the running-worker fixture. Not proven as the cause.
   - Status: not reproduced. 6 loaded repeats (4 CPU burners) were green on 2026-12-09. The test polls the job status, an observable condition. The failure seen earlier was the commit race fixed under item 8. No code change.
10. `tests/browser/test_panel_local_model.py::test_queued_call_is_relayed_and_answer_posted` [firefox] and [chrome]
    - Selenium TimeoutException in several runs (`addon-model-host`, `addon-cloud-key` logs). No report names it as a flake, and the gate-fail pattern may be a real defect.
    - Status: fixed in d2dc9731. The test sent a v1 relay request, which the add-on drops since contract v2, so the answer never posted; the fixture is now a v2 request. It was a real defect, not a flake.
11. `tests/browser/test_panel_signin_theme_contrast[firefox-dark]` and one light-scheme contrast test (name not given in `exam-mode` report-a185)
    - `setup-vision` audit-context: red once under load, green on rerun. `exam-mode` report-a185: did not reproduce on rerun, no code change in stage.
    - Status: intermittent, one red each, not repeated.

## Count

Known members: 3. Extras: 8 entries (items 4 to 11). The extras exceed three, so the lead adds tasks for them per the stage rule. Items 10 and 11 are candidates with one or no repeat; check them before fixing.

Per-test proof (10 repeats alone under load) is not in this list. Each fix task produces it.
