# Browser tier, Chrome: phase 1 closing record

Stage `browser-tier/phases/01-red-fix`. Before numbers: task-1 record (24 failing cases, run on the stage branch before any red-fix task). After numbers: the final run on the stage branch after tasks 3 to 7 and the Firefox header fix.

## Result

| Run | Before | After |
|---|---|---|
| Chrome, `-m "browser and chrome"`, `tests/browser` | 330 cases: 24 failed, 306 passed | 330 cases: 0 failed, 330 passed |
| Chrome run time, pytest wall, three chunks (`test_[a-h]*`, `test_[i-p]*`, `test_[q-z]*`) | 138.99 s (16.74 + 41.25 + 81.00) | 126.36 s (19.37 + 33.19 + 73.80) |
| Firefox, `-m "browser and firefox"` | 329 cases: 24 failed, 305 passed; 724.59 s over five chunks | 329 cases: 0 failed, 329 passed; see the Firefox record |

Known skips after: none. The parallel flag of the after run was not recorded, so compare the two totals with care. The before run had no flaky case on serial re-run. The after run was not repeated under load (`scripts/dev/repeat-loaded.sh` is outside this record).

## Causes

Three causes, one per fix kind:

- **Test drift from the scan-ui-fix redesign.** Selectors, copy and expected lists in the tests still named the old panel: settings sections, settings tab, scan failed copy, tab order, strip wording, tracks goal endpoint, track create POST answer.
- **Test data missing a product rule.** The section quiz pin needs two new concepts (`QUIZ_PIN_MIN_NEW_CONCEPTS`); the quiz pin stubs gave one.
- **Product bugs.** Four, fixed in product code (see below).

No failure was a race. No test was skipped, marked xfail or flaky, or given a longer timeout.

## Product bugs fixed

1. **Scan row label squeezed at 390 px** (case 3). Label width 23.6 px, below `MIN_LABEL_WIDTH_PX`. Fix in `SCAN_ROWS_CSS`: the row wraps and the name takes `flex: 1 1 8rem`. Commit "fix(scan): keep running chunk label, row label width and stale scan test copy".
2. **Scan chunk label moved back** when extract chunks finished out of order (chunks run in parallel). `createProgress` in `cardProgress` now keeps the latest chunk that started (case 22 product part). Same commit as item 1.
3. **Tab label gap too small at 390 px** (case 12): 3.75 px to the highlight edge. Fix in `HEADER_CSS`: tab labels take the xs text size; `panelCss` tab padding raised to `--space-2` on both sides. Commit "fix(extension): keep 8px gap around tab labels at 390px with xs tab font".
4. **Panel control overflow at 320 px** (case 21): Settings button right edge at 333 px in a 320 px panel, sideways scroll. Fix in `HEADER_CSS`: `.panel-head` wraps below 360 px so Settings stays in the panel. Carried by commit "test(browser): point ui account selectors at the current Scan hint and Generate button" (its subject does not name the CSS change).

Also kept: commit "fix(extension): drop min-width 0 from header chip so the 36px control rule holds" changed `HEADER_CSS` (chip `min-width: 0` removed). It is a product change, not a failure fix. See the Firefox record for the header test it was first blamed for.

## Failing cases and their fix

| # | Case | Cause | Fix |
|---|---|---|---|
| 1 | `test_float_overlay_fixes.py::test_quiz_pin_does_not_cover_page_text[chrome]` | Quiz pin needs two new concepts; stub gave one | test data: second concept in stub (commit "fix(tests): give the quiz pin tests two new concepts") |
| 2 | `test_panel_header.py::test_header_compact_one_status[chrome]` | Header draws no app name any more; test read its font size | test asserts app name count is 0 |
| 3 | `test_panel_scan_fixes.py::test_row_label_clear_of_actions_at_390px[chrome]` | Product: scan row label squeezed | product item 1 |
| 4 | `test_known_gaps_e2e.py::test_tracks_show_goal_data[chrome]` | Panel reads goals in one batch request | stub on `/v1/tracks/goals` |
| 5 | `test_panel_course.py::test_panel_course_page_with_version[chrome]` | Course preview shown first; version text and page button not waited for | wait for preview, assert version, click Open course page |
| 6 | `test_panel_local_model.py::test_stopped_model_shows_offline_text[chrome]` | Settings tab opens to a home list; model form is on Models page | `_open_settings_tab` waits for home, clicks Models |
| 7 | `test_panel_settings_sections.py::test_sections_and_controls[chrome]` | Settings home is one button per page, then About | expected list replaced with home button list |
| 8 | `test_panel_settings_list.py::test_host_edit_shows_after_reload[chrome]` | Host input on Models page | `_open_models_page` added |
| 9 | `test_panel_local_model.py::test_panel_shows_address_port_model_and_answer[chrome]` | Settings tab cluster (as 6) | as 6 |
| 10 | `test_panel_shell_fixes.py::test_tab_bar_marks_only_the_current_tab_active[chrome]` | Tab order changed by redesign | `TAB_ORDER` matches the panel |
| 11 | `test_panel_local_model.py::test_typed_host_survives_a_redraw[chrome]` | Settings tab cluster (as 6) | as 6 |
| 12 | `test_panel_tabs.py::test_tab_label_gap_to_highlight_edge[chrome]` | Product: tab labels too close to highlight | product item 3 |
| 13 | `test_panel_scan_fixes.py::test_failed_scan_shows_failed_state_and_retry[chrome]` | Strip copy is `Failed`, test expected `Scan failed` | test copy |
| 14 | `test_panel_local_model.py::test_host_with_credentials_is_refused[chrome]` | Settings tab cluster (as 6) | as 6 |
| 15 | `test_panel_settings_sections.py::test_use_engine_on_one_row[chrome]` | Engine select is on Models page | test opens Models page first |
| 16 | `test_panel_shell_fixes.py::test_scan_strip_separates_state_and_chunk[chrome]` | Strip reads `Done · 1 of 1 done` | regex matches `1 of 1 done` |
| 17 | `test_panel_local_model.py::test_failed_job_row_shows_reason[chrome]` | Settings tab cluster (as 6) | as 6 |
| 18 | `test_panel_track_create.py::test_panel_track_create_save_sends_track_and_shows_row[chrome]` | Save also creates the track goal; stub did not answer that POST | stub answers `/v1/tracks/2/goals` and the track POST |
| 19 | `test_quiz_pin.py::test_quiz_pin_shows_and_its_action_requests_mini_quiz[chrome]` | Quiz pin needs two new concepts (as 1) | test data: second concept |
| 20 | `test_shots_proto_overlay.py::test_proto_overlay_shot[chrome-inline-quiz-pin-light]` | Quiz pin needs two new concepts (as 1) | test data: second concept |
| 21 | `test_ui_edges.py::test_no_control_touches_panel_edge[chrome-320]` | Product: Settings overflow at 320 px | product item 4 |
| 22 | `test_scan_quality_flow.py::test_scan_quality_streams_chunk_and_strip[chrome]` | Parallel chunks: float shows chunk 2 or 3; label order | product item 2; test waits for chunk 2 or 3, strip ends at `1 of 3 done` |
| 23 | `test_shots_proto_overlay.py::test_proto_overlay_shot[chrome-inline-quiz-pin-dark]` | Quiz pin needs two new concepts (as 1) | test data: second concept |
| 24 | `test_ui_impl_account.py::test_offline_probe_disables_server_actions_and_shows_the_reason[chrome]` | Scan hint and Generate button selectors changed | `SCAN_REASON_SELECTOR`, `GENERATE_BUTTON_SELECTOR` updated |

Commit "test(browser): format the panel and known gaps browser tests" also carries the test fixes for cases 2, 4, 5, 6, 8, 9, 11, 14 and 17 despite its subject.
