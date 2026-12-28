# Error inventory

One row per UI failure surface: what the user sees, the code or exception that triggers it, and the
source file and symbol that shows it. Cite symbols, not line numbers.

Copy for a failure comes from the failure table (`failureMessage` in `extension/src/ui/failureMessages.ts`)
when the failure has a code, from the `userMessage` mapping when it is a caught error, or from a
hard-coded string for a surface that has no table row.

| Surface | Trigger (code or exception) | Shown by (file, symbol) |
| --- | --- | --- |
| Scan chunk failure (failed-chunk row in the scan strip) | `scan:progress` event with `state` failed; `failedCode` and `failedDetail` carried from the worker | `extension/src/sidepanelScan.ts`, `applyScanProgress`; `extension/src/sidepanelViews.ts`, `renderScanTab` (`failed` flag to `renderScanStrip`) |
| Scan chunk Retry row | A chunk in a failed state; the Retry button calls `panel:scanRetryChunk`. A refused retry (exception or `reply.ok` false) keeps the failed row | `extension/src/sidepanelScan.ts`, `scanHandlers` → `onScanRetryChunk` |
| Scan whole-run failure (banner on scan-results screen) | `applyScanReply` on a non-ok reply (`scanErrorReason`), a scan error payload (`isScanError` → `resultErrorReason`), or a thrown `sendMessage` in `onScan` (reason `failed`) | `extension/src/sidepanelViews.ts`, `scanFailure` (`userMessage` of an Error named by `REASON_ERROR_NAME`); `extension/src/sidepanelScan.ts`, `scanHandlers` → `onScan` |
| Scan stopped by a fatal reason (one message and one button on the strip) | A chunk or graph part failed with a fatal code (`isFatalReason` in `extension/src/fatalReason.ts`): the scan stops, no more jobs queue, open jobs are cancelled, and `state.scanFatal` holds the code and detail | `extension/src/conceptScan.ts`, `fatalFailureOf`; `extension/src/scanGraphParts.ts`, `halt`; `extension/src/sidepanelScan.ts`, `scanFatalOf`; strip copy in `extension/src/sidepanelViews.ts` (`fatalCopy`, `fatalCode` to `renderScanStrip` in `extension/src/ui/panel/scanStrip.ts`) |
| Summary card failure | The summary job failed (stored code and detail, via `JobPollFailed`), the job still ran at the wait limit (`relay_timeout`), or the queue answer was 413 (`too_large`) | `extension/src/backgroundBackendLibrary.ts`, `summaryAnswer` / `postSummary`; shown in `extension/src/ui/card/cardSummary.tsx` (`failureMessage(status.code)`, plain error text without a code) |
| Courses list wait ended | The poll ran for `COURSE_POLL_MAX_WAIT_MS` with a course still queued or running; the wait line with Check again shows | `extension/src/coursePoll.ts` (`state.courseWaitEnded`); `extension/src/ui/panel/coursesTab.tsx` (`courseWaitEnded`, `COURSE_WAIT_COPY`), passed by `extension/src/sidepanelCoursesView.ts` |
| Scan server down | `state.link.serverUp === false`; scan button disabled | `extension/src/sidepanelViews.ts`, `renderScanTab` (`SCAN_RESULTS_TEXT.serverDown`) |
| Quiz generation failure | Worker `handle` in `worker/kata_worker/handlers/quiz.py` catches any non-core exception and calls `client.fail` with `reason_code(exc)`; panel sees the failed job | Panel quiz flow in `extension/src/sidepanelHandlers.ts`, `buildPanelHandlers` (review quiz close and retry paths); copy via `failureMessage(code)` |
| Explain call failure | Open item: no explain call site in `extension/src` (keyword search "explain": only the static note `EXPLAIN` in `extension/src/ui/panel/examResult.tsx`, not a call) | None: no symbol shows an explain failure |
| Course generation: offline | `CoreOfflineError` from the create-course call in `onCreateCourse` | `extension/src/ui/panel/courseGenerate.tsx`, submit handler (`SERVER_DOWN` = `TEXT_COURSE_GENERATE[10]`) |
| Course generation: core failure code | `CoreHttpError` with a `code` | `extension/src/ui/panel/courseGenerate.tsx`, submit handler (`failureMessage(err.code)`, message and details) |
| Course generation: HTTP, timeout or unreachable without code | `CoreHttpError`, `CoreTimeoutError` or `CoreUnreachableError` without a failure code | `extension/src/ui/panel/courseGenerate.tsx`, submit handler (`userMessage(err)`) |
| Course generation: anything else | Any other thrown value | `extension/src/ui/panel/courseGenerate.tsx`, submit handler (`FAILED`, the generic fallback) |
| Sign-in failure | `OidcSettingsError` (its own message); offline or timeout (`userMessage`); `CoreAuthError` or an Error named `AuthError` (`userMessage`); anything else | `extension/src/ui/panel/signin.tsx`, `signInFailureText` (fallback `FAILED` = `TEXT_SIGNIN[4]`) |
| Connect (server reachability) | Server down: `serverUp` false in the connection settings view | `extension/src/ui/panel/settingsPages.tsx`, `SettingsConnectionView` (`SERVER_DOWN`, shown as `conn-state`) |
| Local model Start, Measure, Status | Any thrown error from the modelhost request (`run` inside `renderLocalModel`, buttons `modelhost-start`, `modelhost-measure`, `modelhost-status`) | `extension/src/sidepanelLocalModel.ts`, `renderLocalModel` (`userMessage(err)`); a reply with `result.reason` shows `failureMessage(result.reason)` with its details |
| Local model save (turn-on check) | Probe failure in `checkTurnOn` gives `PROBE_FAILED_NOTICE`; missing model name gives `NEEDS_MODEL_NAME_NOTICE`; a `LocalModelSettingsError` shows its message; other errors show `userMessage(err)` | `extension/src/sidepanelLocalModel.ts`, `localModelHandlers` → `onSave` and `onCheck` |
| Cloud key save | `saveSetup` throws `Error` on a bad setup name, an empty key or a non-https base URL (`checkSetupName`, `checkCloudSettings`); storage errors | `extension/src/cloudSetups.ts`, `saveSetup`; shown as `notice: userMessage(err)` in `extension/src/sidepanelCloudSetups.ts` (`onSave` handler) |
| List save | Open item: `renderListEdit` is registered as the `list-edit` screen in `extension/src/ui/panel/screens.ts` (`SCREENS`), but no caller in `extension/src` opens that screen or passes its `onSave`, so no trigger is reachable. Intended trigger: a duplicate name or save error reported through the `error` prop | `extension/src/ui/panel/listEdit.tsx`, `ListEdit` (`ERROR_TEXT`: `SAVE_ERROR` for `save`, `DUPLICATE_ERROR` for `duplicate`) |
| Track save | `panel:createTrack` rejects: the form stays open | `extension/src/sidepanelTracks.ts`, `trackCreateHandlers` → `onCreate` (rejection); `extension/src/ui/panel/trackCreate.tsx`, submit (`setMessage(userMessage(err))`, fallback `FAILED`) |
| Offline server (global) | `CoreOfflineError`, `isOfflineError` (network `TypeError`, "failed to fetch", "core is unreachable"), or a timeout | `extension/src/ui/userMessage.ts`, `userMessage` → network row of `failureMessage`; per-screen `SERVER_DOWN` constants in courses, course generate and scan results |
| Stateful menu and overlay notes | `userMessage(err)` from a failed action | `extension/src/ui/stateMenu.ts` (`setNote`); `extension/src/ui/overlay/whichOne.ts` (`setNote`) |
| Courses list load | `loadPanelCourses` throws; lists still load | `extension/src/ui/panel/coursesTab.tsx` (`setError(userMessage(err))`) |

Not UI-facing: the relay loop in `extension/src/relayLoop.ts` (`relayPass`, started by `startLocalRelay` in `extension/src/background.ts`) answers core relay jobs. Its failure reasons are posted to the core, not shown in the panel, so they have no row here. The posted reason is one of the shared provider reasons of `extension/src/providerReasons.ts` (`PROVIDER_REASONS`): the cloud adapters map statuses and body markers to `auth`/`no_credit`/`model_not_found`/`too_large`, and `relayReasonOf` (`extension/src/engineRoute.ts`) turns them into `key_rejected`/`offline`/`permission_missing` and the provider reasons; `refused`, `model_error` and `timeout` remain the non-provider reasons.

## Generic fallbacks

Each place that shows the generic copy, which is the unknown row of the failure table
(`failureMessage("unknown")`, text "Unexpected error.") or the generic hard-coded fallback string:

- `extension/src/ui/userMessage.ts`, `userMessage`: any error with no mapped code shows the unknown row. It also logs the error name to the console.
- `extension/src/ui/panel/statusText.ts`, `ERROR_TEXT` (`failed` reason): shows `failureMessage("unknown")`. This is the `ERROR_TEXT.failed` fallback for the status line.
- `extension/src/sidepanelScan.ts`, `applyScanReply` (a scan reply that is neither a result nor an error payload) and `scanHandlers` → `onScan` (a thrown `sendMessage`): set reason `failed`, which reads `ERROR_TEXT.failed`.
- `extension/src/sidepanelReview.ts`, `fetchReview`: a non-ok review reply sets reason `failed`.
- `extension/src/ui/panel/courseGenerate.tsx`, submit handler: any other thrown value shows `FAILED`.
- `extension/src/ui/panel/signin.tsx`, `signInFailureText`: any other error shows `FAILED` ("Could not sign in").
- `extension/src/ui/panel/trackCreate.tsx`: form error line falls back to `FAILED`.

Note: the name `TEXT_ERRORS.other` does not exist in the tree. Its equivalent is the unknown row
(`failureMessage("unknown")`), which the rows above name.
