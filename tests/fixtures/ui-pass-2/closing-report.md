# Closing report: UI gaps of the newly comparable screens

Built shots retaken after the fixes for account, lists and scan only (task-14); study, tracks and overlay were not retaken. Light and 1280 are compared against the reference. Dark: compared where a dark reference shot and a built dark shot exist, by the break check in the compare file named in each row; the Screens rows say where a dark theme gap was found. The 1280 dark pairs of review, card-scan, scan-results and card-summary were checked in the closing pass: review applies the dark theme with no dark-only gap; card-scan and card-summary draw the title in dark text on the dark card; scan-results is drawn on a light background, so the dark theme is not applied. 390: compared where a 390 reference shot and a built 390 shot exist, by the same break check. The reference 390 shots are not recoverable: each is the prototype page chrome with the panel cut off (verified on signin, card-main, courses-tab and review; the other 390 reference shots by inference), so the built 390 shot is checked against the 1280 reference content and not retaken via tests/browser/proto_shots.py. No 390 reference shot exists for em-* and failure-pending; the rows without a built shot stay n/a with their cause.

Rows: 55, one per screen of screen-inventory.json.
Verdict counts: Confirmed 0; Minor 26; Major 4; Blocker 0; Unreachable 7; Superseded 1; needs backend 10; No reference 7.

The UI is not declared finished. Open rows are listed under Open rows.

## Screens

| screen | reference shot | built shot | verdict | light | dark | 1280 | 390 | note |
|---|---|---|---|---|---|---|---|---|
| signin | reference/signin-light-1280.png | built-proto/signin-light-chrome-1280.png | Superseded | compared | compared: break check in compare-account.md | compared | compared against 1280 reference content: reference 390 shot cuts off the panel; built 390 checked by break check (compare-account.md) | Code field, Device label and "Where do I get a code?" are superseded by decision 1; renderSignIn in signin.tsx |
| signed-out | reference/signed-out-light-1280.png | built-proto/signed-out-light-chrome-1280.png | Minor | compared | compared: break check in compare-account.md | compared | compared against 1280 reference content: reference 390 shot cuts off the panel; built 390 checked by break check (compare-account.md) | not fixed: renderSignedOut and signInFailureText in signin.tsx draw no "Signed out" heading, put Sign in above the note, and add an "Unexpected error." line |
| conn-detail | reference/conn-detail-light-1280.png | built-proto/conn-detail-light-chrome-1280.png | Minor | compared | compared: break check in compare-account.md | compared | n/a: not recoverable: no css rule or test names conn-detail at 390 px | not fixed: renderConnectionDetail in connection.tsx (server-down state) has no Show unsynced marks and no Open settings control; Show unsynced marks needs an onShowQueue handler, which nothing sets |
| offline-queue | reference/offline-queue-light-1280.png | offline-queue (registry, test_shots_proto_account.py; file not taken) | Unreachable | n/a: no built shot, see note | n/a: no built shot, see note | n/a: no built shot, see note | n/a: no built shot, see note | no route: no handler sets onShowQueue, so renderOfflineQueue in offlineQueue.tsx is never opened; registry built shot offline-queue (test_shots_proto_account.py), file gap: no built shot file was taken, not retaken |
| pin | reference/pin-light-1280.png | built-proto/pin-light-chrome-1280.png | Minor | compared | compared: dark theme not applied: dark shot is byte-identical to light (break check in compare-overlay.md) | compared | compared against 1280 reference content: reference 390 shot cuts off the panel; built 390 checked by break check (compare-overlay.md) | built-proto/pin-light-chrome-1280.png; PinView in pinView.tsx: "N new" chip needs backend (scan results); green dot and label open; dark theme not applied: dark shot is byte-identical to light (break check) |
| pin-collapsed | reference/pin-collapsed-light-1280.png | built-proto/pin-collapsed-light-chrome-1280.png | Minor | compared | compared: dark theme not applied: dark shot is byte-identical to light (break check in compare-overlay.md) | compared | compared against 1280 reference content: reference 390 shot cuts off the panel; built 390 checked by break check (compare-overlay.md) | pin position and page behind differ (built shot is the stub test page, reference is the article); PinView in pinView.tsx; dark theme not applied: dark shot is byte-identical to light (break check) |
| card-main | reference/card-main-light-1280.png | built-proto/card-main-light-chrome-1280.png | needs backend | compared | compared: dark theme not applied to the floating card: dark shot is byte-identical to light (break check in compare-overlay.md) | compared | n/a: not recoverable: no css rule or test names card-main at 390 px | built-proto/card-main-light-chrome-1280.png; CardMain in cardMain.tsx: stat chips and Top gaps need backend (scan `counts`, `topGaps`); dark theme not applied to the floating card: dark shot is byte-identical to light (break check) |
| card-scan | reference/card-scan-light-1280.png | built-proto/card-scan-light-chrome-1280.png | Minor | compared | compared: dark title "Scan page" is dark text on the dark card, nearly invisible; the heading colour does not follow the theme (break check in compare-scan.md) | compared | n/a: not recoverable: no css rule or test names card-scan at 390 px | title and close mark are fixed; not fixed: CardScan in cardScan.tsx draws no logo or status dot and stacks full-width buttons; the shot is still mid-scan, so the done state (found line, Scan again) is not compared (shot harness) |
| card-summary | reference/card-summary-light-1280.png | built-proto/card-summary-light-chrome-1280.png | Major | compared | compared: dark title "Knowledge summary" is dark text on the dark card, nearly invisible; the heading colour does not follow the theme (break check in compare-scan.md) | compared | n/a: not recoverable: no css rule or test names card-summary at 390 px | not fixed: the shot is still the empty state (no scan in the shot harness), so the filled state is not compared; CardSummary in cardSummary.tsx draws no logo, status dot or close mark in the header; keeping the "Knowledge summary" title is a superseding decision; 390 dark: title "Knowledge summary" nearly invisible (break check) |
| focus-confirm | reference/focus-confirm-light-1280.png | built-proto/focus-confirm-light-chrome-1280.png | Minor | compared | compared: break check in compare-overlay.md | compared | n/a: not recoverable: no css rule or test names focus-confirm at 390 px | built-proto/focus-confirm-light-chrome-1280.png; FocusConfirm in focus.tsx: no status dot or close x, static "Ends after" text instead of the select, full-width buttons (open) |
| joke-cloud | reference/joke-cloud-light-1280.png | built-proto/joke-cloud-light-chrome-1280.png | Minor | compared | compared: break check in compare-overlay.md | compared | n/a: not recoverable: no css rule or test names joke-cloud at 390 px | built-proto/joke-cloud-light-chrome-1280.png predates the x close fix (JokeCloud in jokeCloud.tsx); joke text differs by design; not retaken |
| hl-hover-menu | reference/hl-hover-menu-light-1280.png | built-proto/hl-hover-menu-light-chrome-1280.png | needs backend | compared | compared: break check in compare-overlay.md | compared | n/a: not recoverable: no css rule or test names hl-hover-menu at 390 px | built-proto/hl-hover-menu-light-chrome-1280.png; renderHlMenu in hlMenu.ts; breadcrumb, Also written and In lists need backend (ScanConceptItem has no subject path, aliases or list names) |
| hl-which-one | reference/hl-which-one-light-1280.png | built-proto/hl-which-one-light-chrome-1280.png | Minor | compared | compared: break check in compare-overlay.md | compared | n/a: not recoverable: no css rule or test names hl-which-one at 390 px | built-proto/hl-which-one-light-chrome-1280.png; renderWhichOne in whichOne.ts: no breadcrumb under the candidates (open) |
| block-menu | reference/block-menu-light-1280.png | built-proto/block-menu-light-chrome-1280.png | needs backend | compared | compared: break check in compare-overlay.md | compared | compared against 1280 reference content: reference 390 shot cuts off the panel; built 390 checked by break check (compare-overlay.md) | built-proto/block-menu-light-chrome-1280.png; blockMenuBody in blockMenu.ts; the other concept rows need backend (scan `concepts`) |
| image-pin-menu | reference/image-pin-menu-light-1280.png | built-proto/image-pin-menu-light-chrome-1280.png | needs backend | compared | compared: break check in compare-overlay.md | compared | n/a: not recoverable: no css rule or test names image-pin-menu at 390 px | built-proto/image-pin-menu-light-chrome-1280.png; ImageMenu in imageMenu.tsx; image concept rows need backend (scan `concepts` of an image block) |
| inline-quiz-pin | reference/inline-quiz-pin-light-1280.png | built-proto/inline-quiz-pin-light-chrome-1280.png | Minor | compared | compared: break check in compare-overlay.md | compared | compared against 1280 reference content: reference 390 shot cuts off the panel; built 390 checked by break check (compare-overlay.md) | built-proto/inline-quiz-pin-light-chrome-1280.png; renderQuizPin in quizPin.tsx: page-level "Quiz this section" with a "5 questions" line (open; pinned by the inventory fixture) |
| list-picker | reference/list-picker-light-1280.png | built-proto/list-picker-light-chrome-1280.png | Minor | compared | compared: break check in compare-overlay.md | compared | n/a: not recoverable: built shot predates the fixes; no css rule or test names list-picker at 390 px | built-proto/list-picker-light-chrome-1280.png predates the task-13 fixes (renderListPicker in listPicker.ts); code now has radio rows, counts and Add; not retaken |
| scan-results | reference/scan-results-light-1280.png | built-proto/scan-results-light-chrome-1280.png | Major | compared | compared: dark theme not applied: dark shot is drawn on a light background (break check in compare-scan.md) | compared | compared against 1280 reference content: reference 390 shot cuts off the panel; built 390 checked by break check (compare-scan.md) | tab order now matches; not fixed: renderScanResults in scanResults.ts has no Knowledge summary button, no primary Scan page button, no Sort by select, no topic tree or Quiz this topic, draws dark filled mark buttons plus I know this, and a "Scan done" line; the one-concept list is stub data; 390 dark drawn on a light background, dark theme not applied (break check) |
| summary-panel | none | none | Unreachable | n/a: no built shot, see note | n/a: no built dark shot, see note | n/a: no built shot, see note | n/a: no built 390 shot, see note | no route: no caller opens renderSummaryPanel in summaryPanel.ts |
| review | reference/review-light-1280.png | built-proto/review-light-chrome-1280.png | Major | compared | compared: dark theme applied, no dark-only gap (break check in compare-scan.md) | compared | n/a: not recoverable: no css rule or test names review at 390 px | not fixed: renderReview in review.ts draws an unstyled search input, text sort and filter buttons without state icons and no topic cards; the concept count is stub data |
| courses-tab | reference/courses-tab-light-1280.png | built-proto/courses-light-chrome-1280.png | Minor | compared | compared: break check in compare-lists.md | compared | compared against 1280 reference content: reference 390 shot cuts off the panel; built 390 (built-proto/courses-light-chrome-390.png) checked by break check (compare-lists.md): header wraps and the Exam mode switch drops to a second row | tab order and list bullet are fixed; second course and list rows need backend data in the shot stub (no /v1/lists route, so list rows are not compared); CoursesTab in coursesTab.tsx now draws the Name sort key plus a direction button (SortControl, no select); not fixed: no Courses subheading, no concept count line and a plain text version |
| list-detail | reference/list-detail-light-1280.png | none | needs backend | n/a: no built shot, see note | n/a: no built dark shot, see note | n/a: no built shot, see note | n/a: no built 390 shot, see note | ListDetail in listDetail.tsx is now reached by Open list, but no list-items read exists, so concept rows never load (renderCoursesView in sidepanelCoursesView.ts); no built shot |
| list-edit | reference/list-edit-light-1280.png | none | Minor | n/a: no built shot, see note | n/a: no built dark shot, see note | n/a: no built shot, see note | n/a: no built 390 shot, see note | New list now reaches ListEdit in listEdit.tsx; compared by source only (no built shot): not fixed, it draws no "Name a list" heading; Rename on list-detail still has no handler |
| list-delete | reference/list-delete-light-1280.png | none | Unreachable | n/a: no built shot, see note | n/a: no built dark shot, see note | n/a: no built shot, see note | n/a: no built 390 shot, see note | no route: nothing opens renderListDelete in listDelete.tsx |
| course-generate | reference/course-generate-light-1280.png | built-proto/course-generate-light-chrome-1280.png | Major | compared | compared: break check in compare-lists.md | compared | n/a: not recoverable: no css rule or test names course-generate at 390 px | not fixed: renderCourseGenerate in courseGenerate.tsx has no List select (open owner decision), keeps an unlabelled title input and draws Generate not primary; concept names, start select and exam checkbox need backend |
| course-detail | reference/course-detail-light-1280.png | built-proto/course-detail-light-chrome-1280.png | Minor | compared | compared: break check in compare-lists.md | compared | compared against 1280 reference content: reference 390 shot cuts off the panel; built 390 checked by break check (compare-lists.md) | concept rows and the start select need backend (course-concept-start); state chip, Delete course and 390 clipping are fixed; not fixed: CourseDetail in courseDetail.tsx boxes the title, draws the version as plain text and lays the row out in columns |
| course-regenerate | reference/course-regenerate-light-1280.png | none | needs backend | n/a: no built shot, see note | n/a: no built dark shot, see note | n/a: no built shot, see note | n/a: no built 390 shot, see note | now reached from course-detail Regenerate; CourseRegenerate in courseDetail.tsx shows no carried-over or new concept names (needs backend field); compared by source only, no built shot |
| course-page | reference/course-page-light-1280.png | built-proto/course-page-light-chrome-1280.png | needs backend | compared | compared: break check in compare-study.md | compared | n/a: not recoverable: no css rule or test names course-page at 390 px | concept rows need backend (concepts of the course payload); CoursePage in coursePage.tsx; Start exam superseded (no exam route); state chips fixed |
| quiz-run | reference/quiz-run-light-1280.png | built-proto/quiz-run-light-chrome-1280.png | Minor | compared | compared: break check in compare-study.md | compared | n/a: not recoverable: no css rule or test names quiz-run at 390 px | built-proto/quiz-run-light-chrome-1280.png is the loading state; QuizRunScreen in quizRun.tsx draws the question when ready (harness item, ui-gaps-3); tab order fixed in TabBar.tsx, shot predates it |
| quiz-end | reference/quiz-end-light-1280.png | none | Unreachable | n/a: no built shot, see note | n/a: no built dark shot, see note | n/a: no built shot, see note | n/a: no built 390 shot, see note | no built shot; renderQuizEnd in quizEnd.tsx; no route: it has no caller (unreachable.md) |
| exam-run | reference/exam-run-light-1280.png | none | Unreachable | n/a: no built shot, see note | n/a: no built dark shot, see note | n/a: no built shot, see note | n/a: no built 390 shot, see note | no built shot; renderExamRun in examRun.tsx; no route: it is not imported by any screen (unreachable.md) |
| exam-result | reference/exam-result-light-1280.png | built-proto/exam-light-chrome-1280.png | Minor | compared | compared: break check in compare-study.md | compared | n/a: not recoverable: no css rule or test names exam-result at 390 px | built-proto/exam-light-chrome-1280.png predates task-10; ExamResultBody in examResult.tsx now draws concept rows, state chips and Open course items (uiExam.test.ts); shot not retaken |
| tracks-tab | reference/tracks-tab-light-1280.png | built-proto/tracks-light-chrome-1280.png | needs backend | compared | compared: break check in compare-tracks.md | compared | n/a: not recoverable: built shot is empty; no css rule or test names tracks-tab at 390 px | built-proto/tracks-light-chrome-1280.png is empty because the shot stub sends no goal; TrackList in tracksTab.tsx; Last viewed needs backend (last_viewed, decision 4); sort control superseded by decision |
| track-create | reference/track-create-light-1280.png | built-proto/track-create-light-chrome-1280.png | Minor | compared | compared: break check in compare-tracks.md | compared | compared against 1280 reference content: reference 390 shot cuts off the panel; built 390 checked by break check (compare-tracks.md) | built-proto/track-create-light-chrome-1280.png predates the input width fix (`.track-create input` in panelCss.ts); not retaken |
| track-detail | reference/track-detail-light-1280.png | built-proto/track-detail-light-chrome-1280.png | needs backend | compared | compared: break check in compare-tracks.md | compared | n/a: not recoverable: no css rule or test names track-detail at 390 px | built-proto/track-detail-light-chrome-1280.png; TrackFacts in trackDetail.tsx; Last viewed source needs backend (goal source last_viewed, decision 4); sort control fixed (SortControl in Sources) |
| source-add | reference/source-add-light-1280.png | built-proto/source-add-light-chrome-1280.png | Minor | compared | compared: break check in compare-tracks.md | compared | n/a: not recoverable: built shot predates the fix; no css rule or test names source-add at 390 px | built-proto/source-add-light-chrome-1280.png predates the paste box fix (SourceAdd in sourceAdd.tsx); the source-add handlers are still empty, so pasted text is not sent |
| source-confirm-tree | reference/source-confirm-tree-light-1280.png | none | Unreachable | n/a: no built shot, see note | n/a: no built dark shot, see note | n/a: no built shot, see note | n/a: no built 390 shot, see note | no built shot; renderSourceConfirm in sourceConfirm.tsx; no route: it has no caller (unreachable.md) |
| exam-result-entry | reference/exam-result-entry-light-1280.png | built-proto/exam-result-entry-light-chrome-1280.png | Minor | compared | compared: break check in compare-study.md | compared | n/a: not recoverable: no css rule or test names exam-result-entry at 390 px | layout differs (field order and spacing); renderExamEntry in examEntry.tsx, not fixed |
| exam-result-proposals | reference/exam-result-proposals-light-1280.png | none | Unreachable | n/a: no built shot, see note | n/a: no built dark shot, see note | n/a: no built shot, see note | n/a: no built 390 shot, see note | no built shot; renderExamProposals in examProposals.tsx; no route: it has no caller (unreachable.md) |
| settings-home | reference/settings-home-light-1280.png | built-proto/settings-light-chrome-1280.png | Minor | compared | compared: break check in compare-account.md | compared | compared against 1280 reference content: reference 390 shot cuts off the panel; built 390 checked by break check (compare-account.md) | not fixed: the shot still shows the Models page, because _settings in test_shots_panel_scan.py opens Models; renderSettingsHome in settingsHome.tsx is not compared |
| settings-connection | reference/settings-connection-light-1280.png | built-proto/settings-connection-light-chrome-1280.png | Minor | compared | compared: break check in compare-account.md | compared | compared against 1280 reference content: reference 390 shot cuts off the panel; built 390 checked by break check (compare-account.md) | not fixed: renderSettingsConnection in settingsPages.tsx adds Change server and Disconnect, draws plain "label: value" lines and no table or status dot; "This browser" differs from the reference label |
| signout-confirm | reference/signout-confirm-light-1280.png | built-proto/signout-confirm-light-chrome-1280.png | Minor | compared | compared: break check in compare-account.md | compared | compared against 1280 reference content: reference 390 shot cuts off the panel; built 390 checked by break check (compare-account.md) | not fixed: renderSignOutConfirm in settingsPages.tsx draws Cancel dark filled, the reference Cancel is outlined; the unsynced note is a state the reference does not show. Was Confirmed |
| settings-sites | reference/settings-sites-light-1280.png | built-proto/settings-sites-light-chrome-1280.png | Minor | compared | compared: break check in compare-account.md | compared | n/a: not recoverable: no css rule or test names settings-sites at 390 px | site rows need backend (sites list); not fixed: renderSettingsSites in settingsPages.tsx adds an Add this site button the reference does not show |
| settings-jokes | reference/settings-jokes-light-1280.png | built-proto/settings-jokes-light-chrome-1280.png | Minor | compared | compared: break check in compare-account.md | compared | n/a: not recoverable: no css rule or test names settings-jokes at 390 px | not fixed: renderSettingsJokes in settingsPages.tsx draws Back dark filled in a second border, the reference Back is outlined; controls and text match. Was Confirmed |
| settings-appearance | reference/settings-appearance-light-1280.png | built-proto/settings-appearance-light-chrome-1280.png | Minor | compared | compared: break check in compare-account.md | compared | n/a: not recoverable: no css rule or test names settings-appearance at 390 px | not fixed: renderSettingsAppearance in settingsPages.tsx marks System as selected (reference: Light), draws boxed buttons and puts Back in the theme row |
| settings-allowlist | reference/settings-allowlist-light-1280.png | none | needs backend | n/a: no built shot, see note | n/a: no built dark shot, see note | n/a: no built shot, see note | n/a: no built 390 shot, see note | the route now exists and renderSettingsAllowlist in settingsPages.tsx draws title, note and Back only; the Tier 1 and Tier 2 domains and Add domain need backend data (decision 5: empty state only); no built shot, test_shots_proto_account.py still lists the screen as unreachable, so compared by source only |
| ignored-list | reference/ignored-list-light-1280.png | built-proto/ignored-list-light-chrome-1280.png | Minor | compared | compared: break check in compare-account.md | compared | compared against 1280 reference content: reference 390 shot cuts off the panel; built 390 checked by break check (compare-account.md) | second row and Word/Topic tag need backend (kind field); not fixed: renderIgnoredList in ignoredList.ts draws a list bullet and a dark filled restore button |
| page-changed | reference/page-changed-light-1280.png | built-proto/page-changed-light-chrome-1280.png | Minor | compared | compared: dark theme not applied to the toast: dark shot is byte-identical to light (break check in compare-overlay.md) | compared | n/a: not recoverable: no css rule or test names page-changed at 390 px | built-proto/page-changed-light-chrome-1280.png; PageChanged in pageChanged.tsx: green dot not drawn (open); dark theme not applied to the toast: dark shot is byte-identical to light (break check) |
| em-switch | none | built-proto/em-switch-light-chrome-1280.png | No reference | n/a: no reference shot in the prototype | built only: no dark reference shot in the prototype, not compared | n/a: no reference shot in the prototype | n/a: no 390 reference shot | built-proto/em-switch-light-chrome-1280.png; ExamModeSwitch in examModeSwitch.tsx; not in the prototype, so there is no reference shot to confirm against (built shot matches the inventory text); reference/wrong-view PNGs show scan-results, not this screen: no reference shot (recheck-em-wrong-view.md) |
| em-pin | none | built-proto/em-pin-light-chrome-1280.png | No reference | n/a: no reference shot in the prototype | built only: no dark reference shot in the prototype, not compared | n/a: no reference shot in the prototype | n/a: no 390 reference shot | built-proto/em-pin-light-chrome-1280.png lacks the inventory texts; QuizPin in quizPin.tsx; reference/wrong-view PNGs show scan-results, not this screen: no reference shot (recheck-em-wrong-view.md) |
| em-unreadable | none | built-proto/em-unreadable-light-chrome-1280.png | No reference | n/a: no reference shot in the prototype | built only: no dark reference shot in the prototype, not compared | n/a: no reference shot in the prototype | n/a: no 390 reference shot | built-proto/em-unreadable-light-chrome-1280.png; ExamUnreadable in examModeUnreadable.tsx; not in the prototype, so there is no reference shot to confirm against (built shot matches the inventory text); reference/wrong-view PNGs show scan-results, not this screen: no reference shot (recheck-em-wrong-view.md) |
| em-result | none | built-proto/em-result-light-chrome-1280.png | No reference | n/a: no reference shot in the prototype | built only: no dark reference shot in the prototype, not compared | n/a: no reference shot in the prototype | n/a: no 390 reference shot | built-proto/em-result-light-chrome-1280.png lacks the Suggestions and Picked by hand texts; renderExamModeResult in examModeResult.tsx; reference/wrong-view PNGs show scan-results, not this screen: no reference shot (recheck-em-wrong-view.md) |
| em-proposals | none | built-proto/em-proposals-light-chrome-1280.png | No reference | n/a: no reference shot in the prototype | built only: no dark reference shot in the prototype, not compared | n/a: no reference shot in the prototype | n/a: no 390 reference shot | built-proto/em-proposals-light-chrome-1280.png has overlapping texts; renderExamModeProposals in examModeProposals.tsx; reference/wrong-view PNGs show scan-results, not this screen: no reference shot (recheck-em-wrong-view.md) |
| em-error | none | built-proto/em-error-light-chrome-1280.png | No reference | n/a: no reference shot in the prototype | built only: no dark reference shot in the prototype, not compared | n/a: no reference shot in the prototype | n/a: no 390 reference shot | built-proto/em-error-light-chrome-1280.png; drawExamControls in sidepanel.ts; not in the prototype, so there is no reference shot to confirm against (built shot matches the inventory text); reference/wrong-view PNGs show scan-results, not this screen: no reference shot (recheck-em-wrong-view.md) |
| failure-pending | none | built-proto/failure-pending-light-chrome-1280.png | No reference | n/a: no reference shot in the prototype | built only: no dark reference shot in the prototype, not compared | n/a: no reference shot in the prototype | n/a: no 390 reference shot | built-proto/failure-pending-light-chrome-1280.png lacks the inventory failure texts; failureMessage in failureMessages.ts |

|screen|light 1280|dark 1280|light 390|dark 390|
|---|---|---|---|---|
|signin|built-proto/signin-light-chrome-1280.png|built-proto/signin-dark-chrome-1280.png|built-proto/signin-light-chrome-390.png|built-proto/signin-dark-chrome-390.png|
|signed-out|built-proto/signed-out-light-chrome-1280.png|built-proto/signed-out-dark-chrome-1280.png|built-proto/signed-out-light-chrome-390.png|built-proto/signed-out-dark-chrome-390.png|
|conn-detail|built-proto/conn-detail-light-chrome-1280.png|built-proto/conn-detail-dark-chrome-1280.png|built-proto/conn-detail-light-chrome-390.png|built-proto/conn-detail-dark-chrome-390.png|
|offline-queue|n/a: no route; built shot not taken|n/a: no route; built shot not taken|n/a: no route; built shot not taken|n/a: no route; built shot not taken|
|pin|built-proto/pin-light-chrome-1280.png|built-proto/pin-dark-chrome-1280.png|built-proto/pin-light-chrome-390.png|built-proto/pin-dark-chrome-390.png|
|pin-collapsed|built-proto/pin-collapsed-light-chrome-1280.png|built-proto/pin-collapsed-dark-chrome-1280.png|built-proto/pin-collapsed-light-chrome-390.png|built-proto/pin-collapsed-dark-chrome-390.png|
|card-main|built-proto/card-main-light-chrome-1280.png|built-proto/card-main-dark-chrome-1280.png|built-proto/card-main-light-chrome-390.png|built-proto/card-main-dark-chrome-390.png|
|card-scan|built-proto/card-scan-light-chrome-1280.png|built-proto/card-scan-dark-chrome-1280.png|built-proto/card-scan-light-chrome-390.png|built-proto/card-scan-dark-chrome-390.png|
|card-summary|built-proto/card-summary-light-chrome-1280.png|built-proto/card-summary-dark-chrome-1280.png|built-proto/card-summary-light-chrome-390.png|built-proto/card-summary-dark-chrome-390.png|
|focus-confirm|built-proto/focus-confirm-light-chrome-1280.png|built-proto/focus-confirm-dark-chrome-1280.png|built-proto/focus-confirm-light-chrome-390.png|built-proto/focus-confirm-dark-chrome-390.png|
|joke-cloud|built-proto/joke-cloud-light-chrome-1280.png|built-proto/joke-cloud-dark-chrome-1280.png|built-proto/joke-cloud-light-chrome-390.png|built-proto/joke-cloud-dark-chrome-390.png|
|hl-hover-menu|built-proto/hl-hover-menu-light-chrome-1280.png|built-proto/hl-hover-menu-dark-chrome-1280.png|built-proto/hl-hover-menu-light-chrome-390.png|built-proto/hl-hover-menu-dark-chrome-390.png|
|hl-which-one|built-proto/hl-which-one-light-chrome-1280.png|built-proto/hl-which-one-dark-chrome-1280.png|built-proto/hl-which-one-light-chrome-390.png|built-proto/hl-which-one-dark-chrome-390.png|
|block-menu|built-proto/block-menu-light-chrome-1280.png|built-proto/block-menu-dark-chrome-1280.png|built-proto/block-menu-light-chrome-390.png|built-proto/block-menu-dark-chrome-390.png|
|image-pin-menu|built-proto/image-pin-menu-light-chrome-1280.png|built-proto/image-pin-menu-dark-chrome-1280.png|built-proto/image-pin-menu-light-chrome-390.png|built-proto/image-pin-menu-dark-chrome-390.png|
|inline-quiz-pin|built-proto/inline-quiz-pin-light-chrome-1280.png|built-proto/inline-quiz-pin-dark-chrome-1280.png|built-proto/inline-quiz-pin-light-chrome-390.png|built-proto/inline-quiz-pin-dark-chrome-390.png|
|list-picker|built-proto/list-picker-light-chrome-1280.png|built-proto/list-picker-dark-chrome-1280.png|built-proto/list-picker-light-chrome-390.png|built-proto/list-picker-dark-chrome-390.png|
|scan-results|built-proto/scan-results-light-chrome-1280.png|built-proto/scan-results-dark-chrome-1280.png|built-proto/scan-results-light-chrome-390.png|built-proto/scan-results-dark-chrome-390.png|
|summary-panel|n/a: no route; no built shot|n/a: no route; no built shot|n/a: no route; no built shot|n/a: no route; no built shot|
|review|built-proto/review-light-chrome-1280.png|built-proto/review-dark-chrome-1280.png|built-proto/review-light-chrome-390.png|built-proto/review-dark-chrome-390.png|
|courses-tab|built-proto/courses-light-chrome-1280.png|built-proto/courses-dark-chrome-1280.png|built-proto/courses-light-chrome-390.png|built-proto/courses-dark-chrome-390.png|
|list-detail|n/a: no built shot taken; the screen is reached but no list-items read exists|n/a: no built shot taken; the screen is reached but no list-items read exists|n/a: no built shot taken; the screen is reached but no list-items read exists|n/a: no built shot taken; the screen is reached but no list-items read exists|
|list-edit|n/a: no built shot taken; compared by source only|n/a: no built shot taken; compared by source only|n/a: no built shot taken; compared by source only|n/a: no built shot taken; compared by source only|
|list-delete|n/a: no route; no built shot|n/a: no route; no built shot|n/a: no route; no built shot|n/a: no route; no built shot|
|course-generate|built-proto/course-generate-light-chrome-1280.png|built-proto/course-generate-dark-chrome-1280.png|built-proto/course-generate-light-chrome-390.png|built-proto/course-generate-dark-chrome-390.png|
|course-detail|built-proto/course-detail-light-chrome-1280.png|built-proto/course-detail-dark-chrome-1280.png|built-proto/course-detail-light-chrome-390.png|built-proto/course-detail-dark-chrome-390.png|
|course-regenerate|n/a: no built shot taken; compared by source only|n/a: no built shot taken; compared by source only|n/a: no built shot taken; compared by source only|n/a: no built shot taken; compared by source only|
|course-page|built-proto/course-page-light-chrome-1280.png|built-proto/course-page-dark-chrome-1280.png|built-proto/course-page-light-chrome-390.png|built-proto/course-page-dark-chrome-390.png|
|quiz-run|built-proto/quiz-run-light-chrome-1280.png|built-proto/quiz-run-dark-chrome-1280.png|built-proto/quiz-run-light-chrome-390.png|built-proto/quiz-run-dark-chrome-390.png|
|quiz-end|n/a: no caller; no built shot|n/a: no caller; no built shot|n/a: no caller; no built shot|n/a: no caller; no built shot|
|exam-run|n/a: no route, not imported by any screen; no built shot|n/a: no route, not imported by any screen; no built shot|n/a: no route, not imported by any screen; no built shot|n/a: no route, not imported by any screen; no built shot|
|exam-result|built-proto/exam-light-chrome-1280.png|built-proto/exam-dark-chrome-1280.png|built-proto/exam-light-chrome-390.png|built-proto/exam-dark-chrome-390.png|
|tracks-tab|built-proto/tracks-light-chrome-1280.png|built-proto/tracks-dark-chrome-1280.png|built-proto/tracks-light-chrome-390.png|built-proto/tracks-dark-chrome-390.png|
|track-create|built-proto/track-create-light-chrome-1280.png|built-proto/track-create-dark-chrome-1280.png|built-proto/track-create-light-chrome-390.png|built-proto/track-create-dark-chrome-390.png|
|track-detail|built-proto/track-detail-light-chrome-1280.png|built-proto/track-detail-dark-chrome-1280.png|built-proto/track-detail-light-chrome-390.png|built-proto/track-detail-dark-chrome-390.png|
|source-add|built-proto/source-add-light-chrome-1280.png|built-proto/source-add-dark-chrome-1280.png|built-proto/source-add-light-chrome-390.png|built-proto/source-add-dark-chrome-390.png|
|source-confirm-tree|n/a: no caller; no built shot|n/a: no caller; no built shot|n/a: no caller; no built shot|n/a: no caller; no built shot|
|exam-result-entry|built-proto/exam-result-entry-light-chrome-1280.png|built-proto/exam-result-entry-dark-chrome-1280.png|built-proto/exam-result-entry-light-chrome-390.png|built-proto/exam-result-entry-dark-chrome-390.png|
|exam-result-proposals|n/a: no caller; no built shot|n/a: no caller; no built shot|n/a: no caller; no built shot|n/a: no caller; no built shot|
|settings-home|built-proto/settings-light-chrome-1280.png|built-proto/settings-dark-chrome-1280.png|built-proto/settings-light-chrome-390.png|built-proto/settings-dark-chrome-390.png|
|settings-connection|built-proto/settings-connection-light-chrome-1280.png|built-proto/settings-connection-dark-chrome-1280.png|built-proto/settings-connection-light-chrome-390.png|built-proto/settings-connection-dark-chrome-390.png|
|signout-confirm|built-proto/signout-confirm-light-chrome-1280.png|built-proto/signout-confirm-dark-chrome-1280.png|built-proto/signout-confirm-light-chrome-390.png|built-proto/signout-confirm-dark-chrome-390.png|
|settings-sites|built-proto/settings-sites-light-chrome-1280.png|built-proto/settings-sites-dark-chrome-1280.png|built-proto/settings-sites-light-chrome-390.png|built-proto/settings-sites-dark-chrome-390.png|
|settings-jokes|built-proto/settings-jokes-light-chrome-1280.png|built-proto/settings-jokes-dark-chrome-1280.png|built-proto/settings-jokes-light-chrome-390.png|built-proto/settings-jokes-dark-chrome-390.png|
|settings-appearance|built-proto/settings-appearance-light-chrome-1280.png|built-proto/settings-appearance-dark-chrome-1280.png|built-proto/settings-appearance-light-chrome-390.png|built-proto/settings-appearance-dark-chrome-390.png|
|settings-allowlist|n/a: no built shot taken; test_shots_proto_account.py lists the screen as unreachable|n/a: no built shot taken; test_shots_proto_account.py lists the screen as unreachable|n/a: no built shot taken; test_shots_proto_account.py lists the screen as unreachable|n/a: no built shot taken; test_shots_proto_account.py lists the screen as unreachable|
|ignored-list|built-proto/ignored-list-light-chrome-1280.png|built-proto/ignored-list-dark-chrome-1280.png|built-proto/ignored-list-light-chrome-390.png|built-proto/ignored-list-dark-chrome-390.png|
|page-changed|built-proto/page-changed-light-chrome-1280.png|built-proto/page-changed-dark-chrome-1280.png|built-proto/page-changed-light-chrome-390.png|built-proto/page-changed-dark-chrome-390.png|
|em-switch|built-proto/em-switch-light-chrome-1280.png|built-proto/em-switch-dark-chrome-1280.png|built-proto/em-switch-light-chrome-390.png|built-proto/em-switch-dark-chrome-390.png|
|em-pin|built-proto/em-pin-light-chrome-1280.png|built-proto/em-pin-dark-chrome-1280.png|built-proto/em-pin-light-chrome-390.png|built-proto/em-pin-dark-chrome-390.png|
|em-unreadable|built-proto/em-unreadable-light-chrome-1280.png|built-proto/em-unreadable-dark-chrome-1280.png|built-proto/em-unreadable-light-chrome-390.png|built-proto/em-unreadable-dark-chrome-390.png|
|em-result|built-proto/em-result-light-chrome-1280.png|built-proto/em-result-dark-chrome-1280.png|built-proto/em-result-light-chrome-390.png|built-proto/em-result-dark-chrome-390.png|
|em-proposals|built-proto/em-proposals-light-chrome-1280.png|built-proto/em-proposals-dark-chrome-1280.png|built-proto/em-proposals-light-chrome-390.png|built-proto/em-proposals-dark-chrome-390.png|
|em-error|built-proto/em-error-light-chrome-1280.png|built-proto/em-error-dark-chrome-1280.png|built-proto/em-error-light-chrome-390.png|built-proto/em-error-dark-chrome-390.png|
|failure-pending|built-proto/failure-pending-light-chrome-1280.png|built-proto/failure-pending-dark-chrome-1280.png|built-proto/failure-pending-light-chrome-390.png|built-proto/failure-pending-dark-chrome-390.png|

## Shot files

Per screen, the four built shot files: light 1280, dark 1280, light 390, dark 390. Files are in `<stage-work>/design-conformance/built-proto/`. Where no file exists, the cell says n/a with the cause.

- signin: light 1280 built-proto/signin-light-chrome-1280.png; dark 1280 built-proto/signin-dark-chrome-1280.png; light 390 built-proto/signin-light-chrome-390.png; dark 390 built-proto/signin-dark-chrome-390.png
- signed-out: light 1280 built-proto/signed-out-light-chrome-1280.png; dark 1280 built-proto/signed-out-dark-chrome-1280.png; light 390 built-proto/signed-out-light-chrome-390.png; dark 390 built-proto/signed-out-dark-chrome-390.png
- conn-detail: light 1280 built-proto/conn-detail-light-chrome-1280.png; dark 1280 built-proto/conn-detail-dark-chrome-1280.png; light 390 built-proto/conn-detail-light-chrome-390.png; dark 390 built-proto/conn-detail-dark-chrome-390.png
- offline-queue: light 1280, dark 1280, light 390, dark 390: n/a: no route; built shot not taken
- pin: light 1280 built-proto/pin-light-chrome-1280.png; dark 1280 built-proto/pin-dark-chrome-1280.png; light 390 built-proto/pin-light-chrome-390.png; dark 390 built-proto/pin-dark-chrome-390.png
- pin-collapsed: light 1280 built-proto/pin-collapsed-light-chrome-1280.png; dark 1280 built-proto/pin-collapsed-dark-chrome-1280.png; light 390 built-proto/pin-collapsed-light-chrome-390.png; dark 390 built-proto/pin-collapsed-dark-chrome-390.png
- card-main: light 1280 built-proto/card-main-light-chrome-1280.png; dark 1280 built-proto/card-main-dark-chrome-1280.png; light 390 built-proto/card-main-light-chrome-390.png; dark 390 built-proto/card-main-dark-chrome-390.png
- card-scan: light 1280 built-proto/card-scan-light-chrome-1280.png; dark 1280 built-proto/card-scan-dark-chrome-1280.png; light 390 built-proto/card-scan-light-chrome-390.png; dark 390 built-proto/card-scan-dark-chrome-390.png
- card-summary: light 1280 built-proto/card-summary-light-chrome-1280.png; dark 1280 built-proto/card-summary-dark-chrome-1280.png; light 390 built-proto/card-summary-light-chrome-390.png; dark 390 built-proto/card-summary-dark-chrome-390.png
- focus-confirm: light 1280 built-proto/focus-confirm-light-chrome-1280.png; dark 1280 built-proto/focus-confirm-dark-chrome-1280.png; light 390 built-proto/focus-confirm-light-chrome-390.png; dark 390 built-proto/focus-confirm-dark-chrome-390.png
- joke-cloud: light 1280 built-proto/joke-cloud-light-chrome-1280.png; dark 1280 built-proto/joke-cloud-dark-chrome-1280.png; light 390 built-proto/joke-cloud-light-chrome-390.png; dark 390 built-proto/joke-cloud-dark-chrome-390.png
- hl-hover-menu: light 1280 built-proto/hl-hover-menu-light-chrome-1280.png; dark 1280 built-proto/hl-hover-menu-dark-chrome-1280.png; light 390 built-proto/hl-hover-menu-light-chrome-390.png; dark 390 built-proto/hl-hover-menu-dark-chrome-390.png
- hl-which-one: light 1280 built-proto/hl-which-one-light-chrome-1280.png; dark 1280 built-proto/hl-which-one-dark-chrome-1280.png; light 390 built-proto/hl-which-one-light-chrome-390.png; dark 390 built-proto/hl-which-one-dark-chrome-390.png
- block-menu: light 1280 built-proto/block-menu-light-chrome-1280.png; dark 1280 built-proto/block-menu-dark-chrome-1280.png; light 390 built-proto/block-menu-light-chrome-390.png; dark 390 built-proto/block-menu-dark-chrome-390.png
- image-pin-menu: light 1280 built-proto/image-pin-menu-light-chrome-1280.png; dark 1280 built-proto/image-pin-menu-dark-chrome-1280.png; light 390 built-proto/image-pin-menu-light-chrome-390.png; dark 390 built-proto/image-pin-menu-dark-chrome-390.png
- inline-quiz-pin: light 1280 built-proto/inline-quiz-pin-light-chrome-1280.png; dark 1280 built-proto/inline-quiz-pin-dark-chrome-1280.png; light 390 built-proto/inline-quiz-pin-light-chrome-390.png; dark 390 built-proto/inline-quiz-pin-dark-chrome-390.png
- list-picker: light 1280 built-proto/list-picker-light-chrome-1280.png; dark 1280 built-proto/list-picker-dark-chrome-1280.png; light 390 built-proto/list-picker-light-chrome-390.png; dark 390 built-proto/list-picker-dark-chrome-390.png
- scan-results: light 1280 built-proto/scan-results-light-chrome-1280.png; dark 1280 built-proto/scan-results-dark-chrome-1280.png; light 390 built-proto/scan-results-light-chrome-390.png; dark 390 built-proto/scan-results-dark-chrome-390.png
- summary-panel: light 1280, dark 1280, light 390, dark 390: n/a: no route; no built shot
- review: light 1280 built-proto/review-light-chrome-1280.png; dark 1280 built-proto/review-dark-chrome-1280.png; light 390 built-proto/review-light-chrome-390.png; dark 390 built-proto/review-dark-chrome-390.png
- courses-tab: light 1280 built-proto/courses-light-chrome-1280.png; dark 1280 built-proto/courses-dark-chrome-1280.png; light 390 built-proto/courses-light-chrome-390.png; dark 390 built-proto/courses-dark-chrome-390.png
- list-detail: light 1280, dark 1280, light 390, dark 390: n/a: no built shot taken; the screen is reached but no list-items read exists
- list-edit: light 1280, dark 1280, light 390, dark 390: n/a: no built shot taken; compared by source only
- list-delete: light 1280, dark 1280, light 390, dark 390: n/a: no route; no built shot
- course-generate: light 1280 built-proto/course-generate-light-chrome-1280.png; dark 1280 built-proto/course-generate-dark-chrome-1280.png; light 390 built-proto/course-generate-light-chrome-390.png; dark 390 built-proto/course-generate-dark-chrome-390.png
- course-detail: light 1280 built-proto/course-detail-light-chrome-1280.png; dark 1280 built-proto/course-detail-dark-chrome-1280.png; light 390 built-proto/course-detail-light-chrome-390.png; dark 390 built-proto/course-detail-dark-chrome-390.png
- course-regenerate: light 1280, dark 1280, light 390, dark 390: n/a: no built shot taken; compared by source only
- course-page: light 1280 built-proto/course-page-light-chrome-1280.png; dark 1280 built-proto/course-page-dark-chrome-1280.png; light 390 built-proto/course-page-light-chrome-390.png; dark 390 built-proto/course-page-dark-chrome-390.png
- quiz-run: light 1280 built-proto/quiz-run-light-chrome-1280.png; dark 1280 built-proto/quiz-run-dark-chrome-1280.png; light 390 built-proto/quiz-run-light-chrome-390.png; dark 390 built-proto/quiz-run-dark-chrome-390.png
- quiz-end: light 1280, dark 1280, light 390, dark 390: n/a: no caller; no built shot
- exam-run: light 1280, dark 1280, light 390, dark 390: n/a: no route, not imported by any screen; no built shot
- exam-result: light 1280 built-proto/exam-light-chrome-1280.png; dark 1280 built-proto/exam-dark-chrome-1280.png; light 390 built-proto/exam-light-chrome-390.png; dark 390 built-proto/exam-dark-chrome-390.png
- tracks-tab: light 1280 built-proto/tracks-light-chrome-1280.png; dark 1280 built-proto/tracks-dark-chrome-1280.png; light 390 built-proto/tracks-light-chrome-390.png; dark 390 built-proto/tracks-dark-chrome-390.png
- track-create: light 1280 built-proto/track-create-light-chrome-1280.png; dark 1280 built-proto/track-create-dark-chrome-1280.png; light 390 built-proto/track-create-light-chrome-390.png; dark 390 built-proto/track-create-dark-chrome-390.png
- track-detail: light 1280 built-proto/track-detail-light-chrome-1280.png; dark 1280 built-proto/track-detail-dark-chrome-1280.png; light 390 built-proto/track-detail-light-chrome-390.png; dark 390 built-proto/track-detail-dark-chrome-390.png
- source-add: light 1280 built-proto/source-add-light-chrome-1280.png; dark 1280 built-proto/source-add-dark-chrome-1280.png; light 390 built-proto/source-add-light-chrome-390.png; dark 390 built-proto/source-add-dark-chrome-390.png
- source-confirm-tree: light 1280, dark 1280, light 390, dark 390: n/a: no caller; no built shot
- exam-result-entry: light 1280 built-proto/exam-result-entry-light-chrome-1280.png; dark 1280 built-proto/exam-result-entry-dark-chrome-1280.png; light 390 built-proto/exam-result-entry-light-chrome-390.png; dark 390 built-proto/exam-result-entry-dark-chrome-390.png
- exam-result-proposals: light 1280, dark 1280, light 390, dark 390: n/a: no caller; no built shot
- settings-home: light 1280 built-proto/settings-light-chrome-1280.png; dark 1280 built-proto/settings-dark-chrome-1280.png; light 390 built-proto/settings-light-chrome-390.png; dark 390 built-proto/settings-dark-chrome-390.png
- settings-connection: light 1280 built-proto/settings-connection-light-chrome-1280.png; dark 1280 built-proto/settings-connection-dark-chrome-1280.png; light 390 built-proto/settings-connection-light-chrome-390.png; dark 390 built-proto/settings-connection-dark-chrome-390.png
- signout-confirm: light 1280 built-proto/signout-confirm-light-chrome-1280.png; dark 1280 built-proto/signout-confirm-dark-chrome-1280.png; light 390 built-proto/signout-confirm-light-chrome-390.png; dark 390 built-proto/signout-confirm-dark-chrome-390.png
- settings-sites: light 1280 built-proto/settings-sites-light-chrome-1280.png; dark 1280 built-proto/settings-sites-dark-chrome-1280.png; light 390 built-proto/settings-sites-light-chrome-390.png; dark 390 built-proto/settings-sites-dark-chrome-390.png
- settings-jokes: light 1280 built-proto/settings-jokes-light-chrome-1280.png; dark 1280 built-proto/settings-jokes-dark-chrome-1280.png; light 390 built-proto/settings-jokes-light-chrome-390.png; dark 390 built-proto/settings-jokes-dark-chrome-390.png
- settings-appearance: light 1280 built-proto/settings-appearance-light-chrome-1280.png; dark 1280 built-proto/settings-appearance-dark-chrome-1280.png; light 390 built-proto/settings-appearance-light-chrome-390.png; dark 390 built-proto/settings-appearance-dark-chrome-390.png
- settings-allowlist: light 1280, dark 1280, light 390, dark 390: n/a: no built shot taken; test_shots_proto_account.py lists the screen as unreachable
- ignored-list: light 1280 built-proto/ignored-list-light-chrome-1280.png; dark 1280 built-proto/ignored-list-dark-chrome-1280.png; light 390 built-proto/ignored-list-light-chrome-390.png; dark 390 built-proto/ignored-list-dark-chrome-390.png
- page-changed: light 1280 built-proto/page-changed-light-chrome-1280.png; dark 1280 built-proto/page-changed-dark-chrome-1280.png; light 390 built-proto/page-changed-light-chrome-390.png; dark 390 built-proto/page-changed-dark-chrome-390.png
- em-switch: light 1280 built-proto/em-switch-light-chrome-1280.png; dark 1280 built-proto/em-switch-dark-chrome-1280.png; light 390 built-proto/em-switch-light-chrome-390.png; dark 390 built-proto/em-switch-dark-chrome-390.png
- em-pin: light 1280 built-proto/em-pin-light-chrome-1280.png; dark 1280 built-proto/em-pin-dark-chrome-1280.png; light 390 built-proto/em-pin-light-chrome-390.png; dark 390 built-proto/em-pin-dark-chrome-390.png
- em-unreadable: light 1280 built-proto/em-unreadable-light-chrome-1280.png; dark 1280 built-proto/em-unreadable-dark-chrome-1280.png; light 390 built-proto/em-unreadable-light-chrome-390.png; dark 390 built-proto/em-unreadable-dark-chrome-390.png
- em-result: light 1280 built-proto/em-result-light-chrome-1280.png; dark 1280 built-proto/em-result-dark-chrome-1280.png; light 390 built-proto/em-result-light-chrome-390.png; dark 390 built-proto/em-result-dark-chrome-390.png
- em-proposals: light 1280 built-proto/em-proposals-light-chrome-1280.png; dark 1280 built-proto/em-proposals-dark-chrome-1280.png; light 390 built-proto/em-proposals-light-chrome-390.png; dark 390 built-proto/em-proposals-dark-chrome-390.png
- em-error: light 1280 built-proto/em-error-light-chrome-1280.png; dark 1280 built-proto/em-error-dark-chrome-1280.png; light 390 built-proto/em-error-light-chrome-390.png; dark 390 built-proto/em-error-dark-chrome-390.png
- failure-pending: light 1280 built-proto/failure-pending-light-chrome-1280.png; dark 1280 built-proto/failure-pending-dark-chrome-1280.png; light 390 built-proto/failure-pending-light-chrome-390.png; dark 390 built-proto/failure-pending-dark-chrome-390.png

## Open rows

- signin: Superseded
- signed-out: Minor
- conn-detail: Minor
- offline-queue: Unreachable
- pin: Minor
- pin-collapsed: Minor
- card-main: needs backend
- card-scan: Minor
- card-summary: Major
- focus-confirm: Minor
- joke-cloud: Minor
- hl-hover-menu: needs backend
- hl-which-one: Minor
- block-menu: needs backend
- image-pin-menu: needs backend
- inline-quiz-pin: Minor
- list-picker: Minor
- scan-results: Major
- summary-panel: Unreachable
- review: Major
- courses-tab: Minor
- list-detail: needs backend
- list-edit: Minor
- list-delete: Unreachable
- course-generate: Major
- course-detail: Minor
- course-regenerate: needs backend
- course-page: needs backend
- quiz-run: Minor
- quiz-end: Unreachable
- exam-run: Unreachable
- exam-result: Minor
- tracks-tab: needs backend
- track-create: Minor
- track-detail: needs backend
- source-add: Minor
- source-confirm-tree: Unreachable
- exam-result-entry: Minor
- exam-result-proposals: Unreachable
- settings-home: Minor
- settings-connection: Minor
- signout-confirm: Minor
- settings-sites: Minor
- settings-jokes: Minor
- settings-appearance: Minor
- settings-allowlist: needs backend
- ignored-list: Minor
- page-changed: Minor
- em-switch: No reference
- em-pin: No reference
- em-unreadable: No reference
- em-result: No reference
- em-proposals: No reference
- em-error: No reference
- failure-pending: No reference

## Needs backend

- course-concept-start: per-concept start select is disabled in `CourseDetail`; field `start_rung` is in the core course job payload but not in the course preview the panel reads.
- course-exam-start: field `exam` (course flag) is not in the course preview; `CourseDetail` Start exam opens the course page.
- goal-source-last-viewed: field `last_viewed` is not in the core goal sources route in track_goals.py.
- ignored-type-tag: field `kind` is not in `IgnoredConcept`; the type tag stays hidden (`loadIgnored` comment in sidepanelIgnored.ts).
- jokes-source: field `jokeSource` is not stored; the icanhazdadjoke option is disabled by `SOURCE_NEEDS_BACKEND` in settingsPages.tsx.

## Controls check: tab order, focus rings, dead controls

Source: tests/browser/test_ui_pass_2_controls.py, run by task-10 (npm build, then pytest with the browser marker: 32 passed).

- Tab order and focus rings: test_tab_order_is_visual_and_focus_is_ringed, at 1280 and 390. Passes.
- Dead controls: test_enabled_controls_trigger_a_message_or_navigation, at 1280 and 390. Passes.
- Not checked: the mutation check (outline none on one control must turn the focus ring test red) was not run by task-10. Open.

## 390 status

- Open: no real 390 comparison (built 390 shot against its own 390 reference shot) exists for any screen. Cause: the reference 390 shots are not recoverable (see the paragraph above the verdict counts). The 390 check is therefore built 390 against the 1280 reference content, by the break checks named in the Screens rows.
- The controls test runs at 390 as well (see Controls check). It is a live browser run, not a shot comparison.
- The first Firefox 390 run failed: set_window_size left the viewport at 192 px, the header overflowed and focusing Exam mode scrolled the page 133 px sideways. This was a test artifact, not an app defect. The test now sets the exact viewport with set_viewport.

## Firefox scan-tab sideways xfail

Closed. No xfail marker remains in tests/. The sideways scroll is guarded by test_panel_does_not_scroll_sideways (tests/browser/test_ui_layout.py) at 390, and by test_tab_order_is_visual_and_focus_is_ringed in test_ui_pass_2_controls.py.

## Findings 5, 16, 18, 20 from the UI review

Each finding is fixed by its stage task:

|finding|screen|status|task|
|---|---|---|---|
|5|em-proposals (concept name and state run together)|fixed|task-2|
|16|tracks and track-detail (empty Progress label)|fixed|task-5|
|18|scan-failed (status above heading, generic error text)|fixed|task-4|
|20|joke-cloud (flush under scan card, tiny text, lone x)|fixed|task-6|

## Unapproved strings

- "You are signed out." (strings.ts) in renderSignedOut; the reference heading is "Signed out"
- "Unexpected error." (strings.ts) via signInFailureText, shown in the signed-out shot
- "Scan, Quiz and Generate course are off until the server answers." and "Server down. Scan is off." in renderConnectionDetail, server-down state not in the reference
- "Server down" status chip text in renderConnection, reference shows "Connected"
- "Change server" and "Disconnect" buttons in renderSettingsConnection
- "This browser" (sidepanelSettingsView.ts, settings-connection Device label value); the reference shows "Work laptop"
- "1 marks are not synced. They are lost if you sign out now." in renderSignOutConfirm, state not in the reference
- "No sites yet." in renderSettingsSites, empty state not in the reference
- Models page strings (TEXT_MODELS_PAGE in settingsHome.tsx: "Start the local model, measure it and pick its engine.", "Local model server", "Not checked yet.", "Check model", "Save settings", "Use engine"): not in the prototype, sanctioned by decision 5
- Models page labels in settingsHome.tsx, visible in settings-light-chrome-1280.png, not in the prototype, sanctioned by decision 5: "Address:", "Port:", "Host", "Port number", "Back", "Start", "Measure", "Status"
- "Scan done · chunk 1 of 1" status line in renderScanResults; not in the reference shot.
- "Lesson 1" group label in renderScanResults; the reference groups by topic (Networking > IP, TCP).
- "1 of 1 concepts" and "Other concepts (1) New 1, Learning 0, Known 0" in renderReview; the reference shows "82 of 82 concepts" and topic groups.
- "Scanning chunk 1 of 1" and "Stop scan" in CardScan (scanningText); the reference shows only the done state.
- "Scan the page first." in CardSummary (NEEDS_SCAN); empty state not in the reference.
- "Exam mode" switch label in the scan-results header (ExamModeSwitch); the reference shot has no switch. Sanctioned by gaps-known.md row exam-controls-above-tabs (fixed), not an approval of the string.
- "Delete course" (CourseDetail in courseDetail.tsx): not in the reference course-detail shot
- "Change start" (CHANGE_START in courseDetail.tsx): the reference shows a 3-7 days select with no label
- "Added date" (SortControl in coursesTab.tsx): the reference sort control is a Sort by select with A to Z and Z to A
- "Exam mode" (ExamModeSwitch in examModeSwitch.tsx): in the header of every built shot, not in the reference; placement as built, no decision recorded
- none found in the chrome 390 dark shots, the 1280 light shots and the em-pin 1280 dark shot viewed; the exam mode screens have no prototype text to compare against
- "Not set yet." (TRACK_DETAIL_TEXT.notSet, factValue in trackDetail.tsx), shown for empty goal, progress and velocity; not in the prototype
- "Create list from missing concepts" (TRACK_DETAIL_TEXT.createList in trackDetail.tsx); the reference button reads "Create list"
- "Reading the source...", "Could not read this source." and "Nothing here looks like teaching content." (TEXT_SOURCE_ADD in sourceAdd.tsx), read states not shown in the static reference
- "Not shown as a word in the text" in the hl-hover-menu and block-menu shots (renderHlMenu in hlMenu.ts, statusParagraph in blockMenu.ts)
- "5 questions" and "Mixed" quiz counts in the hl-hover-menu and block-menu shots; "5 questions" under the inline quiz pin (QuizPin in quizPin.tsx)
- "This image is one block. No concepts yet. Scan a page first." empty state in the image-pin-menu shot (ImageMenu in imageMenu.tsx)
- "No scan yet. Scan this page to see concepts." empty state in the card-main shot (CardMain in cardMain.tsx)
- "Quiz this section" (QuizPin in quizPin.tsx); the reference reads "Quiz this topic"
- "Ends after" and "3 hours" as static text in the focus-confirm shot (FocusConfirm in focus.tsx); the reference is a select
- "Delete", "Ignore from now on", "Add to list" action buttons in the hl-hover-menu and block-menu shots (renderConceptActions in blockMenu.ts)
- "Close joke" button in the joke-cloud shot (JokeCloud in jokeCloud.tsx); the reference is an x icon
- "Exam mode" button and "Collapse card" link in the card-main shot (CardMain in cardMain.tsx); the reference has "Close"
- "kata" label in the pin bar (PinView in pinView.tsx); the reference shows a "N new" chip and a green dot
