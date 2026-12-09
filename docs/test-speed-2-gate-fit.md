# Test speed 2: gate fit

Stage test-speed-2, task-2. Inventory of every test file by mode, the measured seconds this repo already records, a proposed gate per group, the browser smoke kept in `--merge`, and the baseline `--merge` time and coverage.

This task did not run `check-all.sh --merge` or the full gate. Its numbers come from the last measured runs in `docs/test-speed-report.md` (after the `browser_firefox` / `browser_chrome` split). Re-measure before the gate moves.

## Modes

A file's mode comes from its directory and marks (`tests/conftest.py` tiers, `pyproject.toml` markers):

| Mode | Rule | Runs in |
|---|---|---|
| unit | default: `tests/foundation`, `tests/worker`, `tests/scripts` (not integration), `tests/device`, `tests/reader`, `tests/term`, `tests/support` | `--unit`, `--merge` pytest, full |
| integration | `tests/core` (tier mark), and `pytestmark = pytest.mark.integration` in `tests/scripts` (backup, bench_lesson_check, relocate, restore) | `--merge` pytest, full (excluded by `--unit`) |
| e2e | `tests/e2e` (tier mark); smoke cases (`pytest.mark.smoke`) live in `tests/e2e/test_fixtures.py` | full only: `--merge` pytest runs `-m 'not e2e and not browser'` |
| browser | `tests/browser` (tier mark), plus one `pytest.mark.browser` case in `tests/e2e/test_relay_point_to_point.py` | `browser_firefox` and `browser_chrome` jobs of `--merge` and full; never `--unit` |

Counts (300 files under `tests/`, found by `rglob("test_*.py")`): unit 106, integration 144, e2e 4, e2e with one browser case 1, browser 45.

The counts and the rows below are the gate fit at the time of writing. Rows for test files deleted in client-cloud phase 2 (needs_cloud, cost, policy, provider, scanner guard, vision flag tests) stay as a record; those files no longer exist.

## Measured seconds

Per-file seconds are measured only where the repo already records them. Every other file says `not timed`. Sources: `docs/testing.md` (slowest tests, one `--durations=15` sample), `docs/test-speed-report.md` (after-runs per file).

Per-file seconds are not in any recorded run for the other files. To fill them, run `pytest --durations=0` per directory in its mode. That run is not part of this task.

Per-job seconds of the last measured `--merge` runs (`docs/test-speed-report.md`, after the split, run 1 green, runs 2 and 3 red at `browser_firefox`):

| Job or step | Run 1 (s) | Run 2 (s) | Run 3 (s) |
|---|---|---|---|
| pytest (`-m 'not e2e and not browser'`, coverage) | 182 | 177 | 163 |
| extension (`extension-test` + `madge-circular` + `knip-files`) | 84 + 2 + 0 | 82 + 1 + 1 | 76 + 1 + 0 |
| browser_firefox | 293 | failed, no time | failed, no time |
| browser_chrome | 139 | 138 | 133 |
| editor (`editor-build` + `editor-test`) | 1 + 1 | 0 + 2 | 1 + 1 |
| wall (from qrun log) | 296 | 410 | 338 |

Browser job seconds (`browser_firefox` 293, `browser_chrome` 139) make up the wall. The pytest job is the next longest.

## Proposed gate per group

The gate purposes come from `docs/testing.md`: the task gate runs the unit level plus the task's own tests; `--merge` checks that merged tasks work together, fast enough for each stage; the full gate runs the whole system and the browser tests once per stage.

| Group | Files | Proposed gate | Why |
|---|---|---|---|
| unit | 106 | `--unit` (task gate), `--merge`, full | Pure logic, fast; keeps the task gate useful. |
| integration (database) | 144 | `--merge`, full | Checks merged tasks against the real database; runs in the merge pytest job already. |
| e2e | 4, plus the relay browser case | full only | Main flows; `--merge` pytest already excludes them (`-m 'not e2e and not browser'`). |
| browser (Firefox, Chrome, selenium) | 45 | full only, except the smoke below | Largest job (293 s Firefox). Most browser tests move to the final gate, as the stage rule says. |

Discrepancy to resolve before the gate moves: `docs/test-speed-report.md` says "the other tests/e2e files run in the merge pytest step". `scripts/dev/check-all.sh` (`run_merge_tests`) excludes `e2e` from the merge pytest selection. This table follows the script. The report sentence is not checked here.

## Browser smoke kept in --merge

Keep one browser test in `--merge`: `tests/browser/test_panel_flow.py::test_panel_flow`, run in both engines (`browser_firefox` and `browser_chrome` cases). Every other browser file moves to the full gate.

What it catches: a scan from a lesson page reaches the content script, and the side panel page renders the built extension. It breaks when the extension build, the content script message handler, or the panel boot wiring breaks.

Keeping this one smoke in `--merge` is a proposal. Changing the marker or the `--merge` browser selection is not part of this task.

## Baseline --merge time and coverage

| Measure | Value | Source |
|---|---|---|
| `--merge` wall, median of 3 post-split runs | 338 s (runs: 296, 410, 338) | `docs/test-speed-report.md`, "Measured runs after the split" |
| `--merge` wall, median of 3 pre-split green runs | 376 s (377, 376, 376) | `docs/test-speed-report.md`, "After" |
| Target | under 300 s median | `docs/testing.md` (merge target 5 min) |
| Python coverage (`core`, `worker`) | 97%, 10177 statements, 355 missed | `docs/test-speed-report.md`, "Coverage" |
| Extension coverage after | 93.01% lines (4462 of 4797), 89.92% statements | `docs/test-speed-report.md`, "Coverage" |
| Coverage floor | none enforced | `docs/development.md` |

The post-split runs 2 and 3 failed at `browser_firefox` (`tests/browser/test_scan_quality_flow.py::test_failed_chunk_shows_one_row_then_retry_clears_it[firefox]`), so their walls are full runs, not green runs. The 338 s median is a measure of the current tree, not a green gate.

The merge target is not met. Moving the browser group to the full gate, keeping only the smoke above, is the proposal for that.

## Per-file inventory

Each row: file, mode (rule above), measured seconds or `not timed`.

| File | Mode | Measured seconds |
|---|---|---|
| tests/browser/test_anthropic_direct_spike.py | browser | not timed |
| tests/browser/test_block_menu.py | browser | not timed |
| tests/browser/test_chrome_pinned_id.py | browser | not timed |
| tests/browser/test_exam_mode_recorder.py | browser | not timed |
| tests/browser/test_float_overlay_fixes.py | browser | not timed |
| tests/browser/test_float_real_input.py | browser | not timed |
| tests/browser/test_float_scan_flow.py | browser | not timed |
| tests/browser/test_hover_menu.py | browser | not timed |
| tests/browser/test_image_menu.py | browser | not timed |
| tests/browser/test_list_picker.py | browser | not timed |
| tests/browser/test_loopback_spike.py | browser | not timed |
| tests/browser/test_panel_a11y.py | browser | not timed |
| tests/browser/test_panel_cloud_key.py | browser | not timed |
| tests/browser/test_panel_contrast.py | browser | not timed |
| tests/browser/test_panel_course.py | browser | not timed |
| tests/browser/test_panel_courses_fixes.py | browser | not timed |
| tests/browser/test_panel_error_strip.py | browser | not timed |
| tests/browser/test_panel_exam.py | browser | not timed |
| tests/browser/test_panel_flow.py | browser | not timed |
| tests/browser/test_panel_local_model.py | browser | not timed |
| tests/browser/test_panel_scan_fixes.py | browser | not timed |
| tests/browser/test_panel_scan_quality_dark.py | browser | not timed |
| tests/browser/test_panel_scan_rows.py | browser | not timed |
| tests/browser/test_panel_settings_fixes.py | browser | not timed |
| tests/browser/test_panel_settings_list.py | browser | not timed |
| tests/browser/test_panel_shell_fixes.py | browser | not timed |
| tests/browser/test_panel_track_create.py | browser | not timed |
| tests/browser/test_panel_track_detail.py | browser | not timed |
| tests/browser/test_prod_content.py | browser | not timed |
| tests/browser/test_quiz_pin.py | browser | not timed |
| tests/browser/test_scan_quality_flow.py | browser | not timed |
| tests/browser/test_shots_float.py | browser | not timed |
| tests/browser/test_shots_float_menu.py | browser | not timed |
| tests/browser/test_shots_helper.py | browser | 4.17 after (test-speed-report) |
| tests/browser/test_shots_panel_learn.py | browser | not timed |
| tests/browser/test_shots_panel_scan.py | browser | not timed |
| tests/browser/test_shots_scan_quality.py | browser | not timed |
| tests/browser/test_signed_in_panel.py | browser | not timed |
| tests/browser/test_signin_oidc.py | browser | not timed |
| tests/browser/test_ui_edges.py | browser | not timed |
| tests/browser/test_ui_flow.py | browser | not timed |
| tests/browser/test_ui_impl_account.py | browser | 5.77 after (test-speed-report) |
| tests/browser/test_ui_impl_scan.py | browser | not timed |
| tests/browser/test_ui_layout.py | browser | not timed |
| tests/browser/test_which_one.py | browser | not timed |
| tests/core/test_allocate.py | integration | not timed |
| tests/core/test_api_auth.py | integration | not timed |
| tests/core/test_api_concept_edit.py | integration | not timed |
| tests/core/test_api_concept_lists.py | integration | not timed |
| tests/core/test_api_concepts.py | integration | not timed |
| tests/core/test_api_course_progress.py | integration | 1.02 (testing.md durations) |
| tests/core/test_api_course_regenerate.py | integration | not timed |
| tests/core/test_api_courses.py | integration | not timed |
| tests/core/test_api_events.py | integration | not timed |
| tests/core/test_api_exam_analysis_machine.py | integration | not timed |
| tests/core/test_api_exam_mode.py | integration | not timed |
| tests/core/test_api_exam_mode_analysis.py | integration | not timed |
| tests/core/test_api_exam_mode_proposals.py | integration | not timed |
| tests/core/test_api_exams.py | integration | not timed |
| tests/core/test_api_health.py | integration | not timed |
| tests/core/test_api_import.py | integration | not timed |
| tests/core/test_api_job_document.py | integration | not timed |
| tests/core/test_api_job_usage.py | integration | not timed |
| tests/core/test_api_jobs.py | integration | not timed |
| tests/core/test_api_jokes.py | integration | not timed |
| tests/core/test_api_journal.py | integration | not timed |
| tests/core/test_api_learn_topic_stats.py | integration | not timed |
| tests/core/test_api_lesson_check.py | integration | not timed |
| tests/core/test_api_list_course.py | integration | not timed |
| tests/core/test_api_machine_routes.py | integration | not timed |
| tests/core/test_api_marks.py | integration | not timed |
| tests/core/test_api_modelhost_jobs.py | integration | not timed |
| tests/core/test_api_named_lists.py | integration | not timed |
| tests/core/test_api_needs_cloud.py | integration | not timed |
| tests/core/test_api_oidc_settings.py | integration | not timed |
| tests/core/test_api_plan.py | integration | not timed |
| tests/core/test_api_progress_wire.py | integration | 1.34 (testing.md durations); 1.42 after (test-speed-report) |
| tests/core/test_api_quiz.py | integration | not timed |
| tests/core/test_api_reader.py | integration | not timed |
| tests/core/test_api_review.py | integration | not timed |
| tests/core/test_api_scan_overview.py | integration | not timed |
| tests/core/test_api_scan_pages.py | integration | not timed |
| tests/core/test_api_summary.py | integration | not timed |
| tests/core/test_api_syllabi.py | integration | not timed |
| tests/core/test_api_track_goals.py | integration | not timed |
| tests/core/test_api_tracks.py | integration | not timed |
| tests/core/test_api_usage.py | integration | not timed |
| tests/core/test_commit_before_response.py | integration | not timed |
| tests/core/test_concept_migration.py | integration | not timed |
| tests/core/test_concept_rank.py | integration | not timed |
| tests/core/test_concept_schema.py | integration | not timed |
| tests/core/test_config_learn.py | integration | not timed |
| tests/core/test_conn_scope_guard.py | integration | not timed |
| tests/core/test_core_flow.py | integration | not timed |
| tests/core/test_course_limit_race.py | integration | 1.11 (testing.md durations) |
| tests/core/test_course_rules.py | integration | not timed |
| tests/core/test_course_title_unique.py | integration | not timed |
| tests/core/test_decision_points.py | integration | not timed |
| tests/core/test_delivery.py | integration | not timed |
| tests/core/test_events_store.py | integration | not timed |
| tests/core/test_exam_mode_config.py | integration | not timed |
| tests/core/test_exam_mode_lane.py | integration | not timed |
| tests/core/test_exam_mode_leak.py | integration | not timed |
| tests/core/test_exam_mode_matching.py | integration | not timed |
| tests/core/test_exam_mode_proposals.py | integration | not timed |
| tests/core/test_exam_mode_schema.py | integration | not timed |
| tests/core/test_exam_mode_storage.py | integration | not timed |
| tests/core/test_exam_parse.py | integration | not timed |
| tests/core/test_exam_placement.py | integration | not timed |
| tests/core/test_exam_results_store.py | integration | not timed |
| tests/core/test_goals_store.py | integration | not timed |
| tests/core/test_importer.py | integration | not timed |
| tests/core/test_job_queue.py | integration | not timed |
| tests/core/test_job_runner.py | integration | not timed |
| tests/core/test_joke_cache_schema.py | integration | not timed |
| tests/core/test_jokes_config.py | integration | not timed |
| tests/core/test_jokes_hostile.py | integration | not timed |
| tests/core/test_jokes_isolation.py | integration | not timed |
| tests/core/test_jokes_job.py | integration | not timed |
| tests/core/test_jokes_sanitise.py | integration | not timed |
| tests/core/test_jokes_sources.py | integration | not timed |
| tests/core/test_journal_store.py | integration | not timed |
| tests/core/test_knowledge_store.py | integration | not timed |
| tests/core/test_learn_client.py | integration | not timed |
| tests/core/test_learn_credentials.py | integration | not timed |
| tests/core/test_learn_status_map.py | integration | not timed |
| tests/core/test_lesson_check.py | integration | not timed |
| tests/core/test_lists_store.py | integration | not timed |
| tests/core/test_m23_config.py | integration | not timed |
| tests/core/test_m23_jobs_schema.py | integration | not timed |
| tests/core/test_m26_config.py | integration | not timed |
| tests/core/test_m5_flow.py | integration | not timed |
| tests/core/test_main.py | integration | not timed |
| tests/core/test_mastery_rules.py | integration | not timed |
| tests/core/test_mcp.py | integration | not timed |
| tests/core/test_mcp_gate.py | integration | not timed |
| tests/core/test_mcp_route.py | integration | not timed |
| tests/core/test_migrate_cli.py | integration | not timed |
| tests/core/test_migration_0028.py | integration | not timed |
| tests/core/test_migrations_state.py | integration | not timed |
| tests/core/test_modelhost_kinds.py | integration | not timed |
| tests/core/test_needs_cloud.py | integration | not timed |
| tests/core/test_needs_cloud_models.py | integration | not timed |
| tests/core/test_openapi_export.py | integration | not timed |
| tests/core/test_page_scan_store.py | integration | not timed |
| tests/core/test_plan_service.py | integration | not timed |
| tests/core/test_planning_store.py | integration | not timed |
| tests/core/test_policy_engine.py | integration | not timed |
| tests/core/test_progress_store.py | integration | not timed |
| tests/core/test_provision.py | integration | not timed |
| tests/core/test_quiz_allowlist.py | integration | not timed |
| tests/core/test_quiz_config.py | integration | not timed |
| tests/core/test_quiz_exam_schema.py | integration | not timed |
| tests/core/test_quiz_fetch.py | integration | not timed |
| tests/core/test_quiz_job.py | integration | not timed |
| tests/core/test_quiz_questions.py | integration | not timed |
| tests/core/test_quiz_store.py | integration | not timed |
| tests/core/test_reader_service.py | integration | not timed |
| tests/core/test_relay_routes.py | integration | not timed |
| tests/core/test_relay_service.py | integration | not timed |
| tests/core/test_repo_concept_aliases.py | integration | not timed |
| tests/core/test_repo_concepts.py | integration | not timed |
| tests/core/test_repo_concepts_m19.py | integration | not timed |
| tests/core/test_repo_taxonomy_marks.py | integration | not timed |
| tests/core/test_repo_users.py | integration | not timed |
| tests/core/test_retrieval.py | integration | not timed |
| tests/core/test_retrieval_store.py | integration | not timed |
| tests/core/test_review_tree.py | integration | not timed |
| tests/core/test_rungs.py | integration | not timed |
| tests/core/test_scan_blocks_store.py | integration | not timed |
| tests/core/test_scan_classify.py | integration | not timed |
| tests/core/test_scan_evaluation.py | integration | not timed |
| tests/core/test_scan_extract.py | integration | not timed |
| tests/core/test_scan_reassign.py | integration | not timed |
| tests/core/test_scan_resolve.py | integration | not timed |
| tests/core/test_scan_teachable.py | integration | not timed |
| tests/core/test_scanner.py | integration | not timed |
| tests/core/test_summary_service.py | integration | not timed |
| tests/core/test_syllabus_parser.py | integration | not timed |
| tests/core/test_trainer_publish.py | integration | not timed |
| tests/core/test_trainer_store.py | integration | not timed |
| tests/core/test_triage.py | integration | not timed |
| tests/core/test_usage_store.py | integration | not timed |
| tests/core/test_users_oidc.py | integration | not timed |
| tests/core/test_velocity.py | integration | not timed |
| tests/device/test_device_cli.py | unit | not timed |
| tests/device/test_device_hooks.py | unit | not timed |
| tests/device/test_device_postcommit.py | unit | not timed |
| tests/device/test_device_precommit.py | unit | not timed |
| tests/device/test_device_queue.py | unit | not timed |
| tests/e2e/test_driver.py | e2e | not timed |
| tests/e2e/test_fixtures.py | e2e | 1.11 (testing.md durations) |
| tests/e2e/test_lesson_round_trip.py | e2e | 1.14 (testing.md durations); 3.10 file after (test-speed-report) |
| tests/e2e/test_relay_cloud.py | e2e | not timed |
| tests/e2e/test_relay_point_to_point.py | e2e + browser (one case) | not timed |
| tests/foundation/test_auth_oidc.py | unit | not timed |
| tests/foundation/test_check_all_reports.py | unit | not timed |
| tests/foundation/test_config.py | unit | not timed |
| tests/foundation/test_conftest_tiers.py | unit | 7.52 + 2.49 (call, testing.md durations); 4.67 after (test-speed-report) |
| tests/foundation/test_core_config_keys.py | unit | not timed |
| tests/foundation/test_docs.py | unit | not timed |
| tests/foundation/test_extension_scaffold.py | unit | not timed |
| tests/foundation/test_gates.py | unit | not timed |
| tests/foundation/test_js_audit_baselines.py | unit | not timed |
| tests/foundation/test_modelhost_config.py | unit | not timed |
| tests/foundation/test_package.py | unit | not timed |
| tests/foundation/test_public_wording.py | unit | not timed |
| tests/foundation/test_readme_links.py | unit | not timed |
| tests/foundation/test_script_modes.py | unit | not timed |
| tests/foundation/test_security_md.py | unit | not timed |
| tests/reader/test_config.py | unit | not timed |
| tests/reader/test_extract.py | unit | not timed |
| tests/reader/test_import_boundary.py | unit | not timed |
| tests/reader/test_sandbox.py | unit | 1.00 (testing.md durations) |
| tests/reader/test_spool.py | unit | not timed |
| tests/scripts/test_audit_score.py | unit | not timed |
| tests/scripts/test_backup.py | integration | not timed |
| tests/scripts/test_bench_lesson_check.py | integration | not timed |
| tests/scripts/test_bench_scoring.py | unit | not timed |
| tests/scripts/test_caddyfile_rules.py | unit | not timed |
| tests/scripts/test_cert_units.py | unit | not timed |
| tests/scripts/test_check_all_browser.py | unit | 0.13 after (test-speed-report) |
| tests/scripts/test_check_all_setup.py | unit | not timed |
| tests/scripts/test_check_bundle.py | unit | not timed |
| tests/scripts/test_check_image_rules.py | unit | not timed |
| tests/scripts/test_compose_cloud_key.py | unit | not timed |
| tests/scripts/test_compose_pins.py | unit | not timed |
| tests/scripts/test_deploy_web.py | unit | not timed |
| tests/scripts/test_gate_python_pin.py | unit | not timed |
| tests/scripts/test_gitleaksignore.py | unit | not timed |
| tests/scripts/test_host_config_keys.py | unit | not timed |
| tests/scripts/test_image_pinned_rule.py | unit | not timed |
| tests/scripts/test_install_auto_deploy.py | unit | not timed |
| tests/scripts/test_install_browsers.py | unit | not timed |
| tests/scripts/test_license.py | unit | not timed |
| tests/scripts/test_local_audit.py | unit | not timed |
| tests/scripts/test_make_release_zip.py | unit | not timed |
| tests/scripts/test_mode_coverage.py | unit | not timed |
| tests/scripts/test_provision_vm.py | unit | not timed |
| tests/scripts/test_reader_probe.py | unit | not timed |
| tests/scripts/test_release_workflow.py | unit | not timed |
| tests/scripts/test_relocate.py | integration | 1.03 (testing.md durations) |
| tests/scripts/test_restore.py | integration | 1.49 + 1.03 (testing.md durations) |
| tests/scripts/test_ship.py | unit | not timed |
| tests/scripts/test_shots_report.py | unit | not timed |
| tests/scripts/test_smoke_cli.py | unit | not timed |
| tests/scripts/test_smoke_core.py | unit | not timed |
| tests/scripts/test_smoke_local.py | unit | not timed |
| tests/scripts/test_validate_stack.py | unit | not timed |
| tests/scripts/test_version_consistency.py | unit | not timed |
| tests/scripts/test_workflow_pins.py | unit | not timed |
| tests/scripts/test_workflow_triggers.py | unit | not timed |
| tests/support/test_fake_idp.py | unit | not timed |
| tests/term/test_term_cli.py | unit | not timed |
| tests/term/test_term_client.py | unit | not timed |
| tests/term/test_term_mask.py | unit | not timed |
| tests/term/test_term_session.py | unit | not timed |
| tests/term/test_term_spool.py | unit | not timed |
| tests/worker/test_core_client.py | unit | not timed |
| tests/worker/test_core_client_oidc.py | unit | not timed |
| tests/worker/test_core_client_relay.py | unit | not timed |
| tests/worker/test_core_client_relay_presence.py | unit | not timed |
| tests/worker/test_cost.py | unit | not timed |
| tests/worker/test_cost_unpriced.py | unit | not timed |
| tests/worker/test_fake_core.py | unit | not timed |
| tests/worker/test_fake_model.py | unit | not timed |
| tests/worker/test_handler_exam_mode_analyse.py | unit | not timed |
| tests/worker/test_handler_quiz.py | unit | not timed |
| tests/worker/test_handler_reader_extract.py | unit | not timed |
| tests/worker/test_handler_scan_classify.py | unit | not timed |
| tests/worker/test_handler_scan_extract.py | unit | not timed |
| tests/worker/test_handler_summary.py | unit | not timed |
| tests/worker/test_handler_syllabus.py | unit | not timed |
| tests/worker/test_handlers.py | unit | not timed |
| tests/worker/test_handlers_modelhost.py | unit | not timed |
| tests/worker/test_loop.py | unit | 1.50 call + 1.00 teardown (testing.md durations) |
| tests/worker/test_loop_cloud.py | unit | not timed |
| tests/worker/test_loop_modelhost.py | unit | not timed |
| tests/worker/test_model.py | unit | not timed |
| tests/worker/test_modelhost_capabilities.py | unit | not timed |
| tests/worker/test_modelhost_ctl.py | unit | 1.00 (testing.md durations) |
| tests/worker/test_modelhost_schedule.py | unit | not timed |
| tests/worker/test_models_resolve.py | unit | not timed |
| tests/worker/test_policy.py | unit | not timed |
| tests/worker/test_provider_addon_cloud.py | unit | not timed |
| tests/worker/test_provider_openai.py | unit | not timed |
| tests/worker/test_provider_relay.py | unit | not timed |
| tests/worker/test_providers.py | unit | 1.01 (testing.md durations) |
| tests/worker/test_providers_scheduled.py | unit | not timed |
| tests/worker/test_providers_temperature.py | unit | not timed |
| tests/worker/test_providers_vision.py | unit | not timed |
| tests/worker/test_reader_spool.py | unit | not timed |
| tests/worker/test_router.py | unit | not timed |
| tests/worker/test_router_vision.py | unit | not timed |
| tests/worker/test_scanner_guard.py | unit | not timed |
| tests/worker/test_task_classes_parity.py | unit | not timed |
| tests/worker/test_token_leak.py | unit | not timed |
| tests/worker/test_user_context.py | unit | not timed |
| tests/worker/test_vision_flag.py | unit | not timed |
| tests/worker/test_worker_machine_routes.py | unit | not timed |
