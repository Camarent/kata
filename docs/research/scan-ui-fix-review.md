# scan-ui-fix: review of the scan screens

Shots: local build (`npm --prefix extension run build`), then the scan shot tests of `tests/browser/test_shots_panel_scan.py` in a real browser with `KATA_BROWSER_SHOTS_DIR` set to a new empty scratch dir (not committed). The dir holds 128 PNGs; 64 are scan shots: 8 scan screens x light/dark x 390/1280 x chrome/firefox = 64. The other 64 (home, sign-in, settings, local-model, results) are not in this review.

Every scan PNG was read with the image Read tool. Each line below is the agent's own review of one screen and variant. Chrome and firefox shots of the same screen and width look the same: the PNG holds the panel only, not the host window.

## C2: review per screen and variant

Shared defect on every 390 shot: the "Connected" header chip is clipped under the "Focus mode" button (see row 19 and follow-up F8).

Shared defect on chrome dark shots: 14 of the 16 chrome dark scan shots (all but idle) render a light background, not dark. The firefox dark shots of the same screens are dark. The chrome dark setup takes the shot before the colour scheme applies (follow-up F13).

### scan-idle (empty state, "Scan a page to see its concepts.")
- scan-idle, light, chrome, 390: empty state, Scan page button, no status strip; header chip clipped (F8).
- scan-idle, dark, chrome, 390: dark, empty state; header chip clipped (F8).
- scan-idle, light, chrome, 1280: clean; no header clip.
- scan-idle, dark, chrome, 1280: dark, clean.
- scan-idle, light, firefox, 390: same as light chrome 390 (F8).
- scan-idle, dark, firefox, 390: dark, same as dark chrome 390 (F8).
- scan-idle, light, firefox, 1280: same as light chrome 1280, clean.
- scan-idle, dark, firefox, 1280: dark, clean.

### scan-running ("Scanning", Stop scan)
- scan-running, light, chrome, 390: one strip "Scanning" with Stop scan on one row; no progress bar; no duplicate caption; empty body below Scan page (F10); header chip clipped (F8).
- scan-running, dark, chrome, 390: renders light, not dark (F13); otherwise same as light 390.
- scan-running, light, chrome, 1280: strip "Scanning" left, Stop scan right, one row; clean apart from the empty body (F10).
- scan-running, dark, chrome, 1280: renders light, not dark (F13); otherwise same as light 1280.
- scan-running, light, firefox, 390: same as light chrome 390.
- scan-running, dark, firefox, 390: dark; strip correct; header chip clipped (F8).
- scan-running, light, firefox, 1280: same as light chrome 1280.
- scan-running, dark, firefox, 1280: dark; strip correct; clean.

### scan-failed (strip "Failed", Retry, red banner, Details)
- scan-failed, light, chrome, 390: strip "Failed" with Retry; banner "Error · Scan failed for a reason we cannot show. Try again. If it repeats, copy the details below." wraps to three lines; banner icon is a blank circle (F9); Details collapsed; header chip clipped (F8).
- scan-failed, dark, chrome, 390: renders light, not dark (F13); same copy.
- scan-failed, light, chrome, 1280: strip and banner on one line each; Details collapsed; clean apart from F9.
- scan-failed, dark, chrome, 1280: renders light, not dark (F13).
- scan-failed, light, firefox, 390: same as light chrome 390.
- scan-failed, dark, firefox, 390: dark; banner dark red; header chip clipped (F8).
- scan-failed, light, firefox, 1280: same as light chrome 1280.
- scan-failed, dark, firefox, 1280: dark; clean.

### scan-failed-no-engine (should show the no-engine copy and Open Settings)
- scan-failed-no-engine, light, chrome, 390: identical to scan-failed light 390: generic "cannot show" copy, Retry, no Open Settings action (F2).
- scan-failed-no-engine, dark, chrome, 390: renders light (F13); same generic copy, no Open Settings (F2).
- scan-failed-no-engine, light, chrome, 1280: same generic copy, no Open Settings (F2).
- scan-failed-no-engine, dark, chrome, 1280: renders light (F13); same generic copy (F2).
- scan-failed-no-engine, light, firefox, 390: same generic copy, no Open Settings (F2); header chip clipped (F8).
- scan-failed-no-engine, dark, firefox, 390: dark; same generic copy (F2).
- scan-failed-no-engine, light, firefox, 1280: same generic copy (F2).
- scan-failed-no-engine, dark, firefox, 1280: dark; same generic copy (F2).

### scan-failed-noreason (generic failure, Details collapsed)
- scan-failed-noreason, light, chrome, 390: same as scan-failed light 390 (F9, F8).
- scan-failed-noreason, dark, chrome, 390: renders light (F13); same copy.
- scan-failed-noreason, light, chrome, 1280: same copy, one-line banner.
- scan-failed-noreason, dark, chrome, 1280: renders light (F13); same copy.
- scan-failed-noreason, light, firefox, 390: same copy (F8).
- scan-failed-noreason, dark, firefox, 390: dark; same copy (F8).
- scan-failed-noreason, light, firefox, 1280: same copy.
- scan-failed-noreason, dark, firefox, 1280: dark; same copy.

### scan-failed-server-down (should show the server-unreachable banner)
- scan-failed-server-down, light, chrome, 390: generic failed copy; header chip still reads "Connected"; no server-unreachable banner; no scan-disabled hint (F3, F4).
- scan-failed-server-down, dark, chrome, 390: renders light (F13); same generic copy (F3).
- scan-failed-server-down, light, chrome, 1280: same generic copy; no server banner (F3, F4).
- scan-failed-server-down, dark, chrome, 1280: renders light (F13); same generic copy (F3).
- scan-failed-server-down, light, firefox, 390: same generic copy (F3, F8).
- scan-failed-server-down, dark, firefox, 390: dark; same generic copy (F3).
- scan-failed-server-down, light, firefox, 1280: same generic copy (F3, F4).
- scan-failed-server-down, dark, firefox, 1280: dark; same generic copy (F3).

### scan-done (strip "Done · 1 of 1 done", result row)
- scan-done, light, chrome, 390: strip "Done · 1 of 1 done"; concept "pan" breaks as "pa / n" (F12); +, D and check buttons stack in two rows; "I know this" at the right edge (F12); header chip clipped (F8).
- scan-done, dark, chrome, 390: renders light (F13); same row layout (F12).
- scan-done, light, chrome, 1280: strip and row on one line; "I know this" beside check button; clean.
- scan-done, dark, chrome, 1280: renders light (F13); same as light 1280.
- scan-done, light, firefox, 390: same as light chrome 390 (F12, F8).
- scan-done, dark, firefox, 390: dark; same row layout (F12).
- scan-done, light, firefox, 1280: same as light chrome 1280.
- scan-done, dark, firefox, 1280: dark; clean.

### scan-done-partial ("Failed · 2 of 3 done", chunk row, Retry failed chunks)
- scan-done-partial, light, chrome, 390: strip "Failed · 2 of 3 done" with "Retry failed chunks"; "1 chunks failed" (plural, F11); "chunk 2 of 3" row with the generic copy, Retry and Details; result rows stack buttons and clip "I know this" (F12); header chip clipped (F8).
- scan-done-partial, dark, chrome, 390: renders light (F13); same as light 390.
- scan-done-partial, light, chrome, 1280: strip with "Retry failed chunks"; "chunk 2 of 3" row with its own Retry beside the strip's Retry failed chunks (F5); "1 chunks failed" (F11).
- scan-done-partial, dark, chrome, 1280: renders light (F13); same as light 1280.
- scan-done-partial, light, firefox, 390: same as light chrome 390 (F11, F12, F8).
- scan-done-partial, dark, firefox, 390: dark; same as light 390 (F11, F12).
- scan-done-partial, light, firefox, 1280: same as light chrome 1280 (F5, F11).
- scan-done-partial, dark, firefox, 1280: dark; per-chunk Retry beside strip Retry failed chunks (F5).

Count: 8 screens x 8 variants = 64 scan shots, all read.

## C3: findings table (report order)

Verdicts: fixed (code and shot agree), covered (by scan-model-fix or another symbol, named), out of scope (host window chrome; scan logic, or an open item named in "New defects found"), not reproducible. Rows with an open defect use "out of scope" and name the follow-up (F-number) that carries it.

| # | Sev | Verdict | Symbol or test proving it |
|---|---|---|---|
| 1 | Major | fixed | renderJobsLine returns null on the job's own tab; no jobs line in any Scan-tab shot |
| 2 | Major | fixed | renderJobsLine, same guard as 1 |
| 3 | Major | fixed | one slot `scan-status-slot` in sidepanelViews; one strip in every running, failed and done shot |
| 4 | Major | fixed | same slot for running, failed and done states; strip in one place in all shots |
| 5 | Major | fixed | renderScanStrip shows progressText "{done} of {total} done"; total is plan.run.length (conceptScan). Shots: "Failed · 2 of 3 done", "Done · 1 of 1 done". Row text "chunk 2 of 3" is row 27 |
| 6 | Major | not reproducible | no progress bar drawn in any of the 64 shots; track token `--track-color` in scanStatusCss; nothing to see |
| 7 | Major | fixed | sidepanelViews adds the status p only when no scan state; one "Scanning" caption in running shots |
| 8 | Major | fixed | `.scan-strip-row` flex with gap and align-items center (scanStatusCss); text and Stop scan apart at both widths |
| 9 | Major | fixed | `.jobs-open` link style (scanStatusCss); no jobs line on the Scan tab in any shot |
| 10 | Major | fixed | tab name shown once in every shot; no duplicate heading |
| 11 | Major | fixed | `.scan-results` has no background fill (scanFrameCss); no dark box in any light or firefox dark shot |
| 12 | Major | out of scope | scan-model-fix gave reason code and detail (UNKNOWN_FAILURE_CODE, FAILURE_PENDING_COPY); copy still "for a reason we cannot show" in every failed shot. Open: F1 |
| 13 | Major | out of scope | errorAction Open Settings added (sidepanelViews onOpenSettingsPage "models"), but no-engine shot shows the generic failure with no action. Open: F2 |
| 14 | Major | out of scope | server-unreachable banner (errorBanner) and header chip from link.serverUp: not shown in server-down shots, chip reads "Connected". Open: F3 |
| 15 | Major | out of scope | scanDisabledHint on the Scan page: not shown in server-down shots. Open: F4 |
| 16 | Minor | out of scope | onRetryScan hidden on partial rows, but per-chunk Retry still sits beside "Retry failed chunks" in partial shots. Open: F5 |
| 17 | Minor | out of scope | Details open state never shot (collapsed only). Open: F6 |
| 18 | Minor | fixed | one gutter: `#panel` padding var(--gutter) (panelCss); commit 3d3cdb62; equal side margins in all shots |
| 19 | Minor | out of scope | header overlap: "Connected" chip clipped under Focus mode at 390 in every 390 shot. Open: F8 |
| 20 | Minor | out of scope | active tab underline visible in shots; border token not checked. Open: F7 |
| 21 | Minor | out of scope | header buttons (Focus mode, Settings) still dark filled in every shot. Open: F8 |
| 22 | Minor | out of scope | banner icon renders as a blank circle, no "!" glyph, in light and dark. Open: F9 |
| 23 | Minor | fixed | SCAN_STATUS_COPY.state.scanning "Scanning"; one case in running shots |
| 24 | Minor | out of scope | empty area below Scan page still visible in running and idle shots. Open: F10 |
| 25 | Nit | fixed | one gutter: `#panel` padding var(--gutter) (panelCss), as row 18; no bar drawn in any shot (row 6). scan-model-fix is not the cause |
| 26 | Nit | out of scope | "Error code" label not visible (Details collapsed in every shot). Open: F6 |
| 27 | Nit | out of scope | "chunk 2 of 3" row text and "1 chunks failed" (plural) in partial shots. Open: F11 |
| 28 | Nit | out of scope | host window chrome: the PNGs hold the panel only, so the host chrome is not shot |

Findings 5, 12, 13, 16 and what scan-model-fix already met:
- 5: scan-model-fix made the total the plan's extracted count (conceptScan). The strip text is this stage's work and shows in the shots.
- 12: scan-model-fix added reason codes and details; the unknown copy path exists. The wording in the shots is still the generic copy (F1).
- 13: scan-model-fix added the no_engine reason and detail; the Open Settings action is this stage's work, but no shot shows it (F2).
- 16: scan-model-fix added "retry failed chunks" (partial). The per-chunk Retry was not removed (F5).

## C4: the early total 16

Cause: at master 55f710d7, conceptScan set `const total = page.blocks.length;` (the page's block count) and sent it on every progress event, before any classification. A 16-block page therefore read "chunk 16 of 16" with the index of the last event. Fix: total starts at 0 and becomes `plan.run.length` after classification, the count of chunks the scan extracts (conceptScan, the emit after planChunks). The strip shows "{done} of {total} done" from the chunk states, not the event index.

## New defects found, not fixed here (follow-ups)

- F1: failed copy still "Scan failed for a reason we cannot show" (row 12).
- F2: no-engine shot shows the generic failure; no Open Settings action visible; check the no-engine shot setup and the no_engine path (row 13).
- F3: server-down shot shows the generic failure; no server-unreachable banner; header chip reads "Connected" (row 14).
- F4: scan-disabled hint not visible on the Scan page in server-down shots (row 15).
- F5: per-chunk Retry still beside "Retry failed chunks" on a partial row (row 16).
- F6: Details open state and the "Error code" label are never shot (rows 17, 26).
- F7: tab underline border token not checked (row 20).
- F8: header overlap at 390: "Connected" chip clipped under Focus mode; header buttons still dark filled (rows 19, 21).
- F9: banner icon renders as a blank circle, no "!" (row 22).
- F10: empty body below Scan page in running and idle shots (row 24).
- F11: "1 chunks failed" (no plural); "chunk 2 of 3" row text (rows 27).
- F12: result rows at 390: concept name breaks as "pa / n"; +, D and check buttons stack in two rows; "I know this" clipped at the right edge (new).
- F13: chrome dark scan shots render light in 14 of 16 variants; the firefox dark shots are correct. Shot harness: colour scheme applied too late in chrome (new, shot setup).
- F14: failed, no-engine, noreason and server-down shots look alike (same copy, same action set); the shot setups may not reach distinct states (new, shot setup; overlaps F2 and F3).

Skipped/unchecked: full gate (driver); the 64 non-scan PNGs in the same dir are not reviewed here.
