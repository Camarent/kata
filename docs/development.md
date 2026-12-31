# Development setup

Everything below works from a clean clone. Nothing depends on files from another machine.

## Requirements

- Python 3.11 or newer and [`uv`](https://docs.astral.sh/uv/). 3.11 is the floor; the deploy image and the gate run Python 3.14.
- Node.js and npm (extension build, extension tests and the end-to-end tests)
- Postgres 19 binaries (`initdb`, `pg_ctl`; the major must match `KATA_PG_IMAGE`) **or** Docker

## One command

```
scripts/dev/check-all.sh
```

It creates `.venv` from [pyproject.toml](../pyproject.toml) (runtime and `dev` dependencies, all pinned; the runtime set includes `PyJWT[crypto]==2.15.1` for OIDC), and installs [requirements-browser.txt](../requirements-browser.txt) into it when that file exists, runs
`npm ci` in `extension/` and `editor/`, starts a throwaway Postgres, runs ruff, mypy, the smoke tests
(`-m smoke`, 2 today in [tests/e2e/test_fixtures.py](../tests/e2e/test_fixtures.py); an empty selection is red), pytest with `-m 'not flaky and not browser'`, and the
extension build and tests, then the editor build and tests (`editor/`). It is safe to run in several checkouts at once: they share one
Postgres (started under a lock, never stopped by the script; stop it with
`scripts/dev/pg.sh stop`), and each test runs on its own scratch database, a copy of a migrated template. The pytest step runs with `-n auto --maxprocesses N` (pytest-xdist; N is the cores minus `BROWSER_MAX_WORKERS`, never below 1, as `run_tests` in [scripts/dev/check-all.sh](../scripts/dev/check-all.sh) caps it, so the live core starts under a full run), prints the slowest tests, and warns when its wall time is over `KATA_PYTEST_BUDGET_SECONDS` (default 480) without failing the run. Flags:
`--unit` runs ruff, mypy and pytest with `-m 'not integration and not e2e and not smoke and not browser'`;
`--py` runs ruff, mypy and pytest only (the Python part of the full run, with `-m 'not browser'`); `--merge`
runs pytest with `-m 'not e2e and not browser'` plus the extension and editor build and tests; `--ext`
runs the extension build and tests, then the editor build and tests; `--editor` runs the editor build
and tests only; `--setup` only creates `.venv`, `extension/node_modules` and `editor/node_modules` when they are missing
(and installs [requirements-browser.txt](../requirements-browser.txt) into a fresh `.venv` when that file exists; no tests, no Postgres), so a fresh git checkout can be made ready in a couple of seconds.

### Modes

Each mode of `check-all.sh` runs one part of the chain:

- `full` (no flag): the whole chain: ruff, mypy, smoke tests, the extension and editor steps, and the parallel pytest, extension, browser and editor jobs.
- `--unit`: ruff, mypy and the pytest tests that need no database, end-to-end or browser setup.
- `--py`: ruff, mypy and pytest with coverage, the Python part of the full run.
- `--merge`: the merge gate: ruff, mypy, the extension and editor build, then the parallel pytest, the browser smoke (the `browser_smoke` job), extension and editor jobs.
- `--final`: the final gate: the `--merge` jobs, plus one browser job per engine (`browser_firefox` with `-m 'browser and firefox and core'`, `browser_chrome` with `-m 'browser and chrome and core'`). The two engine jobs run concurrently with each other and start only after the merge jobs pass, which keeps the run under its memory limit.
- `--ext`: the extension build and tests, then the editor build and tests.
- `--editor`: the editor build and tests only.
- `--browser`: the browser tests (`tests/browser`) through selenium, as their own job.
- `--setup`: creates `.venv`, `extension/node_modules` and `editor/node_modules` when they are missing, and runs no tests.
- `--ci-python`, `--ci-js`, `--ci-chrome`, `--ci-firefox`: the CI job modes, one per gate job (`checks`, `js`, `browser-chrome`, `browser-firefox`); see [CI and test tiers](#ci-and-test-tiers). Each runs only its own part and never starts Postgres: CI provides it. A CI mode never skips a missing browser; it fails.

The screenshot tests run in `final`, `full`, `--browser` and the CI jobs `browser-chrome` and `browser-firefox` only when a UI file changed, and in no other mode; see [Screenshots for an audit](#screenshots-for-an-audit).

### Output of the full run

`--unit` (task gate) and `--merge` (merge gate) run without coverage. `--py`, `final` and `full` report Python coverage. The Python minimum is enforced only by `final`, `full` and CI (`--ci-python`). The JS minimums apply wherever the extension and editor tests run `test:cov`: `final`, `full`, `--ext`, `--editor`, `--ci-js`; see [Line minimums](#line-minimums).

- pytest runs with coverage (`--cov=core --cov=worker`): a term table per package is printed into
  the log, with a `TOTAL` line at the end.
- The extension tests run as `npm run test:cov` (vitest with coverage): a table per file, with the
  totals for statements, branches, functions and lines at the end.
- After the extension tests, the jscpd duplication report prints a clone summary per format
  (python, sql, typescript) and a `Total` row with the duplicated-line percentage. It is report
  only: it has no threshold, and its exit code is ignored, so a finding never turns the gate red.
- The gate stops at the first red step; a failing pytest run means the extension steps and the
  jscpd report do not run.

## CI and test tiers

CI is [.github/workflows/ci.yml](../.github/workflows/ci.yml). Each gate job calls one `check-all.sh --ci-*` mode, the same mode code the final gate uses, so CI and the local gate share one definition. Jobs run in parallel; `extension-package` starts after `checks` and `js` pass. Its jobs:

- `checks`: `scripts/dev/check-all.sh --ci-python`. Ruff, mypy, then pytest `-m 'not e2e and not browser'` with coverage and the Python minimum of [Line minimums](#line-minimums), then pytest `-m 'e2e and not browser'` without coverage. The Postgres service container of the job serves the tests.
- `js`: `scripts/dev/check-all.sh --ci-js`. The extension build, the extension `test:cov` with the madge and knip audits, then the editor build and `test:cov`. No Python and no database.
- `browser-chrome`: `scripts/dev/check-all.sh --ci-chrome`. The Chrome browser tier only, on the runner image's Chrome; Firefox is not installed there. It runs `-m 'browser and chrome and not shots'` when no UI file changed and `-m 'browser and chrome'` otherwise (the screenshot tests run only on a UI change, see [docs/decisions.md](decisions.md)). The mode fails, never skips, when Chrome or chromedriver is missing. On failure it uploads `tests/browser-failures/` (screenshot, page source and console log per failed case, see [docs/modules/tests.md](modules/tests.md)) as the `browser-failures` artifact; it always uploads `tests/browser-shots/` as the `browser-shots` artifact when the screenshot tests ran.
- `browser-firefox`: `scripts/dev/check-all.sh --ci-firefox`. The Firefox browser tier only. The job runs [scripts/dev/install-browsers.sh](../scripts/dev/install-browsers.sh) first, which checks Firefox and geckodriver against their pinned sha256; an empty pin refuses the install. The mode fails, never skips, when `install-browsers.sh --status` fails. It selects the same tests as `browser-chrome` and uploads `browser-failures-firefox` and `browser-shots-firefox`.
- `extension-package`: no `--ci-*` mode. Runs only on a push to master or a manual run: builds the extension, checks both bundles with `scripts/release/check_bundle.py`, zips them and writes `SHA256SUMS`.
- `secrets`: gitleaks over the full history. No `--ci-*` mode.
- `privacy`: the personal-address blocklist check (skipped when the `PRIVACY_BLOCKLIST` secret
  is not set). No `--ci-*` mode.

The test tiers are markers in [pyproject.toml](../pyproject.toml):

| Marker | Meaning |
|---|---|
| `integration` | needs the database (`tests/core`) |
| `e2e` | runs a live core, worker and fake model (`tests/e2e`) |
| `smoke` | quick end-to-end sanity check, selected by hand |
| `flaky` | known intermittent test, kept out of the gate until fixed. The quarantine is currently empty: no test carries the mark, so the `not flaky` selection excludes nothing |
| `browser` | real Firefox and Chrome through selenium (`tests/browser`), run by `--browser` and the full run; `--merge` runs its `smoke` subset, `--final` the `core` subset per engine |

Which [scripts/dev/check-all.sh](../scripts/dev/check-all.sh) flag runs which tier:

- no flag (full): ruff, mypy, smoke, pytest `-m 'not flaky and not browser'` with coverage,
  extension build, then pytest, extension tests, editor tests and the `browser_firefox` and `browser_chrome` jobs as concurrent jobs, then the jscpd report. The closest local run to CI, plus the extras.
- `--unit`: ruff, mypy, pytest without the `integration`, `e2e`, `smoke` and `browser` tiers.
- `--py`: ruff, mypy, pytest with every test except `browser`, `flaky` included.
- `--merge`: ruff and mypy, extension build, then pytest `-m 'not e2e and not browser'`, extension and editor tests, and the `browser_smoke` job (`-m 'browser and smoke'`, one case per engine) as concurrent jobs.
- `--ext`: extension build and tests, then editor build and tests.
- `--editor`: editor build and tests only.
- `--browser`: the `browser` tier only, through selenium, as two jobs: `browser_firefox` (`-m 'browser and firefox'`) then `browser_chrome` (`-m 'browser and chrome'`); in full they run beside the other jobs; `--merge` runs the `browser_smoke` job, `--final` both engine jobs with `core`, after its merge jobs pass. It needs [scripts/dev/install-browsers.sh](../scripts/dev/install-browsers.sh);
  without it the step prints a skip line and exits 0. See "Browser tests" in [docs/modules/tests.md](modules/tests.md) (a11y, contrast and layout checks; the layout test probes the page body, no `.panel` host). The tier runs under pytest-xdist: `-n auto`, capped by `BROWSER_MAX_WORKERS` in [scripts/dev/check-all.sh](../scripts/dev/check-all.sh).

[tools/gates.json](../tools/gates.json) lists the same gates as the full chain (ruff, mypy, smoke, pytest with
`-m 'not flaky'`, extension build, extension test), each as a plain command. On a clean clone, run [scripts/dev/check-all.sh](../scripts/dev/check-all.sh).

In the merge and full modes each job logs to its own file under the run's temp dir: a red job's log is printed and the run ends with `CHECK-ALL FAILED at <job>`; a green job prints only its `check-all:` notice lines, such as the browser skip line.

## Faster gates: what changed

The extension test step got faster by measurement. The before and after wall times, step times and test counts are in [docs/test-speed-gates-report.md](test-speed-gates-report.md); this section says only what the code does now. The browser jobs and the full gate run are not claimed shorter.

- Extension tests run in parallel. [extension/vitest.config.mts](../extension/vitest.config.mts) sets `fileParallelism: true` and `maxWorkers: 4`, a fixed count, so the run time does not depend on how many cores the machine has.
- The build tests write their output into their own folder. `extension/build/build.mjs` reads the output root from the `KATA_EXTENSION_DIST_DIR` override, and the tests that run the build set it to a folder they create, so parallel builds do not race on `dist/<browser>`.
- Node environment for DOM-free files. The vitest config has two projects. The `node` project runs the files listed in [extension/tests/nodeEnvFiles.json](../extension/tests/nodeEnvFiles.json); the `jsdom` project runs every other test file, so a new file gets jsdom by default. A file goes on the list only when it names no DOM global (`document`, `window`, `localStorage`, `HTMLElement`, `customElements`) and passes in the node environment with the same test count. To add one, put its path in that list once. [extension/tests/testEnv.test.ts](../extension/tests/testEnv.test.ts) fails when a listed file does not exist, does not match the include pattern, or is listed twice.
- Browser job: unchanged. The `browser_firefox` job keeps `BROWSER_MAX_WORKERS` at 2. A 3-worker candidate was measured and not kept (one red run and less free memory than the floor); the reasoning is in [docs/test-speed-gates-measure.md](test-speed-gates-measure.md), Recommendation.
- Bounded waits. The browser helpers that wait for the machine to settle use a bounded wait: `set_viewport` in [tests/browser/shots.py](../tests/browser/shots.py) polls the viewport for at most `VIEWPORT_WAIT_SECONDS` and stops early once a resize has taken effect.
- Dead browser run roots. Leftover browser run roots whose owner process is gone are removed by `sweep_dead_roots` in [tests/browser/profile_root.py](../tests/browser/profile_root.py).

## JS audit rows

`run_js_audit` in [scripts/dev/check-all.sh](../scripts/dev/check-all.sh) runs two checks on the extension, both from
`extension/tools-js`, an isolated tree with its own typescript 5 (madge 8 cannot load the
extension's typescript 7). Each check goes through [extension/tools-js/baseline-gate.mjs](../extension/tools-js/baseline-gate.mjs).

| Row | Command (from the repo root) | Config | Baseline file | Pass rule |
|---|---|---|---|---|
| madge (cycles) | `node extension/tools-js/baseline-gate.mjs madge` | `extension/tools-js/.madgerc` (`skipTypeImports: true`) | [extension/tools-js/madge-baseline.txt](../extension/tools-js/madge-baseline.txt) | no cycle missing from the baseline (`madge --circular` over `../src`) |
| knip (unused files) | `node extension/tools-js/baseline-gate.mjs knip` | [extension/knip.json](../extension/knip.json) (read from `extension/`) | [extension/tools-js/knip-baseline.txt](../extension/tools-js/knip-baseline.txt) | no unused file missing from the baseline (`knip --production --include files`) |
| jscpd (duplication) | `extension/node_modules/.bin/jscpd` (run by [check-all.sh](../scripts/dev/check-all.sh)) | none | none | report only: no threshold, exit code ignored |

- The gate runs each tool, ignores its exit code, and fails only on a finding that is not in the
  tracked baseline file. A baseline entry the tool no longer finds is printed as "remove it"; the
  gate still passes.
- Baseline files take one entry per line. Lines starting with `#` are comments and are ignored.
- madge baseline: zero cycles. Cycles found without `skipTypeImports` are all closed by
  type-only imports.
- knip baseline: the unmounted modules kept pending an owner decision, the entries listed in [extension/tools-js/knip-baseline.txt](../extension/tools-js/knip-baseline.txt). Remove a line when its module is mounted or deleted.
- [tests/foundation/test_js_audit_baselines.py](../tests/foundation/test_js_audit_baselines.py) checks that [check-all.sh](../scripts/dev/check-all.sh) names both gates, that
  every knip baseline entry is an existing file, and that the madge
  baseline is empty with `skipTypeImports` on.

## Line minimums

Three line-coverage minimums are enforced. A run below its minimum fails.

| Package | Minimum | Where it is set | Enforced by |
|---|---|---|---|
| `core` and `worker` (Python, measured together as one total) | 90% | `--cov-fail-under=90` (`PY_COV_ARGS`, applied by `run_tests`) of [scripts/dev/check-all.sh](../scripts/dev/check-all.sh), set by the `--ci-python`, `final` and `full` modes; the `checks` job of [.github/workflows/ci.yml](../.github/workflows/ci.yml) runs `--ci-python` | `final`, `full`, CI (`--ci-python`: pytest `-m 'not e2e and not browser'`; the e2e run after it has no minimum) |
| extension (`extension/src/**`) | 90% lines | `coverage.thresholds` in [extension/vitest.config.mts](../extension/vitest.config.mts) | `final`, `full`, `--ext`, CI (`--ci-js`: `npm --prefix extension run test:cov`) |
| editor (`src/**`) | 85% lines | `coverage.thresholds` in [editor/vitest.config.ts](../editor/vitest.config.ts) | `final`, `full`, `--ext`, `--editor`, CI (`--ci-js`: `npm --prefix editor run test:cov`) |

The Python minimum is one number for `core` and `worker` together, not one per package. `--py` reports Python coverage without a Python minimum. `--ext` and `--editor` run no Python tests; they enforce the JS minimums only. `--unit`, `--merge`, `--browser` and `--relay` run no minimum.

The pytest selections differ:

- `final` runs pytest with `-m 'not e2e and not browser'`. It leaves out the end-to-end and browser tests. The browser tests run in their own jobs and are not counted in the Python total.
- `full` runs pytest with `-m 'not flaky and not browser'`. It leaves out the flaky and browser tests and keeps the end-to-end tests. The `flaky` quarantine is empty today (see the tier table above), so the flaky selection excludes nothing.
- CI (`--ci-python`) runs pytest `-m 'not e2e and not browser'` with the minimum, then `-m 'e2e and not browser'` with no coverage and no minimum.

Both selections can meet the 90% minimum: each keeps the in-process unit and integration tests, such as the `tests/core` tests that call the API through a test client. The minimum is checked on each run's own selection, so a run passes only when its own tests reach it; neither depends on the other's extra tests.

## Coverage baseline


| Measure | Total |
|---|---|
| Python (`core` and `worker`, pytest-cov, `TOTAL` line) | 90% (867 statements, 84 missed) |
| Extension (vitest coverage, lines) | 93.87% (322 of 343) |
| Extension (vitest coverage, statements) | 90% (351 of 390) |
| Duplicate code (jscpd, all formats, duplicated lines) | 0.41% (11 of 2715 lines) |

The numbers above are a record of one measured run. The minimums that gates enforce are in [Line minimums](#line-minimums); the duplication figure has no threshold.

## Running the core

From the repository root, with the config file named by `KATA_CONFIG`:

```
PYTHONPATH=core python3 -m kata_core
```

It serves the API with uvicorn on the `[core]` `host` and `port`. A config error prints
`config: ...` to the log and exits with status 1.

## Building and loading the extension

From `extension/`, `npm run build` type-checks the sources and then writes one folder per browser:

- `extension/dist/firefox/` - `manifest.json`, `background.js`, `content.js`, `sidepanelBoot.js`, `sidepanel.html`.
- `extension/dist/chrome/` - the same files, with the Chrome manifest.

`node build/build.mjs firefox` (or `chrome`) builds one browser. Each build removes its folder first.

To load Firefox: open `about:debugging#/runtime/this-firefox`, choose "Load Temporary Add-on", and pick `extension/dist/firefox/manifest.json`. Click the extension's toolbar button to open the panel.

To load Chrome: open `chrome://extensions`, turn on Developer mode, choose "Load unpacked", and pick `extension/dist/chrome/`.

Firefox loads the add-on under the id `kata@kata.invalid` and needs version 128.0 or later (see [docs/decisions.md](decisions.md)). The build has no core URL: in the side panel, type the URL of your core (for a local core, `http://127.0.0.1:8080` with the default port) in the sign-in form and connect. The core must be running at that URL for the panel to show marks.

## UI libraries and bundle size
- Preact `11.3.0` and `@awesome.me/webawesome` `3.15.0` are pinned exactly in `extension/package.json`. Both are MIT. Only the `latest` dist-tag is used; no beta or rc. Web Awesome is used for the side panel only; page overlays use Preact and plain CSS (see the UI layers section of the extension module doc).
- `npm --prefix extension run build` writes `THIRD_PARTY_LICENSES` into each `dist/<browser>/` folder. The release zip packs the whole dist folder, so the licence text ships in the zip too.
- To bump a library: check the new version with `npm view <pkg> version license dist-tags` and use the `latest` tag only. Change the exact version in `extension/package.json`, run `npm --prefix extension install`, then check that every component import still resolves and that the list of Web Awesome style files the build copies still matches the package. Run the build, then the browser tests.
- Bundle size, bytes of the build output files, measured with `npm --prefix extension run build` and `find extension/dist/<browser> -type f -printf '%s %p\n'`:
  - Before this change (baseline from the ui-foundation research): Chrome 362516 in total, Firefox 362700 in total. Files: `content.js` 102527, `sidepanelBoot.js` 144050, `background.js` 104623, `bridge.js` 10442, `sidepanel.html` 220, `manifest.json` 654 (Chrome) or 838 (Firefox).
  - After this change: Chrome 919133 in total, Firefox 919317 in total. Files: `content.js` 127558, `sidepanelBoot.js` 590393, `background.js` 104623, `bridge.js` 10442, `sidepanel.html` 220, `manifest.json` 654 (Chrome) or 838 (Firefox), `THIRD_PARTY_LICENSES` 20867, and the Web Awesome style files under `webawesome/styles/` 64376 in total.
  - The two browsers differ only in `manifest.json`.

## Browser tests

The real-browser tests need a user-level Firefox and geckodriver, installed once:

```
scripts/dev/install-browsers.sh
scripts/dev/check-all.sh --browser
```

The install goes to `$HOME/.cache/kata-browsers` (or `$KATA_BROWSERS_DIR`) with sha256 checks; `scripts/dev/install-browsers.sh --status` checks it. Without the install, `--browser` skips with a message. Build the extension first (`npm run build` in `extension/`). Details and skip behaviour: [docs/modules/tests.md](modules/tests.md), "Browser tests".

The browser pytest step caps its workers at 2 (`BROWSER_MAX_WORKERS` in [scripts/dev/check-all.sh](../scripts/dev/check-all.sh)). Each worker starts a Firefox and a Chrome, so a higher `-n auto` on a many-core box overloads the machine while the pytest and extension jobs run beside it. The browser cases never start before the extension build has finished.

Rule: every mounted screen or overlay has a `tests/browser` test that does the real user action (a click, a hover, a key press), not only a render check. The full run starts the browser tier as concurrent jobs beside the other jobs, and `--merge` starts its `browser and smoke` subset the same way, so a screen with no browser test is a gap in both.

### Screenshots for an audit

The browser tests save a PNG per screen, per browser, per colour scheme and per width when the
env var named by `SHOTS_DIR_ENV` (in `tests/browser/shots.py`, currently `KATA_BROWSER_SHOTS_DIR`) is
set to a folder. Unset or empty, they save nothing. The screen list, sizes and schemes come from
`tests/browser/shot_screens.json`.

```
KATA_BROWSER_SHOTS_DIR=<audit folder> scripts/dev/check-all.sh --browser
.venv/bin/python scripts/dev/shots-report.py <audit folder>
```

`shots-report.py` prints each PNG it finds and exits 1 when an expected shot is missing (each missing
name goes to stderr). Shot names are `<screen>-<scheme>-<browser>-<width>.png`.

Which runs select the screenshot tests: the cases carry the `shots` marker. `final`, `full` and
`--browser` call `scripts/dev/ui_changed.py` once before the jobs. It compares the working tree with
the merge base of `base_ref` in [scripts/dev/ui-paths.toml](../scripts/dev/ui-paths.toml) (`origin/master`).
`KATA_UI_BASE_REF` overrides `base_ref` for one run. The settings file also lists the UI paths
(`ui_paths`: the extension build inputs, `tests/browser/`, the browser requirements and the selector
with its settings) and the shared style paths (`shared_style_paths`).

- A UI file changed: the screenshot tests run.
- No UI file changed: they are not selected, and the run prints `check-all: screenshot tests not selected: no UI change`.
- The diff cannot be decided (the base ref does not exist, git fails, HEAD is the merge base with a clean tree, or the settings file cannot be read): they run anyway, and the review file says `scope: all`.

The pictures land in `<shots_dir>/<short HEAD sha>`. `shots_dir` is `~/.local/state/kata/shots` in the settings file. The folder also holds `REVIEW.txt`: `scope: all` when a shared style file changed or the diff cannot be decided; otherwise `scope: changed` followed by the changed UI files. A caller that sets `KATA_BROWSER_SHOTS_DIR` gets its own folder, and the tests run into it without the selection. If the selector cannot run, the tests run and save nothing. The merge gate `--merge` runs none of them.

Review rule: before merge, a reviewer reads the pictures of every changed screen. In the review file, `scope: all` means every screen in the shot plan needs a read.

A new or changed screen goes into the shot plan `tests/browser/shot_screens.json` (its `screens` list) in the same change.

The screen ids in the shot plan are `signin`, `home`, `scan-idle`, `scan-running`, `scan-done`, `scan-done-partial`, `scan-failed`, `scan-failed-noreason`, `scan-failed-no-engine`, `scan-failed-server-down`, `results`, `settings`, `settings-home`, `local-model-ok`, `local-model-failed`, `server-down`, `courses`, `course-detail`, `tracks`, `track-detail`, `exam`, `settings-sites`, `settings-jokes`, `settings-appearance`, `settings-cloud-key`, `settings-transcripts`, `ignored-list`, `signout-confirm`, `pin`, `pin-collapsed`, `card-main`, `page-changed`, `signed-out`, `conn-detail`, `offline-queue`, `settings-connection`, `settings-allowlist`, `scan-results`, `review`, `card-scan`, `card-summary`, `card-scan-done`, `card-summary-filled`, `card-quiz`, `card-assistant`, `card-daily`, `card-explain-back`, `card-study-quiz`, `card-calibrate`, `course-generate`, `course-page`, `list-detail`, `list-edit`, `list-delete`, `course-regenerate`, `quiz-run`, `quiz-run-loading`, `track-create`, `source-add`, `source-confirm-tree`, `exam-result-entry`, `focus-confirm`, `joke-cloud`, `failure-pending`, `hl-hover-menu`, `hl-which-one`, `block-menu`, `image-pin-menu`, `inline-quiz-pin`, `list-picker`, `em-switch`, `em-pin`, `em-result`, `em-proposals`, `em-error`, `em-unreadable`, `em-import`.

## Postgres for tests

```
scripts/dev/pg.sh start     # create and start (local binaries, else Docker)
eval "$(scripts/dev/pg.sh env)"
.venv/bin/python -m pytest tests
scripts/dev/pg.sh stop
```

The server listens on `127.0.0.1` only, with trust authentication, role and database
`kata_dev`. It is a throwaway server, never one with real data: `scripts/dev/pg.sh start` applies
[scripts/dev/pg_fast.sql](../scripts/dev/pg_fast.sql), which turns off `fsync`, `synchronous_commit` and
`full_page_writes`. The role is allowed to create databases because the tests copy a scratch one from a
migrated template for each test. Configuration comes from [config/kata.example.toml](../config/kata.example.toml) plus `KATA_*` environment
overrides, which `pg.sh env` prints; no config file is copied or generated. The `[exam_mode]` section (five limits) is in the same two files.

The test config [config/kata.test.toml](../config/kata.test.toml) is committed. It is the example config with the database on port 54329 and synthetic values. The database password variable (`KATA_DATABASE_PASSWORD`, named by `password_env`) has its value in the environment only, and per-machine settings are `KATA_<SECTION>_<KEY>` environment overrides; neither goes into a committed config file.

| Variable | Default | Meaning |
|---|---|---|
| `KATA_PG_PORT` | `54329` | Port of the throwaway server |
| `KATA_PG_DIR` | `~/.local/state/kata/pg` | Data directory (local mode) |
| `KATA_PG_MODE` | auto | `local` or `docker` |
| `KATA_PG_IMAGE` | `postgres:19` | Docker image |

## Deployment checks

The VM stack (Dockerfile, compose, provisioning) has its own runbook: [`deployment.md`](deployment.md). The local deploy command, [scripts/dev/deploy-web.sh](../scripts/dev/deploy-web.sh), ships `origin/master` to the VM. The hypervisor backs up the VM; see Backup in that runbook. Its scripts are tested in `tests/scripts/` (`test_*.py` for provision, stack, image rules and Caddyfile) with no network and no real VM; [scripts/deploy/validate_stack.py](../scripts/deploy/validate_stack.py) needs `docker compose` on the PATH.

## Public-words check

Run `scripts/dev/check-public-words.sh` to check the public-words gate on this checkout. The word list lives in the git-ignored workspace config file, which a job worktree does not have; the script copies it from the main checkout for the run and removes the copy afterwards, so a worktree and the main checkout give the same hits.

## Dev stub Ollama (dev and test only)

[scripts/dev/stub_ollama.py](../scripts/dev/stub_ollama.py) plays a local model server on 127.0.0.1 for dev and tests. It has no command line: load the file by path and start the `StubOllama` class as a context manager, with the mode as its `mode` argument. [tests/e2e/relay_stub_support.py](../tests/e2e/relay_stub_support.py) shows the load.

Modes: `ok` (fixed or JSON replies that the worker parses), `garbage` (a body that is not JSON), `reasoning` (empty content with a reasoning field), `error500` (a 500 with a JSON error), `slow` (holds the reply until the test sets the slow gate). A client can pick a mode per request with the `X-Stub-Mode` header.

`scripts/dev/check-all.sh --relay` runs the relay stub end-to-end files against this stub.

## Coding guidelines

Per-language guideline files that agents follow when they edit code: `python.md` for Python, `typescript.md` for TypeScript, and `base.md` for all languages. They sit in the shared practices folder (`practices/guidelines/`), not in this repo.

## Notes

- The tests that start the API with real tokens use the real clock; do not pin them to a fixed
  date.
- End-to-end tests need `node` and `npm ci` in `extension/`; without them they fail with a
  message that says so.
- Track tests ([test_api_tracks.py](../tests/core/test_api_tracks.py)) run in the normal pytest step.

The `[trainer]` open-link keys are no longer in [config/kata.example.toml](../config/kata.example.toml) (removed with the signed open link). The `[learn_api]` path templates use `/api/v1/courses/{course}/...` and the bundle caps are `bundle_max_files`, `bundle_max_file_bytes` and `bundle_max_total_bytes`. The `[learn_api]` scopes, audience and resource default to empty, and `open_url_template` is `https://learn.invalid/courses/{learn_course_id}/`. `[oidc] audiences` is an empty list in both files.

The kata proxy in [deploy/compose.yaml](../deploy/compose.yaml) publishes on `KATA_PUBLIC_PORT` (default 9443, container port 443); `check_compose` in [scripts/deploy/validate_stack.py](../scripts/deploy/validate_stack.py) enforces it ([tests/scripts/test_validate_stack.py](../tests/scripts/test_validate_stack.py)).