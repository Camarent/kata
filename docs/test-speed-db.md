# Test speed: wall time after the test-database change

This record compares one full non-browser run before and after the test-speed stage. It also records where setup time goes, to decide whether a shared seed template pays.

## Run conditions

- Test server: `scripts/dev/pg.sh start`, which runs with durability off.
- Command: pytest over `tests`, `-n auto`, coverage for `core` and `worker`, `-m 'not browser'`, `--durations=60`.
- Machine load before the run: 1-minute load average 0.78 (nearly idle). During the run other jobs started and the load rose to 5.60, so the machine was not idle for the whole run. **The before and after wall times are not comparable.** Re-measure on an idle 8-core machine before quoting the speed-up.
- No artificial load was started.

## Wall time

| Run | Wall time | Passed | Failed | Skipped |
|-----|-----------|--------|--------|---------|
| Before (measured 2026-12-24, before this stage; before-run machine condition not recorded, before/after not comparable) | 411 s | 4644 tests | - | - |
| After | 117.50 s (0:01:57) | 4663 | 0 | 0 |

The after summary line reads `4663 passed in 117.50s (0:01:57)`. The after run collected 4663 tests, more than the 4644 of the before run. The 19 extra tests are exactly the node IDs this stage added (after-run collect output cross-checked against the test functions added by the test-speed-db change; no test was removed):

- `tests/core/test_scratch_template.py` (5): `test_copies_are_migrated_and_rows_stay_in_their_copy`, `test_migrate_runs_once_for_two_opens`, `test_failed_template_build_leaves_no_database_and_next_open_rebuilds`, `test_drop_template_removes_it_is_idempotent_and_next_open_rebuilds`, `test_template_name_is_registered_for_the_leak_check`
- `tests/scripts/test_ci_workflow.py` (1): `test_checks_job_applies_fast_settings_to_postgres_before_pytest`
- `tests/scripts/test_pg_durability.py` (3): `test_docker_start_feeds_fast_sql_to_psql_on_stdin`, `test_local_start_runs_fast_sql_file_against_the_server`, `test_no_deploy_file_turns_fsync_off_or_names_the_fast_sql`
- `tests/scripts/test_pytest_times.py` (10): `test_prints_wall_time_and_the_ten_slowest_tests_slowest_first`, `test_warns_only_when_seconds_are_over_the_budget[over]`, `test_warns_only_when_seconds_are_over_the_budget[equal]`, `test_warns_only_when_seconds_are_over_the_budget[under]`, `test_warns_only_when_seconds_are_over_the_budget[negative-budget]`, `test_missing_or_broken_report_prints_one_unavailable_line[missing]`, `test_missing_or_broken_report_prints_one_unavailable_line[broken-xml]`, `test_missing_or_broken_report_prints_one_unavailable_line[non-numeric-time]`, `test_merge_run_prints_time_lines_and_warns_over_a_negative_budget`, `test_merge_run_prints_time_lines_within_the_default_budget`

An earlier after run on the same code measured 147.25 s at load 3.31.

## Setup cost

Numbers below come from a rerun of the same suite with `--durations=0 -vv` (all 4663 rows per phase printed; `4663 passed in 124.54s`) and the junit XML of that run, not from the 60-row `--durations=60` list of the first after run.

Summed test time of the run: 698.14 s over all 4663 testcases (junit XML). The per-phase sums over the `--durations=0` rows of that rerun are 306.57 s call, 251.00 s setup, 137.61 s teardown. They total 695.18 s, which is 2.96 s below the 698.14 s junit total; this record does not attribute that 2.96 s gap to a phase. The 5 % threshold is 34.9 s of the summed test time; on the narrowest reading (call time only, 306.57 s) it is 15.3 s.

Setup seconds summed by test module over all 4663 setup rows (251.00 s total); the largest modules:

- `tests/core/test_relay_routes.py`: 12.15 s over 40 rows
- `tests/core/test_api_jobs.py`: 11.32 s over 41 rows
- `tests/core/test_api_courses.py`: 9.29 s over 34 rows
- `tests/foundation/test_conftest_tiers.py`: 8.72 s over 3 rows (tier selection; loads no seed data)
- `tests/core/test_api_course_progress.py`: 7.26 s over 26 rows

The largest single setup row is 8.72 s (`test_tier_selection_matches_directories`, no seed data).

Setup seconds by fixture: the durations list does not name fixtures, so each of the 4663 setup rows was joined to its test's fixture list (`pytest --setup-plan`, all 4663 rows matched). A fixture's figure is the whole setup time of every test that uses it, so it is an upper bound and the figures overlap. The fixtures above the 34.9 s threshold:

- `no_leaked_test_databases` (session, autouse): 240.20 s over 2857 rows
- `cfg`: 239.56 s over 1786 rows
- `db` (all fixtures of this name): 239.46 s over 1760 rows
- `_fresh_process_config` (autouse): 230.92 s over 2798 rows
- `client`: 161.80 s over 595 rows
- `monkeypatch` (pytest built-in): 48.90 s over 1373 rows

`db` copies the migrated template database (`tests/support/scratch_db.py`, `tests/core/conftest.py`). That template holds the schema only: the data statements in `core/migrations` are `INSERT ... SELECT` from tables that are empty in a new database (checked for migration 0016_topic_to_concept.sql). So the `db` copy is not a seed data set. Its per-test copy costs up to 239.46 s, above the threshold, and a seed template would not remove that cost because the schema is already a shared template. The other fixtures above the threshold (`no_leaked_test_databases`, `cfg`, `client`, `_fresh_process_config`, `monkeypatch`) are not checked for row inserts in this record. Among fixtures not listed above, the largest is `conn` at 33.23 s.

**Verdict: no seed template.** No seed data set is shown to reach 5 % of the summed test time (34.9 s). The `db` copy is not seed data; the other fixtures above the threshold are not checked for row inserts, so this verdict is provisional for them. This verdict rests on setup time; rows a test inserts in its own body count as call time.

## Scratch databases

The `kata_dev_t*` names in `pg_database` were snapshotted immediately before and immediately after the after run: 178 before, 178 after, and the set difference is empty. **After the run `pg_database` holds no scratch database of the run.** The in-run leak check (`no_leaked_test_databases` in `tests/core/conftest.py`, which asserts every database the run created is gone) also passed as part of the 0-failed run.

The 178 pre-existing `kata_dev_t*` databases are not from this run. Their data-directory timestamps cluster on 2026-12-16, 2026-12-19, 2026-12-20, 2026-12-22 through 2026-12-24, so they accumulated over many days from other jobs sharing this server whose runs were killed before their teardown dropped the scratch databases (a killed xdist worker never runs its session teardown). They were left in place: they may belong to runs still in flight, and dropping other jobs' databases is not this task.
