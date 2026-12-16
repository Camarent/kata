# Failing Chrome browser tier, before the red fix

Stage `browser-tier/phases/01-red-fix`, task-1, run on the stage branch as it stood before any red-fix task.

## Run

- Build first: `npm --prefix extension run build` (both browsers built, exit 0).
- Selection: `-m "browser and chrome"` on `tests/browser`, 330 cases collected (350 deselected).
- Run in three per-file-group chunks, each under 540 s, with `-n auto`:
  - `tests/browser/test_[a-h]*.py`: 29 cases, 1 failed, 28 passed, 16.74 s.
  - `tests/browser/test_[i-p]*.py`: 64 cases, 17 failed, 47 passed, 41.25 s.
  - `tests/browser/test_[q-z]*.py`: 237 cases, 6 failed, 231 passed, 81.00 s.
- Before totals: 330 cases, 24 failed, 306 passed. Run time of the three chunks: about 139 s wall (16.74 + 41.25 + 81.00 s).
- Re-run of the 24 failing cases, serial, same selection: 24 failed again. None is flaky in this run.

## Failing cases

Error is the first assertion or exception line. Cause class is suspected from the error and the failing helper; it is not yet confirmed by a fix. Each red-fix task (task-3 to task-7) confirms or corrects its own cases.

Cause classes: `selector/text` = changed selector or text from the scan-ui-fix redesign; `product` = real product bug; `race` = test race.

| # | Case | Error | Suspected cause class |
|---|------|-------|-----------------------|
| 1 | `test_float_overlay_fixes.py::test_quiz_pin_does_not_cover_page_text[chrome]` | TimeoutException in selenium `WebDriverWait.until` | race or `product` (quiz pin overlay), unverified |
| 2 | `test_panel_header.py::test_header_compact_one_status[chrome]` | `appNameFontSize` -1 is not >= `bodyFontSize` 15 | `selector/text` (header markup), unverified |
| 3 | `test_panel_scan_fixes.py::test_row_label_clear_of_actions_at_390px[chrome]` | `labelWidth` 23.6 below `MIN_LABEL_WIDTH_PX` at 390 px | `product` (scan row layout) |
| 4 | `test_known_gaps_e2e.py::test_tracks_show_goal_data[chrome]` | TimeoutException in `_waiter` | `selector/text` (tracks goal text), unverified |
| 5 | `test_panel_course.py::test_panel_course_page_with_version[chrome]` | TimeoutException in `WebDriverWait.until` | `selector/text` (course page version text), unverified |
| 6 | `test_panel_local_model.py::test_stopped_model_shows_offline_text[chrome]` | TimeoutException in `_open_settings_tab` | `selector/text` (settings tab selector) |
| 7 | `test_panel_settings_sections.py::test_sections_and_controls[chrome]` | sections `{'About': []}` differ from `EXPECTED_SECTIONS` | `selector/text` (settings sections from redesign) |
| 8 | `test_panel_settings_list.py::test_host_edit_shows_after_reload[chrome]` | NoSuchElement `.local-model-host-input` | `selector/text` (host input selector) |
| 9 | `test_panel_local_model.py::test_panel_shows_address_port_model_and_answer[chrome]` | TimeoutException in `_open_settings_tab` | `selector/text` (settings tab selector) |
| 10 | `test_panel_shell_fixes.py::test_tab_bar_marks_only_the_current_tab_active[chrome]` | active tab list does not equal `[courses]` | `product` or `selector/text` (tab active state), unverified |
| 11 | `test_panel_local_model.py::test_typed_host_survives_a_redraw[chrome]` | TimeoutException in `_open_settings_tab` | `selector/text` (settings tab selector) |
| 12 | `test_panel_tabs.py::test_tab_label_gap_to_highlight_edge[chrome]` | tab label gap left 3.75 / right 3.73 px too close to highlight edge | `selector/text` (tab geometry from redesign), unverified |
| 13 | `test_panel_scan_fixes.py::test_failed_scan_shows_failed_state_and_retry[chrome]` | TimeoutException in `WebDriverWait.until` | `selector/text` (failed scan state), unverified |
| 14 | `test_panel_local_model.py::test_host_with_credentials_is_refused[chrome]` | TimeoutException in `_open_settings_tab` | `selector/text` (settings tab selector) |
| 15 | `test_panel_settings_sections.py::test_use_engine_on_one_row[chrome]` | TimeoutException in `WebDriverWait.until` | `selector/text` (engine row), unverified |
| 16 | `test_panel_shell_fixes.py::test_scan_strip_separates_state_and_chunk[chrome]` | text `Done · 1 of 1 done` has no `chunk 1 of 1` | `selector/text` (scan strip wording from scan-ui-fix redesign) |
| 17 | `test_panel_local_model.py::test_failed_job_row_shows_reason[chrome]` | TimeoutException in `_open_settings_tab` | `selector/text` (settings tab selector) |
| 18 | `test_panel_track_create.py::test_panel_track_create_save_sends_track_and_shows_row[chrome]` | TimeoutException in `WebDriverWait.until` | `selector/text` (track create row), unverified |
| 19 | `test_quiz_pin.py::test_quiz_pin_shows_and_its_action_requests_mini_quiz[chrome]` | TimeoutException in `WebDriverWait.until` | `selector/text` or `race` (quiz pin), unverified |
| 20 | `test_shots_proto_overlay.py::test_proto_overlay_shot[chrome-inline-quiz-pin-light]` | TimeoutException in `_inline_quiz_pin` | `selector/text` or `race` (quiz pin), unverified |
| 21 | `test_ui_edges.py::test_no_control_touches_panel_edge[chrome-320]` | Settings `wa-button` right edge 333 px in a 320 px panel; sideways scroll | `product` (control overflow at 320 px) |
| 22 | `test_scan_quality_flow.py::test_scan_quality_streams_chunk_and_strip[chrome]` | TimeoutException in `waits.wait_until` | `race` or `selector/text` (scan chunk strip), unverified |
| 23 | `test_shots_proto_overlay.py::test_proto_overlay_shot[chrome-inline-quiz-pin-dark]` | TimeoutException in `_inline_quiz_pin` | `selector/text` or `race` (quiz pin), unverified |
| 24 | `test_ui_impl_account.py::test_offline_probe_disables_server_actions_and_shows_the_reason[chrome]` | TimeoutException in `waits.wait_until` | `selector/text` or `race` (offline probe), unverified |

## Summary by cause class (suspected)

- Settings-tab cluster: cases 6, 9, 11, 14 and 17 all time out in `_open_settings_tab`. One shared cause to confirm first.
- Quiz pin cluster: cases 1, 19, 20 and 23 time out in quiz pin waits. Confirm with a repeat run whether it is a race or a selector change.
- Product candidates, to confirm: case 3 (scan row label width at 390 px) and case 21 (control overflow at 320 px).
- Case 10 (active tab) and case 16 (scan strip text) are left unclassified until their red-fix task reads the code.
