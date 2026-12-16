# Firefox browser tier: failing cases

Run: `-m 'browser and firefox'` over `tests/browser`, after `npm --prefix extension run build`. Run in five per-file-group chunks, each under the 540 s command limit. Chunks 1 and 2 ran serially; chunks 3 to 5 ran with `-n 4`.

Result: 329 cases selected, 305 passed, 24 failed, 0 skipped.

Run time (pytest wall time of the five chunks): 166.57 s, 279.68 s, 122.38 s, 94.05 s and 61.91 s, total 724.59 s (about 12 min). The extension build is not included.

Known skips: none. No firefox case skipped in this run, so no skip is separated out.

Cause class is the error type seen in the test output. The root cause of each group is not diagnosed here.

## Failures

Timeout: a selenium `TimeoutException` while waiting for a selector or text to appear. Cause class: UI element not rendered or selector not found within the wait.

Assertion (layout): a size or position assertion failed. Cause class: layout measurement off.

Assertion (content): a text or list assertion failed. Cause class: wrong rendered content.

Missing element: a selenium `NoSuchElementException`. Cause class: element absent.

| Case | Error | Cause class |
| --- | --- | --- |
| `test_float_overlay_fixes.py::test_quiz_pin_does_not_cover_page_text` | Timeout waiting for quiz pin selector | Timeout |
| `test_known_gaps_e2e.py::test_tracks_show_goal_data` | Timeout waiting for `section.track-detail p.too-slow` | Timeout |
| `test_panel_course.py::test_panel_course_page_with_version` | Timeout | Timeout |
| `test_panel_header.py::test_header_compact_one_status` | `appNameFontSize` -1, font size assertion | Layout measurement |
| `test_panel_local_model.py::test_panel_shows_address_port_model_and_answer` | Timeout | Timeout |
| `test_panel_local_model.py::test_stopped_model_shows_offline_text` | Timeout | Timeout |
| `test_panel_local_model.py::test_host_with_credentials_is_refused` | Timeout | Timeout |
| `test_panel_local_model.py::test_typed_host_survives_a_redraw` | Timeout | Timeout |
| `test_panel_local_model.py::test_failed_job_row_shows_reason` | Timeout | Timeout |
| `test_panel_scan_fixes.py::test_row_label_clear_of_actions_at_390px` | `labelRight` 18.8 vs row bound, `assert 174 <= 168` | Layout measurement |
| `test_panel_scan_fixes.py::test_failed_scan_shows_failed_state_and_retry` | Timeout | Timeout |
| `test_panel_settings_list.py::test_host_edit_shows_after_reload` | `NoSuchElementException`: `.local-model-host-input` | Missing element |
| `test_panel_settings_sections.py::test_sections_and_controls` | Section list `{'About': []}` vs expected sections | Content |
| `test_panel_settings_sections.py::test_use_engine_on_one_row` | Timeout | Timeout |
| `test_panel_shell_fixes.py::test_tab_bar_marks_only_the_current_tab_active` | Assertion on `courses` tab state | Content |
| `test_panel_shell_fixes.py::test_scan_strip_separates_state_and_chunk` | Regex assertion failed on `Done · 1 of 1 done` | Content |
| `test_panel_tabs.py::test_tab_label_gap_to_highlight_edge` | Gap `left` 3.75 / `right` 3.75 vs highlight edge | Layout measurement |
| `test_panel_track_create.py::test_panel_track_create_save_sends_track_and_shows_row` | Timeout | Timeout |
| `test_quiz_pin.py::test_quiz_pin_shows_and_its_action_requests_mini_quiz` | Timeout | Timeout |
| `test_scan_quality_flow.py::test_scan_quality_streams_chunk_and_strip` | Timeout | Timeout |
| `test_shots_proto_overlay.py::test_proto_overlay_shot[firefox-inline-quiz-pin-dark]` | Timeout | Timeout |
| `test_shots_proto_overlay.py::test_proto_overlay_shot[firefox-inline-quiz-pin-light]` | Timeout | Timeout |
| `test_ui_edges.py::test_no_control_touches_panel_edge[firefox-320]` | Settings button right edge 333 px in a 320 px panel, sideways scroll | Layout measurement |
| `test_ui_impl_account.py::test_offline_probe_disables_server_actions_and_shows_the_reason` | Timeout | Timeout |

## Notes

Failing cases cluster in the panel local-model and settings areas, the quiz pin overlay and the layout checks at 320 and 390 px. The cluster is recorded here; no fix is made in this task.
