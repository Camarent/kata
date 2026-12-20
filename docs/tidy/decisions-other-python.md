# Other Python tests (scripts, foundation, reader, term, e2e, device): decisions

One line per file: `path | keep or drop or merge | the test that still covers the behaviour`.
Rule: a test goes only when it pins removed behaviour (syllabus import, plan triage, concept definition edit, scan-written aliases), duplicates another test, or only tests a mock. Deleted test functions are named on their file line; the file stays because the rest of it is current.

tests/foundation/test_gates.py | keep | itself: gate definitions
tests/scripts/test_install_browsers.py | keep | itself: browser install script
tests/device/test_device_cli.py | keep | itself: device command line
tests/device/test_device_postcommit.py | keep | itself: device post-commit hook
tests/device/test_device_hooks.py | keep | itself: device hooks
tests/device/test_device_precommit.py | keep | itself: device pre-commit hook
tests/device/test_device_queue.py | keep | itself: device queue
tests/term/test_term_mask.py | keep | itself: terminal output masking
tests/term/test_term_spool.py | keep | itself: terminal spool
tests/scripts/test_provision_vm.py | keep | itself: VM provisioning script
tests/scripts/test_image_pinned_rule.py | keep | itself: image pin rule
tests/scripts/test_caddyfile_rules.py | keep | itself: Caddyfile rules
tests/scripts/test_license.py | keep | itself: license header check
tests/scripts/test_gitleaksignore.py | keep | itself: gitleaks ignore file
tests/foundation/test_security_md.py | keep | itself: SECURITY.md content
tests/foundation/test_modelhost_config.py | keep | itself: model host config
tests/scripts/test_workflow_triggers.py | keep | itself: workflow trigger rules
tests/term/test_term_session.py | keep | itself: terminal session
tests/reader/test_sandbox.py | keep | itself: reader sandbox (planned, not yet built)
tests/reader/test_config.py | keep | itself: reader config
tests/reader/test_import_boundary.py | keep | itself: reader import boundary
tests/reader/test_spool.py | keep | itself: reader spool
tests/reader/test_extract.py | keep | itself: reader extraction
tests/scripts/test_reader_probe.py | keep | itself: reader probe script
tests/scripts/test_check_image_rules.py | keep | itself: image rule checks
tests/term/test_term_cli.py | keep | itself: terminal command line
tests/term/test_term_client.py | keep | itself: terminal client
tests/foundation/test_auth_oidc.py | keep | itself: OIDC auth
tests/foundation/test_readme_links.py | keep | itself: README link check
tests/scripts/test_release_workflow.py | keep | itself: release workflow
tests/foundation/test_public_wording.py | keep | itself: public wording rules
tests/foundation/test_script_modes.py | keep | itself: script file modes
tests/scripts/test_cert_units.py | keep | itself: certificate units
tests/scripts/test_make_release_zip.py | keep | itself: release zip script
tests/e2e/test_driver.py | keep | itself: e2e driver
tests/scripts/test_gate_python_pin.py | keep | itself: gate Python pin
tests/foundation/test_conftest_tiers.py | keep | itself: test tier conftest rules
tests/scripts/test_check_all_relay.py | keep | itself: check-all relay step
tests/e2e/test_lesson_round_trip.py | keep | itself: mark read-back across two devices (passes under the DB env; the driver still reaches the mark path)
tests/e2e/test_failure_detail.py | keep | itself: failure detail output
tests/scripts/test_validate_stack.py | keep | itself: stack validation script
tests/scripts/test_dev_client.py | keep | itself: dev client script
tests/scripts/test_local_audit.py | keep | itself: local audit script
tests/scripts/test_compose_cloud_key.py | keep | itself: compose cloud key
tests/scripts/test_stub_ollama_not_shipped.py | keep | itself: stub Ollama stays out of the shipped build
tests/e2e/test_relay_stub_cases.py | keep | itself: relay stub cases
tests/e2e/test_relay_stub_ok.py | keep | itself: relay stub success path
tests/e2e/test_relay_usage.py | keep | itself: relay usage accounting
tests/e2e/test_relay_point_to_point.py | keep | itself: relay point-to-point
tests/scripts/test_proto_seed.py | keep | itself: proto seed script
tests/scripts/test_check_compare_report.py | keep | itself: check compare report
tests/scripts/test_failure_codes_mapped.py | keep | itself: failure codes mapped to messages
tests/scripts/test_install_auto_deploy.py | keep | itself: install auto-deploy script
tests/scripts/test_version_consistency.py | keep | itself: version consistency
tests/scripts/test_stub_ollama.py | keep | itself: stub Ollama behaviour
tests/scripts/test_repeat_loaded.py | keep | itself: repeat-loaded check
tests/e2e/test_fixtures.py | keep | itself: e2e fixtures
tests/foundation/test_check_all_reports.py | keep | itself: check-all report output
tests/scripts/test_browser_failure_artifacts.py | keep | itself: browser failure artifacts
tests/scripts/test_check_bundle.py | keep | itself: bundle check
tests/scripts/test_ci_workflow.py | keep | itself: CI workflow
tests/scripts/test_workflow_pins.py | keep | itself: workflow action pins
tests/foundation/test_extension_scaffold.py | keep | itself: extension scaffold
tests/scripts/test_check_all_browser.py | keep | itself: check-all browser step
tests/scripts/test_mode_coverage.py | keep | itself: mode coverage
tests/foundation/test_browser_core_marker.py | keep | itself: browser and core marker rules
tests/e2e/test_model_route_e2e.py | keep | itself: model route end to end
tests/scripts/test_timeout_budget.py | keep | itself: timeout budget
tests/foundation/test_docs.py | keep | itself: docs rules
tests/foundation/test_model_routing.py | keep | itself: model routing
tests/e2e/test_scan_pages_part3.py | keep | itself: scan pages, part 3
tests/e2e/test_scan_pages_part1b.py | keep | itself: scan pages, part 1b
tests/e2e/test_scan_pages_part2.py | keep | itself: scan pages, part 2
tests/e2e/test_scan_pages_part1.py | keep | itself: scan pages, part 1
tests/scripts/test_relay_timeout_pins.py | keep | itself: relay timeout pins
tests/scripts/test_host_config_keys.py | keep | itself: host config keys
tests/scripts/test_latency_summary.py | keep | itself: latency summary
tests/scripts/test_ship.py | keep | itself: ship script
tests/scripts/test_shared_browser_kill.py | keep | itself: shared browser kill
tests/scripts/test_deploy_web.py | keep | itself: web deploy script
tests/scripts/test_check_public_words.py | keep | itself: public words check
tests/e2e/test_exam_mode_import.py | keep | itself: exam mode file import (exam mode routes are live)
tests/e2e/test_relay_cloud.py | keep | itself: relay cloud path
tests/e2e/test_source_read_e2e.py | keep | itself: source read end to end
tests/e2e/test_relay_key_leak.py | keep | itself: relay key leak guard
tests/e2e/test_scan_broken_closers.py | keep | itself: scan handling of broken closers
tests/e2e/test_exam_mode_fallback.py | keep | itself: exam mode fallback
tests/foundation/test_core_config_keys.py | keep | itself: core config keys
tests/scripts/test_shots_report.py | keep | itself: screenshot report
tests/foundation/test_js_audit_baselines.py | keep | itself: JS audit baselines
tests/e2e/test_study_loop_e2e.py | keep | itself: study loop end to end
tests/e2e/test_study_daily_e2e.py | keep | itself: daily study end to end
tests/e2e/test_scan_graph_cloud_only_e2e.py | keep | itself: scan graph, cloud only
tests/scripts/test_compose_pins.py | keep | itself: compose image pins
tests/scripts/test_check_all_setup.py | keep | itself: check-all setup step
tests/foundation/test_package.py | keep | itself: package layout
tests/scripts/test_smoke_core.py | keep | itself: core smoke check
tests/scripts/test_smoke_cli.py | keep | itself: CLI smoke check
tests/scripts/test_smoke_local.py | keep | itself: local smoke check
tests/scripts/test_audit_score.py | keep | itself: audit score cases file
tests/e2e/test_output_kinds_done.py | keep | itself: output kinds done
tests/foundation/test_config.py | keep | itself: config loading (alias_merge_threshold is live concept matching)
