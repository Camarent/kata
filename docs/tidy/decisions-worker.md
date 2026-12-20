# Worker tests: decisions

One line per file: `path | keep or drop or merge | the test that still covers the behaviour`.
Rule: a test goes only when it pins removed behaviour (syllabus import, plan triage, concept definition edit, scan-written aliases), duplicates another test, or only tests a mock. The worker folder has no test of the removed core routes; its `syllabus` and `alias` hits pin the current payload shape and the current "no aliases" rule, so they stay.

tests/worker/test_core_client.py | keep | itself: core client bearer headers, routes and error paths
tests/worker/test_core_client_oidc.py | keep | itself: core client OIDC token handling
tests/worker/test_core_client_relay.py | keep | itself: core client relay calls
tests/worker/test_core_client_relay_presence.py | keep | itself: relay presence reporting
tests/worker/test_failure_detail.py | keep | itself: failure detail text for failed jobs
tests/worker/test_fake_core.py | drop | tests/worker/test_core_client.py: wrong token raises and job claim are pinned through the real client
tests/worker/test_fake_model.py | drop | only tests the fake; model reply parsing is covered by tests/worker/test_model.py; HTTP 500 handling of the model client has no worker-folder test (gap)
tests/worker/test_fence_parity.py | keep | itself: fenced block parity with the core parser
tests/worker/test_handler_course.py | keep | itself: course handler
tests/worker/test_handler_exam_mode_analyse.py | keep | itself: exam mode analyse handler
tests/worker/test_handler_exam_mode_extract.py | keep | itself: exam mode extract handler
tests/worker/test_handler_exam_mode_import.py | keep | itself: exam mode import handler
tests/worker/test_handler_failure_detail.py | keep | itself: failure detail handler
tests/worker/test_handler_failure_detail_scan.py | keep | itself: failure detail handler for scan jobs
tests/worker/test_handler_quiz.py | keep | itself: quiz handler
tests/worker/test_handler_reader_extract.py | keep | itself: reader extract handler
tests/worker/test_handler_scan_classify.py | keep | itself: scan classify handler
tests/worker/test_handler_scan_extract.py | keep | itself: scan extract handler and alias reply split
tests/worker/test_handler_scan_graph.py | keep | itself: scan graph handler
tests/worker/test_handler_source_read.py | keep | itself: source read handler
tests/worker/test_handler_summary.py | keep | itself: summary handler
tests/worker/test_handler_tag.py | keep | itself: tag handler
tests/worker/test_handlers.py | keep | itself: handler registry
tests/worker/test_handlers_modelhost.py | keep | itself: handlers on the model host
tests/worker/test_json_repair.py | keep | itself: JSON repair of model output
tests/worker/test_loop.py | keep | itself: worker loop
tests/worker/test_loop_cloud.py | keep | itself: worker loop with cloud provider
tests/worker/test_loop_concurrency.py | keep | itself: worker loop concurrency limits
tests/worker/test_loop_idle_poll.py | keep | itself: worker loop idle polling
tests/worker/test_loop_modelhost.py | keep | itself: worker loop with model host
tests/worker/test_match_lines.py | keep | itself: line matching helper
tests/worker/test_model.py | keep | itself: model client requests and replies
tests/worker/test_model_retry.py | keep | itself: model client retry rules
tests/worker/test_modelhost_capabilities.py | keep | itself: model host capability report
tests/worker/test_modelhost_ctl.py | keep | itself: model host control commands
tests/worker/test_modelhost_schedule.py | keep | itself: model host schedule
tests/worker/test_modelhost_section.py | keep | itself: model host config section
tests/worker/test_neutral_image_fixture.py | keep | itself: neutral image request matches fixture
tests/worker/test_prompt_language.py | keep | itself: prompt language selection
tests/worker/test_provider_client.py | keep | itself: provider client calls
tests/worker/test_providers.py | keep | itself: provider selection
tests/worker/test_providers_temperature.py | keep | itself: provider temperature settings
tests/worker/test_providers_vision.py | keep | itself: provider vision input
tests/worker/test_reader_spool.py | keep | itself: reader spool
tests/worker/test_router.py | keep | itself: router choice of provider
tests/worker/test_router_chain.py | keep | itself: router fallback chain
tests/worker/test_router_reasons.py | keep | itself: router reasons for skipped providers
tests/worker/test_router_scan_graph.py | keep | itself: router for scan graph jobs
tests/worker/test_router_vision.py | keep | itself: router for vision jobs
tests/worker/test_scan_extract_prompt.py | keep | itself: scan extract prompt wording, including "no alias" rule
tests/worker/test_scan_graph_prompt.py | keep | itself: scan graph prompt wording
tests/worker/test_scan_lines.py | keep | itself: scan line parser, including rejection of alias fields
tests/worker/test_source_read_blank_name.py | keep | itself: source read with blank name
tests/worker/test_study_ask.py | keep | itself: study ask handler
tests/worker/test_task_classes_parity.py | keep | itself: task class names parity with core
tests/worker/test_token_leak.py | keep | itself: tokens never leak into logs or output
tests/worker/test_user_context.py | keep | itself: user context in jobs
tests/worker/test_worker_machine_routes.py | keep | itself: worker machine routes
