# Testing: gate targets

The gate levels must fit these wall-time limits:

| Level | Command | Target |
|---|---|---|
| unit | `scripts/dev/check-all.sh --unit` | 2 min (120 s) |
| merge | `scripts/dev/check-all.sh --merge` | 5 min (300 s) |
| full | [scripts/dev/check-all.sh](../scripts/dev/check-all.sh) | 9 min (540 s) |

The merge level runs the browser smoke (or the full browser tier when the diff touches scripts/dev/extension-paths.txt) as one concurrent job with pytest, the extension and the editor. The final level runs every browser case in the same way. The browser cases run under pytest-xdist, `-n auto` capped at 2 workers (BROWSER_MAX_WORKERS in scripts/dev/check-all.sh). The browser job runs only when Firefox and geckodriver are installed ([scripts/dev/install-browsers.sh](../scripts/dev/install-browsers.sh)); otherwise it prints a skip line. `--setup` on a fresh `.venv` also installs [requirements-browser.txt](../requirements-browser.txt) when that file exists.

Which gate runs what:

- The task gate runs the unit level plus the task's own tests. It does not run browser tests.
- The merge level runs once per stage. It runs the browser smoke, or the full browser tier when the diff touches scripts/dev/extension-paths.txt.
- The final gate (the full level) runs once per stage. It runs every suite, including all browser tests.
- Browser tests run at merge (smoke only, or the full tier when extension paths changed) and at the final gate. The unit level excludes them (`-m 'not browser'`).

Gate purposes:

- Task gate: checks the files the task touched, fast. It runs the unit level plus the task's own tests.
- Unit level (`scripts/dev/check-all.sh --unit`): checks pure logic. It excludes integration, e2e, smoke and browser tests.
- Merge level (`scripts/dev/check-all.sh --merge`): checks that the merged tasks work together, fast enough to run per stage. Its browser part is the smoke `tests/browser/test_panel_flow.py::test_panel_flow` (marked `smoke`), one case per engine, or the full tier when the diff from KATA_MERGE_BASE touches scripts/dev/extension-paths.txt.
- Final gate (full level, `scripts/dev/check-all.sh`): checks the whole system and runs all browser tests, once per stage.

Targets are set for an 8-core Linux machine. Measure a level as one bare run of `check-all.sh` at that level, wall time, on an idle machine.

## Model comparison: task-bench

The task bench of the model-host repo (`bench/`, run from that repo) is the way to compare models on the kata task classes. Its results are not part of any gate. Run it by hand when a model changes. See the bench note of the model-host repo, cited by name.

- `kata-m` is slower than `kata-l` (42 against 90 tokens/s in the task-bench) and fails `scan_extract`, but passes `generate_course`; it also takes far longer to swap in (see the model-host README). It is used only for `generate_course` (see the model table in [extension module](modules/extension.md)).
- Compare a new model on the same task classes before it takes a level in the model table.

## Slowest tests

`pytest --durations=15` output, same selection as the `--py` gate. Paths are repo-relative.
Timings are a sample from one run and are not updated when test files change.

```
7.52s call     tests/foundation/test_conftest_tiers.py::test_tier_selection_matches_directories
2.49s call     tests/foundation/test_conftest_tiers.py::test_smoke_selection_yields_exactly_two_items
1.50s call     tests/worker/test_loop.py::test_run_forever_survives_unreachable_core
1.34s call     tests/core/test_api_progress_wire.py::test_second_put_with_same_counters_writes_no_evidence
1.14s call     tests/e2e/test_lesson_round_trip.py::test_lesson_round_trip
1.11s call     tests/core/test_course_limit_race.py::test_limit_lets_one_of_two_concurrent_creates_through
1.11s call     tests/e2e/test_fixtures.py::test_running_worker_tags_a_queued_job
1.02s call     tests/core/test_api_course_progress.py::test_patch_merges_delta_and_writes_evidence_for_delta_item...
1.01s call     tests/worker/test_providers.py::test_local_timeout_raises_provider_error
1.00s call     tests/reader/test_sandbox.py::test_hung_child_times_out
1.00s call     tests/worker/test_modelhost_ctl.py::test_timeout_holds_even_when_grandchild_keeps_stdout
1.00s teardown tests/worker/test_loop.py::test_model_error_fails_job_and_loop_continues
```

The last line is a teardown phase, not a call phase. The list is pytest's output as printed. Pytest truncates long node ids with `...`.
