# UI fields audit (a134) - partial on C1b prose fields; read-only, no files changed

**C1a. Strings unused by `extension/src` (19 of 76 exports in `extension/src/ui/strings.ts`).** Counted by name across `extension/src` (excluding `strings.ts`) and `extension/tests`.
- 8 with zero references anywhere: `TEXT_TRACKS_TAB` 522, `TEXT_TRACK_CREATE` 546, `TEXT_TRACK_DETAIL` 557, `TEXT_EM_SWITCH` 822, `TEXT_EM_PIN` 827, `TEXT_EM_UNREADABLE` 832, `TEXT_EM_RESULT` 836, `TEXT_EM_ERROR` 852.
- 11 test-only (used as expected text in `extension/tests/*.test.ts`, e.g. `uiOverlay.test.ts:5`, `uiCourses.test.ts:8`): `TEXT_HL_HOVER_MENU` 115, `TEXT_HL_WHICH_ONE` 137, `TEXT_BLOCK_MENU` 151, `TEXT_LIST_PICKER` 198, `TEXT_REVIEW` 275, `TEXT_COURSES_TAB` 342, `TEXT_LIST_DELETE` 417, `TEXT_COURSE_DETAIL` 440, `TEXT_COURSE_REGENERATE` 452, `TEXT_IGNORED_LIST` 704, `TEXT_EM_PROPOSALS` 846.

**C1b. Inventory fields vs code: partial.** 108 field entries in `extension/tests/fixtures/screen-inventory.json`. Only identifier-named fields checked.
- Rendered (camel-case equivalent found): `server_up` → `serverUp` (`extension/src/ui/panel/connection.ts` lines 10, 35, 44; `settingsPages.ts` lines 28, 41); `new_concept_count` → `newConceptCount` (`extension/src/ui/overlay/quizPin.ts` lines 14, 32); `focus_on` → `focusOn` (`extension/src/ui/card/cardMain.ts` line 35); `focus_ends_at` → `focusEndsAt` (`extension/src/ui/card/focus.ts` line 28).
- No identifier match in `extension/src`: `unsynced_count`, `sync_result`, `top_gaps`, `auth_state`, `oidc_tokens`, `auto_end_hours`, `jokes_on`, `learning_start_step`. Not proof of absence; differently named code not searched.
- Not done: the ~80 prose fields, and "rendered fields without an inventory entry".

**C1c. Empty, loading, error, offline states per screen: keyword-level only.** The inventory lists states for 44 of 54 screens. Module-level keyword hits (empty, loading, error, offline) were checked per screen module, not per line; a shared helper (`extension/src/ui/panel/statusText.ts`) may cover states not matched here.
- Listed states with no keyword hit in the screen's module (30 screens): `signin` (loading; `signin.ts`); `conn-detail` (error, offline; `connection.ts`); `pin` (offline; `card/pin.ts`); `card-main` (empty, offline; `cardMain.ts`); `card-scan` (loading, offline); `card-summary` (empty, offline); `hl-which-one` (offline; `overlay/whichOne.ts`); `list-picker` (offline; `overlay/listPicker.ts`); `review` (empty, loading, offline; `panel/review.ts`); `courses-tab` (loading, offline; `panel/coursesTab.ts`); `list-detail` (loading, offline; `panel/listDetail.ts`); `list-edit` (offline; `panel/listEdit.ts`); `list-delete` (offline; `panel/listDelete.ts`); `course-generate` (loading; `panel/courseGenerate.ts`); `course-detail` (loading; `panel/courseDetail.ts`); `course-regenerate` (loading; `panel/courseDetail.ts`); `course-page` (loading, offline; `panel/coursePage.ts`); `quiz-end` (offline; `panel/quizEnd.ts`); `exam-run` (loading, offline; `panel/examRun.ts`, unmounted); `exam-result` (loading, offline; `panel/examResult.ts`); `source-add` (loading, offline; `panel/sourceAdd.ts`); `source-confirm-tree` (loading; `panel/sourceConfirm.ts`); `exam-result-entry` (offline; `panel/examEntry.ts`); `exam-result-proposals` (empty, offline; `panel/examProposals.ts`); `settings-home` (error, offline; `panel/settingsHome.ts`); `settings-connection`, `signout-confirm`, `settings-jokes`, `settings-allowlist` (offline; `panel/settingsPages.ts`); `page-changed` (loading, offline; `overlay/pageChanged.ts`).
- Other 14 listed-state screens have a keyword hit for every listed state: `signed-out`, `offline-queue`, `hl-hover-menu`, `block-menu`, `image-pin-menu`, `inline-quiz-pin`, `scan-results`, `summary-panel`, `quiz-run`, `track-create`, `track-detail`, `tracks-tab`, `settings-sites`, `ignored-list`.
- 10 screens list no states: `pin-collapsed`, `focus-confirm`, `joke-cloud`, `settings-appearance`, `em-switch`, `em-pin`, `em-unreadable`, `em-result`, `em-proposals`, `em-error`.

**Unmounted (not stale).** `exam-run` → `panel/examRun.ts` (knip-baseline `extension/tools-js/knip-baseline.txt`; `docs/roadmap.md` line 25). `exam-result`, `course-page`, overlays: listed unmounted in `.notes/later.md` line 55. Their importers exist (`overlayHost.ts` lines 14–17; `sidepanel.ts` line 19 via `screens.ts` line 129); runtime mount not verified.

**Owner decisions (C2)**
1. Delete the 8 zero-reference `TEXT_*` arrays (lines in C1a)? Yes or no.
2. Keep or delete the 11 test-only arrays? Deleting needs test edits.
3. Write loading, empty, error or offline copy for the 30 screens above, or mark them "no state needed"?
4. Keep `panel/examRun.ts` unmounted (knip baseline entry) or delete it?

**DOCS-STALE:** `docs/development.md` line 100 - says "5 unmounted modules"; `extension/tools-js/knip-baseline.txt` lists 4.

**C3.** Every row above cites a file and line. Test: not run (read-only task).
