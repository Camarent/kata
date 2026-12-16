# Browser tier, Firefox: phase 1 closing record

Stage `browser-tier/phases/01-red-fix`. Chrome detail and the product bug list are in the Chrome record (`docs/browser-tier-failures.md`); the Firefox causes match it case for case.

## Result

| Run | Before | After |
|---|---|---|
| Firefox, `-m "browser and firefox"`, `tests/browser` | 329 cases: 24 failed, 305 passed, 0 skipped | 329 cases: 0 failed, 329 passed, 0 skipped |
| Run time | 724.59 s over five chunks (166.57, 279.68, 122.38, 94.05, 61.91 s; chunks 3 to 5 with `-n 4`) | a-d 6.55 s, e-h 28.38 s, i-p 54.57 s, q-s 205 s (`-n 4`, 190 passed), t-z 61 s (`-n 4`, 47 passed) |

The after run used other chunk globs (a-d, e-h, i-p, q-s, t-z), so the time totals are not comparable. The q-s chunk runs past 540 s when run serially, so it was timed with `-n 4`. The before error column is in the Chrome record; this file lists causes only.

## Firefox-only result after the red fix

The red fix (tasks 3 to 7) left two Firefox failures that were not in the before list: `test_panel_screens_layout.py::test_header_buttons_share_one_row_at_390[firefox-light]` and `[firefox-dark]`. Header tops were 60 and 148, so the Settings button wrapped to a second row.

Cause: test harness. After `set_window_size`, the Firefox viewport stayed 192 px wide, not 390 px, so the one-row check ran at the wrong width. Fix: the test sets the viewport to 390 px in `set_viewport` (commit "test(browser): size the Firefox viewport to 390px in the header one-row test"). The header rule is unchanged: the chip change in `HEADER_CSS` (commit "fix(extension): drop min-width 0 from header chip so the 36px control rule holds") stays.

## Failing cases and their fix (the 24 before cases)

Cause and fix as in the Chrome record, same numbers there.

| Case | Cause | Fix |
|---|---|---|
| `test_float_overlay_fixes.py::test_quiz_pin_does_not_cover_page_text` | Quiz pin needs two new concepts | test data: second concept |
| `test_known_gaps_e2e.py::test_tracks_show_goal_data` | Batch goals endpoint | stub on `/v1/tracks/goals` |
| `test_panel_course.py::test_panel_course_page_with_version` | Preview and version text not waited for | wait, assert, click Open course page |
| `test_panel_header.py::test_header_compact_one_status` | No app name in header | count of app name is 0 |
| `test_panel_local_model.py::test_panel_shows_address_port_model_and_answer` | Settings tab opens home list | `_open_settings_tab` clicks Models |
| `test_panel_local_model.py::test_stopped_model_shows_offline_text` | Same | Same |
| `test_panel_local_model.py::test_host_with_credentials_is_refused` | Same | Same |
| `test_panel_local_model.py::test_typed_host_survives_a_redraw` | Same | Same |
| `test_panel_local_model.py::test_failed_job_row_shows_reason` | Same | Same |
| `test_panel_scan_fixes.py::test_row_label_clear_of_actions_at_390px` | Product: scan row label squeezed | product: `SCAN_ROWS_CSS` wraps row |
| `test_panel_scan_fixes.py::test_failed_scan_shows_failed_state_and_retry` | Copy `Failed`, not `Scan failed` | test copy |
| `test_panel_settings_list.py::test_host_edit_shows_after_reload` | Host input on Models page | `_open_models_page` |
| `test_panel_settings_sections.py::test_sections_and_controls` | Settings home redesign | expected home button list |
| `test_panel_settings_sections.py::test_use_engine_on_one_row` | Engine on Models page | opens Models page first |
| `test_panel_shell_fixes.py::test_tab_bar_marks_only_the_current_tab_active` | Tab order changed | `TAB_ORDER` |
| `test_panel_shell_fixes.py::test_scan_strip_separates_state_and_chunk` | Strip wording | regex `1 of 1 done` |
| `test_panel_tabs.py::test_tab_label_gap_to_highlight_edge` | Product: tab label gap 3.75 px | product: xs tab font, padding `--space-2` |
| `test_panel_track_create.py::test_panel_track_create_save_sends_track_and_shows_row` | Goal POST not answered by stub | stub answers goal POST |
| `test_quiz_pin.py::test_quiz_pin_shows_and_its_action_requests_mini_quiz` | Quiz pin needs two new concepts | test data: second concept |
| `test_scan_quality_flow.py::test_scan_quality_streams_chunk_and_strip` | Product: chunk label moved back with parallel chunks; test waited for chunk 2 | product: `createProgress` keeps latest started chunk; test waits for chunk 2 or 3 |
| `test_shots_proto_overlay.py::test_proto_overlay_shot[firefox-inline-quiz-pin-dark]` | Quiz pin needs two new concepts | test data: second concept |
| `test_shots_proto_overlay.py::test_proto_overlay_shot[firefox-inline-quiz-pin-light]` | Quiz pin needs two new concepts | test data: second concept |
| `test_ui_edges.py::test_no_control_touches_panel_edge[firefox-320]` | Product: Settings overflow at 320 px | product: `.panel-head` wraps below 360 px |
| `test_ui_impl_account.py::test_offline_probe_disables_server_actions_and_shows_the_reason` | Selectors changed | `SCAN_REASON_SELECTOR`, `GENERATE_BUTTON_SELECTOR` |

## Skipped and open

- Firefox q-s chunk: timed only with `-n 4` (205 s); serial run exceeds the 540 s run limit.
- No repeat under load in this record.
