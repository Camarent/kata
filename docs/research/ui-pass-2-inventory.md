# UI pass 2 inventory

Scope: what the extension already shows for background jobs, quizzes and concept aliases, and the status of the 21 findings of the agent UI review of 2026-12-12 (`docs/research/ui-review-2026-12-12.md`). Read-only: no code change. Symbols are named, not cited by line.

Status rule: a finding is "fixed" only when a closing row or the proving symbol shows the fix. Otherwise it is "open", and the row names the symbol or the closing row that shows the reported state. Evidence read: the ui-gaps-3 closing report (`closing-report.md`, git-ignored, read in the main checkout's design-conformance work folder), and the 390 fixture `tests/fixtures/ui-gaps-3/closing-report-update.md`. The fixture covers 390 cells only; the closing report holds the screen rows.

## C1: review findings

| # | Screen | Sev | Status | Proving symbol or note | Stage task |
|---|---|---|---|---|---|
| 1 | float cards, dark heading colour | Major | open | closing rows card-summary (Major) and card-scan (Minor), both open; `CARD_RULES_CSS` in `extension/src/ui/cardCss.ts` | none listed |
| 2 | float theme inconsistent | Minor | open | closing row card-main (open: dark card in light colours); `CARD_RULES_CSS` in `extension/src/ui/cardCss.ts` | none listed |
| 3 | block-menu, list-picker heading overlaps "Quiz this section" | Major | open | `QuizPin` in `extension/src/ui/overlay/quizPin.tsx` keeps "Quiz this section" (closing unapproved strings); closing row list-picker (Minor, open) | none listed |
| 4 | hl-hover-menu covers content | Minor | open | `renderHlMenu` in `extension/src/ui/overlay/hlMenu.ts`; closing row hl-hover-menu (needs backend) | none listed |
| 5 | em-proposals: concept name and state run together | Major | open | `renderExamModeProposals` in `extension/src/ui/panel/examModeProposals.tsx`; closing row em-proposals: "overlapping texts" | task-2 |
| 6 | dark action buttons low separation | Minor | open | closing row exam-result-entry (Minor, open); em-proposals row (overlapping texts) | none listed |
| 7 | em-result radios, unlabelled score input | Major | open | `renderExamModeResult` in `extension/src/ui/panel/examModeResult.tsx`; closing row em-result: lacks the Suggestions and Picked by hand texts | none listed |
| 8 | em-unreadable covers floating pin | Major | open | `ExamUnreadable` in `extension/src/ui/panel/examModeUnreadable.tsx`; closing row em-unreadable (No reference, built shot only) | none listed |
| 9 | course-generate faint checkbox, unlabelled input | Minor | open | `renderCourseGenerate` in `extension/src/ui/panel/courseGenerate.tsx`; closing row course-generate (Major, open: unlabelled title input) | none listed |
| 10 | course-detail button rows at 390 | Minor | open | closing row course-detail (Minor, open: "Delete course" and "Change start" unapproved) | none listed |
| 11 | settings home not captured | UNCLEAR | open | `renderSettingsHome` in `extension/src/ui/panel/settingsHome.tsx`; closing row settings-home: the shot still shows the Models page | none listed |
| 12 | settings-appearance dim segments | Minor | open | closing row settings-appearance (Minor, open) | none listed |
| 13 | signout-confirm contrast and plural | Major / Minor | open | `renderSignOutConfirm` in `extension/src/ui/panel/settingsAccount.tsx`; closing row signout-confirm (Minor, open); "1 marks are not synced" in unapproved strings | none listed |
| 14 | destructive buttons look neutral | Minor | open | `renderSettingsConnection` in `extension/src/ui/panel/settingsAccount.tsx`; closing row settings-connection (Minor, open); "Change server" and "Disconnect" in unapproved strings | none listed |
| 15 | server-down chip on sign-in | Minor | open | `renderConnection` ("Server down" chip, unapproved); closing row signed-out (Minor, open) | none listed |
| 16 | track card "Progress:" empty | Minor | open | `goalProgressText` in `extension/src/trackViews.ts`; closing rows tracks-tab and track-detail (needs backend, open) | task-5 |
| 17 | review search field, filter row | Minor | open | `renderReview` in `extension/src/ui/panel/review.ts`; closing row review (Major, open: "unstyled search input") | none listed |
| 18 | scan-failed order and generic error | Minor | open | `renderScanStrip` in `extension/src/ui/panel/scanStrip.ts`; closing row failure-pending (lacks the failure texts); `failureMessage` in `extension/src/ui/failureMessages.ts` | task-4 |
| 19 | scan-done row actions large | Polish | open | `renderScanStrip` in `extension/src/ui/panel/scanStrip.ts` (draws the done state); closing row scan-results (Major, open) is a different screen | none listed |
| 20 | joke card flush under scan card | Minor | open | `JokeCloud` in `extension/src/ui/card/jokeCloud.tsx`; closing row joke-cloud (Minor, open) | task-6 |
| 21 | panel header wraps at 390 | Minor | open | `renderConnection` in `extension/src/ui/panel/connection.tsx` renders the header row; no closing row: not captured by the closing report | none listed |

Counts: 21 findings. Fixed: 0. Open with a proving symbol or closing row: 1 to 21 (21 has a symbol and no closing row). Row 19 is open with the proving symbol `renderScanStrip`; its closing row is scan-results, a different screen. The closing report shows no review finding as fixed.

Not verified by the review (carried to the closing report): tab order, focus rings, dead controls, real 390 width comparison.

## C2: Jobs, Quizzes, Aliases

### Jobs

- Shown: scan job state in the panel. `renderScanStrip` (`extension/src/ui/panel/scanStrip.ts`) draws running, done, stopped and failed states, "chunk n of m", provider and model, a Stop button while running, and a Retry button and per-chunk failure rows when failed. Scan progress reaches the page through the `scan:progress` message (`extension/src/sidepanelBoot.ts`).
- Shared job text: `extension/src/ui/panel/statusText.ts` and `extension/src/ui/failureMessages.ts` hold job and failure text. Not read in full for this inventory.
- Missing: no panel-wide list of background jobs. No UI reaches running work outside the scan strip.
- Offline queue (not-synced marks): shown by `renderOfflineQueue` (`extension/src/ui/panel/offlineQueue.tsx`). Reached from the connection panel's show-queue button (`extension/src/ui/panel/connection.tsx`, shown only when unsynced marks exist), which calls `onShowQueue` (`extension/src/sidepanelHandlers.ts`); that handler loads the pending marks. Missing: the closing row offline-queue says Unreachable and "no handler sets onShowQueue", but `onShowQueue` is in the handler object (`extension/src/sidepanelHandlers.ts`), so that claim is stale; no built shot file was taken; the server-down state has no Show unsynced marks control (closing row conn-detail).
- Quiz source job (`quiz.fetch`, queued by a 202 from `POST /quiz/sources`): `addQuizSource` in `extension/src/coreClientTracks.ts` and the panel message `panel:addQuizSource` exist. No UI caller (see Aliases check below for the same test). The job runs with no screen to show it.

### Quizzes

- Section quiz pin: `QuizPin` in `extension/src/ui/overlay/quizPin.tsx`, mounted by `attachQuizPin` in `extension/src/overlayHost.ts`. Shown when the block's bottom is in view and the block has at least one new concept. Hidden in focus mode and exam mode. Start sends `panel:miniQuiz`.
- Gaps: no dismiss control in `QuizPin`; it returns null only in focus, blocked or zero-new states. The count text is a fixed string (`TEXT_INLINE_QUIZ_PIN` in `extension/src/ui/strings.ts`), not the real question count. No size threshold: one new concept shows the pin.
- Mini quiz: `miniQuiz` in `extension/src/coreClientTracks.ts`; screens `renderQuizRun` and `renderQuizEnd` (`extension/src/ui/panel/quizRun.tsx`, `extension/src/ui/panel/quizEnd.tsx`).
- Entry points: the card "Quiz" button (`extension/src/ui/card/cardMain.tsx`, opens the panel), the track detail quiz button (`extension/src/ui/panel/trackDetail.tsx`), and the review "Quiz me" action (`extension/src/ui/panel/review.ts`).

### Aliases

- Shown: page hover menu. `hlMenu.ts` (`extension/src/ui/overlay/hlMenu.ts`) reads `alsoKnownAs` from the highlight result and shows "Also known as:" with Undo. The strings "Also written" and "In lists" are in `extension/src/ui/strings.ts`.
- Missing: the review proposals row (`renderExamModeProposals`) and the review list show no alias.
- `listConceptAliases` and `addConceptAlias`: the core client calls exist (`extension/src/coreClientLibrary.ts`), the background handlers exist (`extension/src/backgroundBackendLibrary.ts`), and the panel handlers `onListConceptAliases` and `onAddConceptAlias` are wired (`extension/src/sidepanelHandlers.ts`, `extension/src/types.ts`).
- UI caller check: `onListConceptAliases` and `onAddConceptAlias` have no caller under `extension/src/ui/` or in the panel screens. Only the wiring and the boot tests use them. Result: no screen can list or add aliases.
- `onAddQuizSource` check: defined in `extension/src/sidepanelHandlers.ts` and `extension/src/types.ts`; no caller under `extension/src/ui/`. Result: no screen can add a quiz source.

## C3: screens and shots

Shot names are `<screen>-<scheme>-chrome-<width>.png`, from the screen list of the shot harness (`tests/browser/shot_screens.json`, read only). Sizes: 1280 and 390. Firefox files use the same set with `firefox` in the name. 57 screens.

| screen | light 1280 | dark 1280 | light 390 | dark 390 |
|---|---|---|---|---|
| signin | signin-light-chrome-1280.png | signin-dark-chrome-1280.png | signin-light-chrome-390.png | signin-dark-chrome-390.png |
| home | home-light-chrome-1280.png | home-dark-chrome-1280.png | home-light-chrome-390.png | home-dark-chrome-390.png |
| scan-running | scan-running-light-chrome-1280.png | scan-running-dark-chrome-1280.png | scan-running-light-chrome-390.png | scan-running-dark-chrome-390.png |
| scan-done | scan-done-light-chrome-1280.png | scan-done-dark-chrome-1280.png | scan-done-light-chrome-390.png | scan-done-dark-chrome-390.png |
| scan-failed | scan-failed-light-chrome-1280.png | scan-failed-dark-chrome-1280.png | scan-failed-light-chrome-390.png | scan-failed-dark-chrome-390.png |
| results | results-light-chrome-1280.png | results-dark-chrome-1280.png | results-light-chrome-390.png | results-dark-chrome-390.png |
| settings | settings-light-chrome-1280.png | settings-dark-chrome-1280.png | settings-light-chrome-390.png | settings-dark-chrome-390.png |
| settings-home | settings-home-light-chrome-1280.png | settings-home-dark-chrome-1280.png | settings-home-light-chrome-390.png | settings-home-dark-chrome-390.png |
| local-model-ok | local-model-ok-light-chrome-1280.png | local-model-ok-dark-chrome-1280.png | local-model-ok-light-chrome-390.png | local-model-ok-dark-chrome-390.png |
| local-model-failed | local-model-failed-light-chrome-1280.png | local-model-failed-dark-chrome-1280.png | local-model-failed-light-chrome-390.png | local-model-failed-dark-chrome-390.png |
| server-down | server-down-light-chrome-1280.png | server-down-dark-chrome-1280.png | server-down-light-chrome-390.png | server-down-dark-chrome-390.png |
| courses | courses-light-chrome-1280.png | courses-dark-chrome-1280.png | courses-light-chrome-390.png | courses-dark-chrome-390.png |
| course-detail | course-detail-light-chrome-1280.png | course-detail-dark-chrome-1280.png | course-detail-light-chrome-390.png | course-detail-dark-chrome-390.png |
| tracks | tracks-light-chrome-1280.png | tracks-dark-chrome-1280.png | tracks-light-chrome-390.png | tracks-dark-chrome-390.png |
| track-detail | track-detail-light-chrome-1280.png | track-detail-dark-chrome-1280.png | track-detail-light-chrome-390.png | track-detail-dark-chrome-390.png |
| exam | exam-light-chrome-1280.png | exam-dark-chrome-1280.png | exam-light-chrome-390.png | exam-dark-chrome-390.png |
| settings-sites | settings-sites-light-chrome-1280.png | settings-sites-dark-chrome-1280.png | settings-sites-light-chrome-390.png | settings-sites-dark-chrome-390.png |
| settings-jokes | settings-jokes-light-chrome-1280.png | settings-jokes-dark-chrome-1280.png | settings-jokes-light-chrome-390.png | settings-jokes-dark-chrome-390.png |
| settings-appearance | settings-appearance-light-chrome-1280.png | settings-appearance-dark-chrome-1280.png | settings-appearance-light-chrome-390.png | settings-appearance-dark-chrome-390.png |
| ignored-list | ignored-list-light-chrome-1280.png | ignored-list-dark-chrome-1280.png | ignored-list-light-chrome-390.png | ignored-list-dark-chrome-390.png |
| signout-confirm | signout-confirm-light-chrome-1280.png | signout-confirm-dark-chrome-1280.png | signout-confirm-light-chrome-390.png | signout-confirm-dark-chrome-390.png |
| pin | pin-light-chrome-1280.png | pin-dark-chrome-1280.png | pin-light-chrome-390.png | pin-dark-chrome-390.png |
| pin-collapsed | pin-collapsed-light-chrome-1280.png | pin-collapsed-dark-chrome-1280.png | pin-collapsed-light-chrome-390.png | pin-collapsed-dark-chrome-390.png |
| card-main | card-main-light-chrome-1280.png | card-main-dark-chrome-1280.png | card-main-light-chrome-390.png | card-main-dark-chrome-390.png |
| page-changed | page-changed-light-chrome-1280.png | page-changed-dark-chrome-1280.png | page-changed-light-chrome-390.png | page-changed-dark-chrome-390.png |
| signed-out | signed-out-light-chrome-1280.png | signed-out-dark-chrome-1280.png | signed-out-light-chrome-390.png | signed-out-dark-chrome-390.png |
| conn-detail | conn-detail-light-chrome-1280.png | conn-detail-dark-chrome-1280.png | conn-detail-light-chrome-390.png | conn-detail-dark-chrome-390.png |
| offline-queue | offline-queue-light-chrome-1280.png | offline-queue-dark-chrome-1280.png | offline-queue-light-chrome-390.png | offline-queue-dark-chrome-390.png |
| settings-connection | settings-connection-light-chrome-1280.png | settings-connection-dark-chrome-1280.png | settings-connection-light-chrome-390.png | settings-connection-dark-chrome-390.png |
| scan-results | scan-results-light-chrome-1280.png | scan-results-dark-chrome-1280.png | scan-results-light-chrome-390.png | scan-results-dark-chrome-390.png |
| review | review-light-chrome-1280.png | review-dark-chrome-1280.png | review-light-chrome-390.png | review-dark-chrome-390.png |
| card-scan | card-scan-light-chrome-1280.png | card-scan-dark-chrome-1280.png | card-scan-light-chrome-390.png | card-scan-dark-chrome-390.png |
| card-summary | card-summary-light-chrome-1280.png | card-summary-dark-chrome-1280.png | card-summary-light-chrome-390.png | card-summary-dark-chrome-390.png |
| card-scan-done | card-scan-done-light-chrome-1280.png | card-scan-done-dark-chrome-1280.png | card-scan-done-light-chrome-390.png | card-scan-done-dark-chrome-390.png |
| card-summary-filled | card-summary-filled-light-chrome-1280.png | card-summary-filled-dark-chrome-1280.png | card-summary-filled-light-chrome-390.png | card-summary-filled-dark-chrome-390.png |
| course-generate | course-generate-light-chrome-1280.png | course-generate-dark-chrome-1280.png | course-generate-light-chrome-390.png | course-generate-dark-chrome-390.png |
| course-page | course-page-light-chrome-1280.png | course-page-dark-chrome-1280.png | course-page-light-chrome-390.png | course-page-dark-chrome-390.png |
| quiz-run | quiz-run-light-chrome-1280.png | quiz-run-dark-chrome-1280.png | quiz-run-light-chrome-390.png | quiz-run-dark-chrome-390.png |
| quiz-run-loading | quiz-run-loading-light-chrome-1280.png | quiz-run-loading-dark-chrome-1280.png | quiz-run-loading-light-chrome-390.png | quiz-run-loading-dark-chrome-390.png |
| track-create | track-create-light-chrome-1280.png | track-create-dark-chrome-1280.png | track-create-light-chrome-390.png | track-create-dark-chrome-390.png |
| source-add | source-add-light-chrome-1280.png | source-add-dark-chrome-1280.png | source-add-light-chrome-390.png | source-add-dark-chrome-390.png |
| exam-result-entry | exam-result-entry-light-chrome-1280.png | exam-result-entry-dark-chrome-1280.png | exam-result-entry-light-chrome-390.png | exam-result-entry-dark-chrome-390.png |
| focus-confirm | focus-confirm-light-chrome-1280.png | focus-confirm-dark-chrome-1280.png | focus-confirm-light-chrome-390.png | focus-confirm-dark-chrome-390.png |
| joke-cloud | joke-cloud-light-chrome-1280.png | joke-cloud-dark-chrome-1280.png | joke-cloud-light-chrome-390.png | joke-cloud-dark-chrome-390.png |
| failure-pending | failure-pending-light-chrome-1280.png | failure-pending-dark-chrome-1280.png | failure-pending-light-chrome-390.png | failure-pending-dark-chrome-390.png |
| hl-hover-menu | hl-hover-menu-light-chrome-1280.png | hl-hover-menu-dark-chrome-1280.png | hl-hover-menu-light-chrome-390.png | hl-hover-menu-dark-chrome-390.png |
| hl-which-one | hl-which-one-light-chrome-1280.png | hl-which-one-dark-chrome-1280.png | hl-which-one-light-chrome-390.png | hl-which-one-dark-chrome-390.png |
| block-menu | block-menu-light-chrome-1280.png | block-menu-dark-chrome-1280.png | block-menu-light-chrome-390.png | block-menu-dark-chrome-390.png |
| image-pin-menu | image-pin-menu-light-chrome-1280.png | image-pin-menu-dark-chrome-1280.png | image-pin-menu-light-chrome-390.png | image-pin-menu-dark-chrome-390.png |
| inline-quiz-pin | inline-quiz-pin-light-chrome-1280.png | inline-quiz-pin-dark-chrome-1280.png | inline-quiz-pin-light-chrome-390.png | inline-quiz-pin-dark-chrome-390.png |
| list-picker | list-picker-light-chrome-1280.png | list-picker-dark-chrome-1280.png | list-picker-light-chrome-390.png | list-picker-dark-chrome-390.png |
| em-switch | em-switch-light-chrome-1280.png | em-switch-dark-chrome-1280.png | em-switch-light-chrome-390.png | em-switch-dark-chrome-390.png |
| em-pin | em-pin-light-chrome-1280.png | em-pin-dark-chrome-1280.png | em-pin-light-chrome-390.png | em-pin-dark-chrome-390.png |
| em-result | em-result-light-chrome-1280.png | em-result-dark-chrome-1280.png | em-result-light-chrome-390.png | em-result-dark-chrome-390.png |
| em-proposals | em-proposals-light-chrome-1280.png | em-proposals-dark-chrome-1280.png | em-proposals-light-chrome-390.png | em-proposals-dark-chrome-390.png |
| em-error | em-error-light-chrome-1280.png | em-error-dark-chrome-1280.png | em-error-light-chrome-390.png | em-error-dark-chrome-390.png |
| em-unreadable | em-unreadable-light-chrome-1280.png | em-unreadable-dark-chrome-1280.png | em-unreadable-light-chrome-390.png | em-unreadable-dark-chrome-390.png |

Shot files are not generated by this task: the names above are the harness names, and the files come from the shot run.
