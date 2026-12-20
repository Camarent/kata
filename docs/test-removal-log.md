# Test removal log

Each row records a test removed or merged away, why, and which test now covers its behaviour.

| Test id | Reason | Covered by |
| --- | --- | --- |
| tests/worker/test_providers.py::test_anthropic_unreadable_body_raises_provider_error | Relaxed (wording only): match "no content blocks" shortened to "content blocks". | superseded: the covering test was later removed |
| tests/worker/test_providers.py::test_anthropic_reply_without_text_block_raises_provider_error | Relaxed (wording only): match "no text block" shortened to "text block". | superseded: the covering test was later removed |
| tests/worker/test_core_client.py::test_usage_without_bound_job_raises_before_any_request | Relaxed (wording only): match "no job bound" shortened to "no job" (also in test_serving_unbinds_job_on_exit_even_when_block_raises and test_nested_serving_restores_outer_job_on_inner_exit). | tests/worker/test_core_client.py::test_document_file_without_bound_job_is_core_error (pins the no-bound-job error for `document_file`; no test pins it for the usage method) |
| tests/worker/test_core_client.py::test_usage_today_unreadable_body_raises | Relaxed (wording only): match "unreadable usage body" shortened to "unreadable". | superseded: the covering test was later removed |
| tests/core/test_quiz_fetch.py::test_private_and_special_addresses_are_refused | Relaxed (wording only): match "non-public address" shortened to "non-public" (also in test_host_resolving_to_public_and_private_is_refused). | tests/core/test_quiz_fetch.py::test_private_and_special_addresses_are_refused |
| tests/core/test_quiz_fetch.py::test_redirect_is_an_error_not_followed | Relaxed (wording only): match "redirects are not followed" shortened to "redirects". | tests/core/test_quiz_fetch.py::test_redirect_is_an_error_not_followed |
| tests/core/test_quiz_fetch.py::test_non_200_status_is_an_error | Relaxed (wording only): match "unexpected status 404" shortened to "404". | tests/core/test_quiz_fetch.py::test_non_200_status_is_an_error |
| tests/core/test_quiz_fetch.py::test_other_content_types_are_refused | Relaxed (wording only): match "content type not allowed" shortened to "content type". | tests/core/test_quiz_fetch.py::test_other_content_types_are_refused |
| tests/worker/test_fake_core.py | Dropped (file): it pinned the fake core. The wrong-token raise and the job claim are pinned through the real client. | tests/worker/test_core_client.py |
| tests/worker/test_fake_model.py | Dropped (file): it only tested the fake. Model reply parsing is covered by the model tests; HTTP 500 handling of the model client has no worker-folder test (known gap). | tests/worker/test_model.py |
| extension/tests/coreClientTyped.test.ts::204 DELETE case | Merged: the 204 DELETE case moved into the transport test (returns undefined for a 204 answer). The typed GET case stays in coreClientTyped.test.ts. | extension/tests/coreTransportTyped.test.ts::returns undefined for a 204 answer |
| extension/tests/trackCreatedState.test.ts | Merged (file): a duplicate of the track-create tests. The saved track id on a refused goal and a new track after a refused goal are covered by the two files named here. | extension/tests/trackCreate.test.ts and extension/tests/sidepanelHandlers.test.ts |
| tests/core/test_api_auth.py::test_enrol_route_is_gone | Dropped: it pinned the removed /auth/enrol route; no behaviour left. | tests/core/test_api_auth.py (the rest of the file: OIDC bearer auth, current user) |
| tests/core/test_api_usage.py::test_addon_post_route_is_gone | Dropped: it pinned the removed user-level addon route. | tests/core/test_api_job_usage.py |
| tests/core/test_api_concept_edit.py::test_definition_put_route_is_removed | Dropped: it pinned the removed concept definition PUT; no behaviour left. | tests/core/test_api_concept_edit.py::test_create_concept_has_empty_definition |
| tests/core/test_api_jobs.py::test_syllabi_routes_are_gone | Dropped: it pinned the removed syllabus import routes; no behaviour left. | none: no behaviour left |
| tests/core/test_api_tracks.py::test_plan_and_budget_routes_are_gone | Dropped: it pinned the removed plan triage and budget routes; no behaviour left. | none: no behaviour left |

Before this tidy pass (not from a decision file, so not a row above): commit cc8f658a merged tests/browser/test_shots_helper.py::test_shoot_writes_screen_browser_width_name. The shot name and single-file checks now sit in test_set_viewport_sets_inner_width_and_shot_png_width. The test was already browser-only (tests/browser is marked `browser` in tests/conftest.py), so no default-gate coverage is lost. The driver save-call assertion (driver.saved) is dropped; the PNG-on-disk check covers the save.
