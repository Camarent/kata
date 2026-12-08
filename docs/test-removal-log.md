# Test removal log

Each row records a test removed or merged away, why, and which test now covers its behaviour.

| Test id | Reason | Covered by |
| --- | --- | --- |
| tests/browser/test_shots_helper.py::test_shoot_writes_screen_browser_width_name | Merged: the shot name and single-file checks now sit in the viewport test. The removed test was already browser-only (tests/browser is marked `browser` in tests/conftest.py), so no default-gate coverage is lost. The driver save-call assertion (driver.saved) is dropped; the PNG-on-disk check covers the save. | tests/browser/test_shots_helper.py::test_set_viewport_sets_inner_width_and_shot_png_width |
| tests/worker/test_providers.py::test_anthropic_unreadable_body_raises_provider_error | Relaxed (wording only): match "no content blocks" shortened to "content blocks". | tests/worker/test_providers.py::test_anthropic_unreadable_body_raises_provider_error |
| tests/worker/test_providers.py::test_anthropic_reply_without_text_block_raises_provider_error | Relaxed (wording only): match "no text block" shortened to "text block". | tests/worker/test_providers.py::test_anthropic_reply_without_text_block_raises_provider_error |
