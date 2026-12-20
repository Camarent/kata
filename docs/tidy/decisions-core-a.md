# Core tests test_a to test_l: decisions

One line per file: `path | keep or drop or merge | the test that still covers the behaviour`.
Rule: a test goes only when it pins removed behaviour (syllabus import, plan triage, concept definition edit, scan-written aliases), duplicates another test, or only tests a mock. Deleted test functions are named on their file line; the file stays because the rest of it is current.

tests/core/test_importer.py | keep | itself: skill list parse and import (the skill list importer is live)
tests/core/test_conn_scope_guard.py | keep | itself: guard that routes using get_conn are function scoped
tests/core/test_delivery.py | keep | itself: message queue enqueue, deliver once, isolation
tests/core/test_course_rules.py | keep | itself: pure gap selection rules, no database
tests/core/test_course_title_unique.py | keep | itself: course titles unique per user after normalisation
tests/core/test_exam_results_store.py | keep | itself: exam results store (migration 0022)
tests/core/test_exam_placement.py | keep | itself: placement from a confirmed exam result
tests/core/test_exam_parse.py | keep | itself: exam result payload parser and its reject rules
tests/core/test_jokes_sanitise.py | keep | itself: joke sanitiser rules; test_jokes_hostile covers the fetch refusals, not the same rules
tests/core/test_jokes_sources.py | keep | itself: the two listed joke APIs, https only
tests/core/test_concept_schema.py | keep | itself: migration 0015 concept columns and the ignore table (the migration still runs, so its schema is live)
tests/core/test_jokes_config.py | keep | itself: [jokes] keys in the example and host config
tests/core/test_api_jokes.py | keep | itself: GET /jokes/next and GET /jokes/sources
tests/core/test_api_machine_routes.py | keep | itself: machine client credentials on worker routes
tests/core/test_course_limit_race.py | keep | itself: concurrent course creates keep the limit and the title
tests/core/test_jokes_isolation.py | keep | itself: joke text never reaches a job or prompt (AST scan)
tests/core/test_commit_before_response.py | keep | itself: mutating request commits before the response
tests/core/test_api_auth.py | keep | itself: OIDC bearer auth, current user; test_enrol_route_is_gone dropped (pinned the removed /auth/enrol route; no behaviour left, sign-in is covered by the rest of this file)
tests/core/test_api_concept_lists.py | keep | itself: concept list sort, ignored and private concepts, block state
tests/core/test_api_events.py | keep | itself: POST /v1/events ingest and GET /v1/messages (test_events_store covers the envelope rules)
tests/core/test_api_modelhost_jobs.py | keep | itself: modelhost job kinds, payload check and user isolation
tests/core/test_api_journal.py | keep | itself: GET /v1/journal paging per user
tests/core/test_api_lesson_check.py | keep | itself: per-concept lesson check state, visibility and input checks
tests/core/test_api_list_course.py | keep | itself: course from a named list (test_api_courses covers the course routes in general)
tests/core/test_api_marks.py | keep | itself: topic marks visibility, ownership, status checks
tests/core/test_api_scan_overview.py | keep | itself: scan overview with the caller's mark state and counts
tests/core/test_api_review.py | keep | itself: review area and topic tree, filtered concept list
tests/core/test_api_named_lists.py | keep | itself: named concept lists create, rename, delete, add and remove
tests/core/test_exam_mode_matching.py | keep | itself: exam mode analysis reply validation and read-only matching
tests/core/test_exam_mode_storage.py | keep | itself: exam mode storage functions (migration 0025)
tests/core/test_exam_mode_schema.py | keep | itself: exam mode tables and constraints (migration 0025)
tests/core/test_concept_rank.py | keep | itself: concept relevance over active tracks and block state
tests/core/test_concept_migration.py | keep | itself: migration 0016 topic aliases copied to concepts (the migration still runs)
tests/core/test_journal_store.py | keep | itself: journal store write, paged read, user isolation
tests/core/test_jokes_hostile.py | keep | itself: hostile joke sources raise JokeFetchError and never echo input
tests/core/test_lists_store.py | keep | itself: named list store functions, duplicates, idempotent adds
tests/core/test_lesson_check.py | keep | itself: lesson check, mark first then retrieval evidence
tests/core/test_joke_cache_schema.py | keep | itself: migration 0024 joke cache table and its store
tests/core/test_knowledge_store.py | keep | itself: trainer mastery store scores, state writes, holds
tests/core/test_learn_credentials.py | keep | itself: learn TokenSource fetch, cache, discovery, secret loading
tests/core/test_core_flow.py | keep | itself: end to end, two users through admin, import, jobs and marks
tests/core/test_api_oidc_settings.py | keep | itself: extension settings route, 503 when issuer or client id is unset
tests/core/test_config_learn.py | keep | itself: [oidc], [learn_api], [worker] and [term] keys in the example config
tests/core/test_api_exams.py | keep | itself: exam import pending result, confirm marks concepts Known
tests/core/test_api_import.py | keep | itself: skill list upload, then the caller's marks
tests/core/test_api_concepts.py | keep | itself: concept marks visibility, ownership, states and evidence
tests/core/test_job_queue.py | keep | itself: tagging job queue leases, expiry, ownership
tests/core/test_api_job_document.py | keep | itself: job document route serves the leased job's own reader document
tests/core/test_api_job_usage.py | keep | itself: POST /jobs/{job_id}/usage records spend for a leased job (covers the addon usage route that replaced the removed user route)
tests/core/test_learn_client.py | keep | itself: LearnClient against a stub learn platform
tests/core/test_api_learn_topic_stats.py | keep | itself: learn topic-stats mapped statuses for the signed-in user
tests/core/test_learn_status_map.py | keep | itself: pure status mapping of dojo counts
tests/core/test_api_course_progress.py | keep | itself: course progress GET and ETag-guarded PUT
tests/core/test_api_progress_wire.py | keep | itself: progress document wire round trip, byte-equal
tests/core/test_api_users_row.py | keep | itself: first OIDC call creates one users row
tests/core/test_api_usage.py | keep | itself: POST and GET /usage per user; test_addon_post_route_is_gone dropped (pinned the removed user-level addon route; the job-level addon usage route is covered by test_api_job_usage)
tests/core/test_jokes_job.py | keep | itself: jokes.fetch job kind, refill rules and next joke
tests/core/test_job_failure_detail.py | keep | itself: fail calls carry per-provider detail, validated before storing
tests/core/test_goals_store.py | keep | itself: track goals, sources and goal concepts, user filter on every query
tests/core/test_api_track_goals.py | keep | itself: track goals create, list with progress, delete
tests/core/test_api_courses.py | keep | itself: courses queue, paging, read, delete, feature gate
tests/core/test_concept_merges_schema.py | keep | itself: migration 0031 concept_merges and concept_merge_rejected
tests/core/test_api_concept_merges.py | keep | itself: API undo of a concept merge (test_graph_merges covers the merge rules)
tests/core/test_api_quiz_sources.py | keep | itself: allowed-source list, trust and revoke by row id
tests/core/test_exam_mode_rules.py | keep | itself: answer-detection rules file checks and the rules route
tests/core/test_api_exam_analysis_machine.py | keep | itself: exam analysis worker routes accept a machine token only where listed
tests/core/test_exam_mode_file_import.py | keep | itself: exam file import, preview in RAM, only confirm writes
tests/core/test_api_exam_mode_analysis.py | keep | itself: exam mode worker lease, post analysis, give back
tests/core/test_exam_mode_proposals.py | keep | itself: exam mode proposal grouping, confirm and dismiss
tests/core/test_api_exam_mode_proposals.py | keep | itself: proposal routes, 409 while open, confirm and dismiss, 422 and 404
tests/core/test_exam_mode_leak.py | keep | itself: sentinel question and pick reach no column, log or response
tests/core/test_exam_mode_lane.py | keep | itself: AnalysisLane FIFO, cap, lease expiry, retry cap, thread safety
tests/core/test_api_named_lists_items.py | keep | itself: GET /v1/lists/{list_id}/items, owner sees visible items in label order
tests/core/test_api_routes_no_sql.py | keep | itself: guard that no route module calls execute on a connection
tests/core/test_api_track_source_reads.py | keep | itself: POST queues track.source_read; size cap, ownership, token and feature checks
tests/core/test_job_runner.py | keep | itself: core job runner registry, claim, done and failed marks, output hooks
tests/core/test_job_runner_idle.py | keep | itself: runner sleeps only between rounds that handled nothing or raised
tests/core/test_api_scan_pages.py | keep | itself: cached page classification and remembered Which-one choices
tests/core/test_api_contract_exam_import.py | keep | itself: exam import replies, full JSON and status
tests/core/test_api_contract_course_progress.py | keep | itself: course progress replies, full JSON and ETag
tests/core/test_api_contract_served.py | keep | itself: real uvicorn server serves the app over HTTP
tests/core/test_api_contract_summary_jokes.py | keep | itself: summary and joke replies, full JSON and status
tests/core/test_cost_guard.py | keep | itself: cloud tier soft-limit warning, logged once per user
tests/core/test_api_exam_mode.py | keep | itself: exam mode sessions, lazy idle end, results and captured signals
tests/core/test_api_contract_scan_health_oidc.py | keep | itself: scan overview, deep health and extension settings replies
tests/core/test_api_course_regenerate.py | keep | itself: carry-over preview and in-place regenerate
tests/core/test_api_summary.py | keep | itself: summary cache hit, queued job, size and marker checks
tests/core/test_api_contract_exam_mode.py | keep | itself: exam-mode rules, signals and pages replies
tests/core/test_api_health.py | keep | itself: deep health route, database reachable, no content in the answer
tests/core/test_api_reader.py | keep | itself: reader raw upload checks, owner-only reads, worker file route
tests/core/test_exam_mode_config.py | keep | itself: [exam_mode] keys in the example and host config
tests/core/test_latency_log.py | keep | itself: one latency log line per request, route template, no ids
tests/core/test_api_quiz.py | keep | itself: quiz source request, mini quiz serve and answer apply
tests/core/test_config_defaults.py | keep | itself: defaulted keys may be left out of host files
tests/core/test_exam_import_drop.py | keep | itself: dropped exam import frees its preview store entry
tests/core/test_events_store.py | keep | itself: event envelope validation and idempotent ingest
tests/core/test_graph_merges.py | keep | itself: graph merge and undo round trips, refusals
tests/core/test_graph_reads.py | keep | itself: graph reads visibility per user, merged_into follow
tests/core/test_embedder_real.py | keep | itself: real embedder defaults and model wrapper with a stub model
tests/core/test_graph_concept_vectors.py | keep | itself: concept vectors, refresh skip and rewrite, nearest candidates
tests/core/test_graph_match_apply.py | keep | itself: concept matching apply step, merge, edge, unsure queue, idempotence
tests/core/test_graph_concepts.py | keep | itself: graph base upserts, concept identity and aliases, edges
tests/core/test_graph_routes.py | keep | itself: the three graph read routes return what the caller may see
tests/core/test_graph_points.py | keep | itself: graph points, contexts and mentions, scope and trust
tests/core/test_api_concept_edit.py | keep | itself: aliases, ignore list and hard delete; test_definition_put_route_is_removed dropped (pinned the removed concept definition PUT; no behaviour left, test_create_concept_has_empty_definition still checks the stored definition)
tests/core/test_api_jobs.py | keep | itself: job enqueue, lease, report, fail, status; test_syllabi_routes_are_gone dropped (pinned the removed syllabus import routes; no behaviour left)
tests/core/test_api_tracks.py | keep | itself: tracks and decision points CRUD, paging, scope, ownership; test_plan_and_budget_routes_are_gone dropped (pinned the removed plan triage and budget routes; no behaviour left)
tests/core/test_kata_graph_schema.py | keep | itself: migration 0033 kg_ graph tables and checks
tests/core/test_decision_points.py | keep | itself: tracks and decision points scope and CHECK rules
