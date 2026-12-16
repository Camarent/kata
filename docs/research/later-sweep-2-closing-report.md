# Later sweep 2: closing report

This report closes the agent-fixable jobs left after the first later sweep. Each row names the job, the entries of the later list it closes, its status, and the evidence: a commit, a symbol or a test name. Statuses:

- **fixed**: the change landed on this branch.
- **already done**: the code was already in place before this sweep; nothing was redone.
- **obsolete**: the code the entry names no longer exists.
- **partly**: part of the job landed; the rest is named in the row.
- **owner-only**: needs an owner decision, a secret or a real host; not in this sweep.

Entry numbers (L...) are the line numbers of the later list, as named in the triage note of the sweep (master 3733db11).

## Jobs

| Job | Later-list entries closed | Status | Evidence |
| --- | --- | --- | --- |
| Lesson-check benchmark removal | L348 | fixed | Commit 95f42b30 deletes `scripts/bench/` (lesson_check_bench.py, scoring.py, cases.json), the two bench test files and the whitelist entry. Commit 8d9b8724 drops the mentions in the architecture, decisions and test-speed docs. A tree scan finds no `scripts/bench` or `lesson_check_bench` reference. The commit subject of 95f42b30 names the vulture whitelist only; the benchmark removal is in its body of changes. |
| C13: ship.sh keeps an existing VM host file | L46, L179, L283, L303 | already done (docs fixed here) | `check_vm_host_config_keys` in the ship script; test `test_vm_host_config_missing_key_refuses_and_lists_it` in tests/scripts/test_ship.py (the ssh call is stubbed). Commit 00aa2218 documents the host-key refusal in the deployment doc. |
| C14: auto-deploy unit hand edits | L68 | already done | Commit 908a06fd carries the hand edits into deploy/local/kata-auto-deploy.service; the unit-text test is in tests/scripts/test_install_auto_deploy.py. |
| Dependency bump (replaces the stale Dependabot pull request) | not a later-list line | fixed | Commit 19d5b8ff: `psycopg[binary]==3.3.10` and `uvicorn==0.56.0` in pyproject.toml, lock file regenerated, research note updated. |
| C10: module docs name missing paths | L353 | fixed | Commit 05b1c766 drops the stale paths and qualifies the secrets and dist paths in the config, core, deploy and extension module docs. The link test tests/foundation/test_readme_links.py passes. |
| C11: public-words check red and non-deterministic | L309, L352, L353 | fixed | Commit 8533b8e7 clears the hits in the scripts and tests named in the triage note and adds baseline lines. Commit 021a9a59 adds scripts/dev/check-public-words.sh and pins the unset of the environment word list in tests/scripts/test_check_public_words.py. Cause, as the header of that script states: the word list and skip list come from a git-ignored config file that a job worktree lacks, so its hit set differed from the main checkout's; the script copies that file from the main checkout when the worktree has none. Test tests/foundation/test_public_wording.py passes (6 tests). |
| C8: explain `anthropic_addon` in prose | L131 | obsolete | The provider module (worker/kata_worker/providers/addon_cloud.py) was deleted; the providers package has no such file. The configuration doc already explains `anthropic_addon` in prose. |
| C9: add-on spike doc says no OLLAMA_ORIGINS | L73 | fixed | Commit 5d92e98e corrects the claim in docs/research/addon-local-model-spike.md. The 403 fix test itself is owner-only (L55, needs a real model host). |
| C12: release doc names a stale version | L43 | partly | Commit 85348081 changes docs/release.md. The first section, "Version", still names the first release `v0.1.0` as history, and the step-2 example in "Tag triggers the release workflow" still names `v0.1.0`; the row does not claim that no 0.1.x string remains in docs. |
| C15: test-speed report nits | L150, L151 | fixed | Commit 85348081 writes the extension coverage as 93.02 % in the report tables; the phrase "lower bound: postinstall scripts skipped" is in docs/test-speed-report.md. |
| C1: pin listener attached before the store read | L158 | already done | Test `collapse and the icon press made while the stored position is still loading open the card` in extension/tests/uiPin.test.ts, with `mountPin` in extension/src/ui/card/pin.tsx. Added by commit 3733db11, before this sweep. |
| C2: vitest for panelFallback | L224 | already done (docs claim check not done) | Commit 3aa7ff98 adds extension/tests/panelFallback.test.ts (151 lines) with one panel tab per window. The test `when the browser has no panel URL, nothing opens and nothing is stored` covers the no-URL case only. The refused openPanel path is covered in extension/tests/backgroundPanel.test.ts, in the `card:openPanel message wiring` block, by the test that starts `when sidebarAction.open rejects without a user input handler`. The check of docs/modules/extension.md lines 16 and 186 against code is not done in this sweep. |
| C3: merge exact clones among fetch wrappers | L128 | fixed | The current home is the function `panelSend` in its own leaf module of the same name, extension/src/panelSend.ts. One function replaces the two former exact clones: the earlier `panelSend` in the sidepanelHandlers module and the course write wrapper from commit 48946f0a. The audit fix of this stage folds them. jscpd re-run not shown: the clone list was not re-checked. |
| C5: one test per exclusive scan-strip button condition | L324 | fixed | Commit ec708483 adds extension/tests/scanStripButtons.test.ts, one test per button condition (for example `Retry scan is absent on a partial failure ...`). |
| C4: fold the sort handlers (optional) | L127 | partly | Commit dd7c5c56 pins the review sort revert when click B fails with click A pending in extension/tests/sidepanelHandlers.test.ts. The fold of `onSortTracks`, `onSortCourses`, `onReviewSort` and `onReviewQuiz` was skipped (optional, low value). |
| Browser failure artifacts | not a later-list line (new task) | fixed | Commit 3d526808 adds `failure_artifacts` in tests/browser, the `pytest_runtest_makereport` hook in tests/browser/conftest.py, the git-ignored folder in .gitignore and the unit test tests/scripts/test_browser_failure_artifacts.py. Commit 290b426c adds the upload step with `if: failure()` in the browser job and its workflow test. |

## Owner-only and queued entries (not in this sweep)

Left as the triage note names them: the store listing, key rotation, real browser and real model checks, the VM steps, the Postgres upgrade route, the browser-tier items (L342 to L344, L66, L71, L121, L137, L139, L141, L154 to L156) and the source-read route (L297, L298, L300). The pipeline items (D list) belong to the pipeline's own notes, not to this repo.

## Open after this sweep

- C12: the first section of docs/release.md still names `v0.1.0`.
- C2: the docs/modules/extension.md claims at lines 16 and 186 against code.
- C4: the optional sort fold.
