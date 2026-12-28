# Core tests test_m to test_z: decisions

One line per file: `path | keep or drop or merge | the test that still covers the behaviour`.
Rule: a test goes only when it pins removed behaviour (syllabus import, plan triage, concept definition edit, scan-written aliases), duplicates another test, or only tests a mock. Deleted test functions are named on their file line; the file stays because the rest of it is current.

tests/core/test_repo_taxonomy_marks.py | keep | itself: taxonomy marks in the repo layer
tests/core/test_policy_engine.py | keep | itself: policy engine decisions
tests/core/test_mastery_rules.py | keep | itself: mastery rules
tests/core/test_migrations_state.py | keep | itself: migration state table and ordering
tests/core/test_migrate_cli.py | keep | itself: migrate command line
tests/core/test_page_scan_store.py | keep | itself: page scan store
tests/core/test_scan_teachable.py | keep | itself: scan teachable concept rules
tests/core/test_rungs.py | keep | itself: rung ladder rules
tests/core/test_m23_jobs_schema.py | keep | itself: migration 0023 jobs schema
tests/core/test_reader_service.py | keep | itself: reader service
tests/core/test_summary_service.py | keep | itself: summary service
tests/core/test_repo_users.py | keep | itself: user repo functions
tests/core/test_trainer_store.py | keep | itself: trainer store
tests/core/test_mcp_route.py | keep | itself: MCP route
tests/core/test_migration_0028.py | keep | itself: migration 0028 drops the listed legacy tables (migration still runs, schema is live)
tests/core/test_main.py | keep | itself: core entry point
tests/core/test_users_oidc.py | keep | itself: OIDC user lookup
tests/core/test_progress_store.py | keep | itself: progress store
tests/core/test_mcp.py | keep | itself: MCP tool handling
tests/core/test_mcp_gate.py | keep | itself: MCP gate checks
tests/core/test_retrieval_store.py | keep | itself: retrieval store
tests/core/test_quiz_store.py | keep | itself: quiz store
tests/core/test_repo_concepts_m19.py | keep | itself: concept definition set on own concept (set_concept_definition is still called by scan resolve)
tests/core/test_repo_concepts.py | keep | itself: concept repo functions
tests/core/test_review_tree.py | keep | itself: review tree
tests/core/test_quiz_exam_schema.py | keep | itself: quiz exam schema
tests/core/test_repo_concept_aliases.py | keep | itself: alias lookup by case-insensitive name and list of shared and own aliases
tests/core/test_velocity.py | keep | itself: velocity measure
tests/core/test_scan_evaluation.py | keep | itself: scan evaluation
tests/core/test_modelhost_kinds.py | keep | itself: modelhost job kinds
tests/core/test_quiz_allowlist.py | keep | itself: quiz source allowlist
tests/core/test_trainer_publish.py | keep | itself: trainer publish
tests/core/test_scan_classify.py | keep | itself: scan classify
tests/core/test_scan_blocks_store.py | keep | itself: scan blocks store
tests/core/test_usage_store.py | keep | itself: usage store
tests/core/test_quiz_fetch.py | keep | itself: quiz source fetch
tests/core/test_m26_config.py | keep | itself: migration 0026 config keys
tests/core/test_relay_service.py | keep | itself: relay service
tests/core/test_scanner.py | keep | itself: scanner
tests/core/test_quiz_config.py | keep | itself: [quiz] config keys
tests/core/test_m23_config.py | keep | itself: migration 0023 config keys
tests/core/test_relay_contract.py | keep | itself: relay contract
tests/core/test_relay_neutral_samples.py | keep | itself: relay neutral samples
tests/core/test_trainer_unpublish.py | keep | itself: trainer unpublish
tests/core/test_scan_alias_config.py | keep | itself: [scan] alias_merge_threshold default, env override and float type (the key is still read by scan extract)
tests/core/test_scan_auto_merge.py | keep | itself: scan auto merge
tests/core/test_repo_concept_merges.py | keep | itself: concept merge in the repo layer
tests/core/test_migration_0032.py | keep | itself: migration 0032
tests/core/test_quiz_questions.py | keep | itself: quiz questions
tests/core/test_quiz_tier_fallback.py | keep | itself: quiz tier fallback
tests/core/test_quiz_sources_storage.py | keep | itself: quiz source storage and statuses
tests/core/test_quiz_job.py | keep | itself: quiz job
tests/core/test_quiz_questions_fence.py | keep | itself: quiz questions fence
tests/core/test_scan_reassign.py | keep | itself: scan reassign
tests/core/test_scan_resolve.py | keep | itself: scan resolve (definition set on new concept, not overwritten)
tests/core/test_scan_extract.py | keep | itself: scan extract (canonical definition taken on merge)
tests/core/test_source_read_hook.py | keep | itself: source read hook
tests/core/test_source_read_lease.py | keep | itself: source read lease
tests/core/test_openapi_markdown.py | keep | itself: OpenAPI route table and guide region
tests/core/test_openapi_typescript.py | keep | itself: OpenAPI TypeScript types
tests/core/test_relay_routes.py | keep | itself: relay routes
tests/core/test_relay_route_chain.py | keep | itself: relay route chain
tests/core/test_migrate_rollback.py | keep | itself: migrate rollback
tests/core/test_quiz_sources_cap.py | keep | itself: quiz source cap
tests/core/test_quiz_job_kinds_leftovers.py | keep | itself: quiz job kinds
tests/core/test_quiz_context.py | keep | itself: quiz context
tests/core/test_study_quiz_api.py | keep | itself: study quiz API
tests/core/test_study_cold_tests.py | keep | itself: study cold tests
tests/core/test_study_api.py | keep | itself: study API
tests/core/test_study_assistant.py | keep | itself: study assistant
tests/core/test_study_daily.py | keep | itself: study daily plan
tests/core/test_study_asks.py | keep | itself: study asks
tests/core/test_study_misconceptions.py | keep | itself: study misconceptions
tests/core/test_study_assistant_reply.py | keep | itself: study assistant reply
tests/core/test_study_lines.py | keep | itself: study lines
tests/core/test_study_connections.py | keep | itself: study connections
tests/core/test_study_calibration.py | keep | itself: study calibration
tests/core/test_study_goals.py | keep | itself: study goals
tests/core/test_study_questions.py | keep | itself: study questions
tests/core/test_study_explain_back.py | keep | itself: study explain back
tests/core/test_study_grading.py | keep | itself: study grading
tests/core/test_study_daily_route.py | keep | itself: study daily route
tests/core/test_study_transcripts.py | keep | itself: study transcripts
tests/core/test_study_reports.py | keep | itself: study reports
tests/core/test_study_session.py | keep | itself: study session
tests/core/test_study_scheduler.py | keep | itself: study scheduler; replay kept with reason: it defines the stored point state that tests/core/test_study_store.py checks against, and docs/decisions.md names it
tests/core/test_study_settings.py | keep | itself: study settings
tests/core/test_study_route_model.py | keep | itself: study route model
tests/core/test_study_store.py | keep | itself: study store
tests/core/test_worker_scan_match.py | keep | itself: worker scan match
tests/core/test_scan_graph_hook.py | remove | the scan graph hook and its module are gone; its storage claims are pinned in tests/core/test_scan_extract_rows.py
tests/core/test_match_routes.py | keep | itself: match routes
tests/core/test_retrieval.py | keep | itself: retrieval
tests/core/test_study_project_check.py | keep | itself: study project check
tests/core/test_study_concept_names.py | keep | itself: study concept names
tests/core/test_match_eval.py | keep | itself: match evaluation
tests/core/test_migration_0036.py | keep | itself: migration 0036
tests/core/test_migration_0038.py | keep | itself: migration 0038 drops the planning budget (live migration)
tests/core/test_openapi_export.py | keep | itself: generated OpenAPI files match the committed ones
tests/core/test_provision.py | keep | itself: provisioning of the schema tables
tests/core/test_study_schema.py | keep | itself: study schema
tests/core/test_study_goals_schema.py | keep | itself: study goals schema
tests/core/test_openapi_meta.py | keep | itself: OpenAPI metadata
tests/core/test_migration_0037.py | keep | itself: migration 0037 new columns, match questions table and defaults (kg_aliases migration rows)
tests/core/test_m5_flow.py | keep | itself: milestone 5 flow
