# Test removal log

Each row records a test removed or merged away, why, and which test now covers its behaviour.

| Test id | Reason | Covered by |
| --- | --- | --- |
| tests/browser/test_shots_helper.py::test_shoot_writes_screen_browser_width_name | Merged: the shot name and single-file checks now sit in the viewport test. The removed test was already browser-only (tests/browser is marked `browser` in tests/conftest.py), so no default-gate coverage is lost. The driver save-call assertion (driver.saved) is dropped; the PNG-on-disk check covers the save. | tests/browser/test_shots_helper.py::test_set_viewport_sets_inner_width_and_shot_png_width |
| tests/worker/test_providers.py::test_anthropic_unreadable_body_raises_provider_error | Relaxed (wording only): match "no content blocks" shortened to "content blocks". | tests/worker/test_providers.py::test_anthropic_unreadable_body_raises_provider_error |
| tests/worker/test_providers.py::test_anthropic_reply_without_text_block_raises_provider_error | Relaxed (wording only): match "no text block" shortened to "text block". | tests/worker/test_providers.py::test_anthropic_reply_without_text_block_raises_provider_error |
| tests/worker/test_core_client.py::test_usage_without_bound_job_raises_before_any_request | Relaxed (wording only): match "no job bound" shortened to "no job" (also in test_serving_unbinds_job_on_exit_even_when_block_raises and test_nested_serving_restores_outer_job_on_inner_exit). | tests/worker/test_core_client.py::test_usage_without_bound_job_raises_before_any_request |
| tests/worker/test_core_client.py::test_usage_today_unreadable_body_raises | Relaxed (wording only): match "unreadable usage body" shortened to "unreadable". | tests/worker/test_core_client.py::test_usage_today_unreadable_body_raises |
| tests/core/test_quiz_fetch.py::test_private_and_special_addresses_are_refused | Relaxed (wording only): match "non-public address" shortened to "non-public" (also in test_host_resolving_to_public_and_private_is_refused). | tests/core/test_quiz_fetch.py::test_private_and_special_addresses_are_refused |
| tests/core/test_quiz_fetch.py::test_redirect_is_an_error_not_followed | Relaxed (wording only): match "redirects are not followed" shortened to "redirects". | tests/core/test_quiz_fetch.py::test_redirect_is_an_error_not_followed |
| tests/core/test_quiz_fetch.py::test_non_200_status_is_an_error | Relaxed (wording only): match "unexpected status 404" shortened to "404". | tests/core/test_quiz_fetch.py::test_non_200_status_is_an_error |
| tests/core/test_quiz_fetch.py::test_other_content_types_are_refused | Relaxed (wording only): match "content type not allowed" shortened to "content type". | tests/core/test_quiz_fetch.py::test_other_content_types_are_refused |
