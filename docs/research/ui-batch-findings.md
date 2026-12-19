# UI batch: owner findings and open decisions

Owner list of 2026-12-17. Each line: fixed with the test, or already gone with the reason.

## Owner findings

1. Quiz me opens a floating quiz on the page: fixed, `test_float_quiz_on_page.py`.
2. Floating card stays fixed in the viewport: fixed, `test_float_fixed_position.py`.
3. Sort control is two dropdowns (key, order) on one row: fixed, `uiSortControl.test.tsx` and `test_panel_sort_row.py`.
4. State buttons are three with one pressed, same colours in card and panel: fixed, `uiStateParity.test.ts` and `test_state_buttons_shared.py`.
5. Font sizes, tab borders, margins, concept offset and track list style: fixed, `uiTypeScale.test.ts` and `test_panel_spacing_borders.py`.
6. Concept tooltip with explanation and references: fixed, `uiConceptTooltip.test.tsx` and `test_concept_tooltip.py`.
7. Knowledge summary says what it counts: fixed, `uiSummaryMeaning.test.tsx`.
8. Permanent scan header removed: already gone (header row has connection status only); regression guard `test_panel_no_scan_header.py`.
9. Lists: remove buttons, title is the open button, no list box: fixed, `uiListsRemove.test.tsx` and `test_panel_lists_remove.py`.
10. Stop scan state never persists across menus: fixed, `sidepanelStopState.test.ts` and `test_panel_stop_scan_switch.py`.
11. Summary after a scan never says scan the page first: already gone on the current build (`counts` set on done); guard `cardSummaryAfterScan.test.tsx` and `test_float_summary_after_scan.py`.
12. Rescan keeps the same results and chunk count: already gone (chunk plan is deterministic); guard `rescanSameResults.test.ts`.

## Open decisions (`.notes/later.md` Owner section)

- One sort control: fixed, `uiSortControl.test.tsx` (decision in `docs/decisions.md`).
- Start, Measure and Status crowd the right edge at 390 px: fixed, `test_panel_settings_390_buttons.py`.
- Sign-in Code field, Device label and help link: decided, one Server URL field plus help link, `uiSignin.test.ts`.
- Course preview Remove and course-generate List select: fixed, `uiCourseRemove.test.tsx` and `uiCourseGenerateList.test.tsx`.
- Concept kind tag in the ignored list: removed (no kind in graph model), `uiIgnoredNoKind.test.ts`.
- Exam run UI `examRun.tsx`: deleted with its knip baseline line, `uiExam.test.ts`.
- Exam controls about 90 px above the tabs: scoped to Scan tab and track detail, `test_panel_exam_controls_scope.py`.
- Open: floating card does not open from pin or expanded float: pin and float open tests added (`test_float_open_card`, `test_float_open_panel`); a real pin click is still intercepted by the card host in Firefox, so this stays open for the lead to check.
