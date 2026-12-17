# Add-on test files and TypeScript errors (api-contract, task-3)

Research record. Scope: the add-on under `extension/`. No tsconfig or test file is changed.

## Method

Patterns searched over `extension/tests` (Grep, output files only):

- `new Response(`, `stubGlobal('fetch'`, `globalThis.fetch`, `fetch = vi`, `CoreTransport`, `makeTransport`, `fakeCore`, `FakeCore`, `as CoreClient`
- `new CoreClient(`, `fetchImpl`, `createBackend(`, `stubGlobal('fetch'`
- `request: vi.fn`, `request: (`, `coreRequest`, `core.request`, `CoreClient\b`
- `from '../src/coreClient*'` imports (all `coreClient*` modules and `coreClientErrors`)

No `tests/helpers` module builds a core response: `tests/helpers` holds `preact.ts` and `shadow.ts` only. Each core-mock file defines its own `fakeAuth`, `BASE` and fetch fake. The shared-helper kind therefore has no member.

## Core-mock test files (C1, C5)

Status: `failing` = has tsc errors in the full run (table below); `clean` = none.

| test file | core-mock kind | source area | status |
|---|---|---|---|
| coreClient.test.ts | fetch mock via CoreClient fetchImpl | src/coreClient.ts HTTP client | clean |
| coreClientAllowedSources.test.ts | fetch mock via CoreClient fetchImpl | src/coreClientTracks.ts allowed sources | clean |
| coreClientExamMode.test.ts | fetch mock via CoreClient fetchImpl | src/coreClientExamMode.ts | clean |
| coreClientListItems.test.ts | fetch mock via CoreClient fetchImpl | src/coreClientLibrary.ts | clean |
| coreClientPathEncoding.test.ts | fetch mock via CoreClient fetchImpl | src/coreClientMarks.ts, coreClientCourses.ts, coreClientTracks.ts, coreClientLibrary.ts | clean |
| coreClientRelay.test.ts | fetch mock via CoreClient fetchImpl | src/coreClientRelay.ts | clean |
| coreClientSourceRead.test.ts | fetch mock via CoreClient fetchImpl | src/coreClientSourceRead.ts | clean |
| coreClientSourceReadWait.test.ts | fetch mock via CoreClient fetchImpl | src/coreClientSourceRead.ts wait path | clean |
| coreClientTracks.test.ts | fetch mock via CoreClient fetchImpl | src/coreClientTracks.ts | clean |
| cloudKeyLeak.test.ts | fetch mock via CoreClient fetchImpl | src/coreClientRelay.ts with cloud key | failing |
| relayImageWire.test.ts | fetch mock via CoreClient fetchImpl | src/coreClientRelay.ts image wire | failing |
| relayKeepaliveFlow.test.ts | fetch mock via CoreClient fetchImpl | src/coreClientRelay.ts keepalive | clean |
| relayLoop.test.ts | fetch mock via CoreClient fetchImpl | src/coreClientRelay.ts relay loop | clean |
| relayLoopConcurrency.test.ts | fetch mock via CoreClient fetchImpl | src/coreClientRelay.ts relay loop concurrency | clean |
| backgroundBackend.test.ts | fetch mock via createBackend fetchImpl | src/backgroundBackend.ts | clean |
| backgroundExamMode.test.ts | fetch mock via createBackend fetchImpl | src/backgroundBackendExamMode.ts | clean |
| bridge.test.ts | fetch mock via createBackend fetchImpl | src/bridge.ts | clean |
| examModeGate.test.ts | fetch mock via createBackend fetchImpl | src/examModeGate.ts | clean |
| identityWiring.test.ts | fetch mock via createBackend fetchImpl | identity wiring over background backend | clean |
| wiring.test.ts | fetch mock via createBackend fetchImpl | background wiring to core endpoints | failing |
| sidepanelHandlers.test.ts | stubGlobal fetch | sidepanel handlers, CoreHttpError path | failing |
| backgroundPanel.test.ts | fake CoreClient object | src/background.ts panel | failing |
| backgroundRescanFailures.test.ts | fake CoreClient object | src/backgroundRescan.ts | failing |
| backgroundRescanSingleFlight.test.ts | fake CoreClient object | src/backgroundRescan.ts single flight | failing |
| progressBridge.test.ts | fake CoreClient object | src/progressBridge.ts | failing |
| oidcSettings.test.ts | stubbed fetch | fetchOidcSettings (core settings endpoint) | clean |
| sidepanelLink.test.ts | fetch mock via stub | sidepanel link, core health check | failing |

Core-mock files: 27 (23 fetch mocks: 14 CoreClient fetchImpl, 6 createBackend fetchImpl, 3 other fetch stubs; 4 fake CoreClient objects). Failing: 9. Clean: 18.

Model-provider-only, listed apart (not core-response mocks). The engine rows are inferred from file name and search matches, not opened:

- cloudAdapters.test.ts: src/cloudAdapters.ts (failing)
- cloudCall.test.ts: src/cloudCall.ts (failing)
- localModel.test.ts: src/localModel.ts (failing)
- sidepanelLocalModel.test.ts: sidepanel local model (failing)
- relayModel.test.ts: model relay (clean)
- engine.test.ts: src/engine.ts (clean)
- engineCloudGateBudget.test.ts: src/engine.ts cloud gate (clean)
- engineLocalConnection.test.ts: src/engine.ts local connection (clean)
- sidepanelCloudKey.test.ts: cloud key check against a model provider, fetch fake (clean)

Matched, excluded (a search pattern hits, but the file builds no core response):

- sidepanelBoot.test.ts: `request: vi.fn` is the fake chrome origin permission request
- sidepanelFailureMessages.test.ts: `request: vi.fn` is a refusing chrome permission request; its fetch fake only rejects
- uiPanelShell.test.ts: `request: vi.fn` is the fake chrome permission request
- examModeFlow.test.ts: `request: vi.fn` is the fake chrome permission request
- oidcAuth.test.ts: fetch fake for the OIDC token endpoint of the auth provider

## tsc configuration (C2, C3)

Scratch configs live in the session scratchpad, a gitignored scratch folder inside the worktree (written below as `<scratch>`). Neither is tracked. The texts below are the verbatim configs; both were re-run in this record (see the logs named under Full run result).

Control config (C3), `tmp/tsconfig.control.json`, verbatim:

```json
{
  "extends": "/home/cam/workspace/kata/.wt/api-contract/phases/01-inventory/task-3/kata/extension/tsconfig.test.json",
  "compilerOptions": {
    "noEmit": true,
    "rootDir": "/home/cam/workspace/kata/.wt/api-contract/phases/01-inventory/task-3/kata/extension",
    "typeRoots": ["/home/cam/workspace/kata/.wt/api-contract/phases/01-inventory/task-3/kata/extension/node_modules/@types"]
  },
  "include": ["/home/cam/workspace/kata/.wt/api-contract/phases/01-inventory/task-3/kata/extension/src", "/home/cam/workspace/kata/.wt/api-contract/phases/01-inventory/task-3/kata/extension/tests/secretScan.test.ts"]
}
```

Full config (C2), `tmp/tsconfig.full.json`, verbatim:

```json
{
  "extends": "/home/cam/workspace/kata/.wt/api-contract/phases/01-inventory/task-3/kata/extension/tsconfig.test.json",
  "compilerOptions": {
    "noEmit": true,
    "rootDir": "/home/cam/workspace/kata/.wt/api-contract/phases/01-inventory/task-3/kata/extension",
    "typeRoots": ["/home/cam/workspace/kata/.wt/api-contract/phases/01-inventory/task-3/kata/extension/node_modules/@types"]
  },
  "include": [
    "/home/cam/workspace/kata/.wt/api-contract/phases/01-inventory/task-3/kata/extension/src",
    "/home/cam/workspace/kata/.wt/api-contract/phases/01-inventory/task-3/kata/extension/tests/**/*.ts",
    "/home/cam/workspace/kata/.wt/api-contract/phases/01-inventory/task-3/kata/extension/tests/**/*.tsx"
  ]
}
```

Command, run from the worktree root (local tsc, `--pretty false`):

    extension/node_modules/.bin/tsc -p <scratch>/tmp/tsconfig.control.json --pretty false
    extension/node_modules/.bin/tsc -p <scratch>/tmp/tsconfig.full.json --pretty false

Control result: 3 errors, all TS2591 in `extension/tests/secretScan.test.ts` (`node:fs`, `node:path`, `node:url`). No TS2688, TS5xxx or TS18003. Re-run in this record: same 3 errors (log `tmp/qrun-327146-1797508586304532756.log`).

Decision on TS2591: `@types/node` is not installed in the add-on (`extension/node_modules/@types` holds chai, chrome, deep-eql, estree, har-format, react, trusted-types). The errors come from test code importing `node:*` and globals such as `process`, `__dirname`. No scratch config fixes them without installing a dependency, so they are counted as test errors, not config errors. The full run has 66 TS2591 errors.

Full run result: 250 errors, 0 outside `extension/tests` (no `src` error). Log: `tmp/qrun-316217-1797508305222767802.log` in the scratchpad. Re-run in this record with the full config above: 250 errors again (log `tmp/qrun-327190-1797508588037898140.log`).

Top TS codes over the full run: TS2741 x69, TS2591 x66, TS2739 x36, TS2322 x17, TS2345 x14, TS2740 x11, TS2352 x7, TS2722 x7, TS7016 x5, TS2353 x5, TS2339 x5, TS2304 x4, TS7006 x2, TS18048 x2.

## Errors per test file (C4)

Errors per file come from the full tsc log. Total 250 equals the sum of the rows. Errors outside `extension/tests`: 0.

| test file | errors | top TS codes |
|---|---|---|
| backgroundPanel.test.ts | 4 | TS2740 x2, TS7006 x2 |
| backgroundRescanFailures.test.ts | 1 | TS2740 x1 |
| backgroundRescanSingleFlight.test.ts | 1 | TS2740 x1 |
| build.test.ts | 11 | TS2591 x8, TS7016 x2, TS2345 x1 |
| cardProgress.test.ts | 1 | TS18048 x1 |
| chromeIdDoc.test.ts | 4 | TS2591 x3, TS7016 x1 |
| cloudAdapters.test.ts | 4 | TS2591 x4 |
| cloudCall.test.ts | 1 | TS2739 x1 |
| cloudKeyLeak.test.ts | 1 | TS2353 x1 |
| examModeFlow.test.ts | 1 | TS2741 x1 |
| examModeRules.test.ts | 3 | TS2591 x3 |
| examModeWiring.test.ts | 1 | TS2345 x1 |
| failureSurfaces.test.ts | 1 | TS2741 x1 |
| jsx.test.tsx | 3 | TS2591 x3 |
| localModel.test.ts | 19 | TS2741 x19 |
| manifest.test.ts | 6 | TS2591 x4, TS7016 x2 |
| modelLevels.test.ts | 3 | TS2591 x3 |
| pageStub.test.ts | 3 | TS2591 x3 |
| progressBridge.test.ts | 1 | TS2353 x1 |
| relayImageWire.test.ts | 3 | TS2591 x3 |
| reviewScreen.test.ts | 4 | TS2322 x4 |
| scanner.test.ts | 3 | TS2591 x2, TS2304 x1 |
| secretScan.test.ts | 3 | TS2591 x3 |
| setup.test.ts | 1 | TS2339 x1 |
| sidepanel.test.ts | 20 | TS2741 x6, TS2739 x5, TS2322 x5 |
| sidepanelBoot.test.ts | 13 | TS2741 x8, TS2591 x4, TS2352 x1 |
| sidepanelFailureMessages.test.ts | 2 | TS2741 x2 |
| sidepanelHandlers.test.ts | 2 | TS2739 x1, TS2345 x1 |
| sidepanelLink.test.ts | 1 | TS2741 x1 |
| sidepanelLocalModel.test.ts | 3 | TS2741 x2, TS2353 x1 |
| sidepanelRetryWindow.test.ts | 1 | TS2322 x1 |
| trackViews.test.ts | 3 | TS2740 x3 |
| uiCourseScreens.test.ts | 1 | TS2741 x1 |
| uiCourses.test.ts | 22 | TS2739 x13, TS2722 x4, TS2352 x3 |
| uiCoursesSort.test.tsx | 1 | TS2741 x1 |
| uiCss.test.ts | 6 | TS2304 x3, TS2591 x2, TS2345 x1 |
| uiEmScreens.test.ts | 1 | TS2741 x1 |
| uiExamImportConfirm.test.ts | 7 | TS2591 x3, TS2322 x3, TS2353 x1 |
| uiExamModeProposals.test.ts | 5 | TS2591 x3, TS2741 x2 |
| uiExamModeResult.test.ts | 3 | TS2591 x3 |
| uiExamModeSwitch.test.ts | 3 | TS2591 x3 |
| uiExamProposalAliases.test.ts | 2 | TS2741 x2 |
| uiHlMenu.test.ts | 6 | TS2741 x6 |
| uiListItems.test.ts | 10 | TS2739 x3, TS2722 x3, TS2740 x3 |
| uiLists.test.ts | 1 | TS2352 x1 |
| uiNavigation.test.ts | 4 | TS2591 x3, TS2739 x1 |
| uiOverlay.test.ts | 1 | TS2339 x1 |
| uiPanelShell.test.ts | 3 | TS2741 x3 |
| uiPrimitives.test.ts | 2 | TS2339 x2 |
| uiScanFrame.test.ts | 1 | TS2741 x1 |
| uiScanResults.test.ts | 1 | TS2322 x1 |
| uiScanRows.test.ts | 2 | TS2322 x1, TS2345 x1 |
| uiScanStrip.test.ts | 3 | TS2741 x2, TS2345 x1 |
| uiSettings.test.ts | 13 | TS2741 x10, TS2739 x2, TS2353 x1 |
| uiStrings.test.ts | 7 | TS2591 x3, TS2739 x3, TS2740 x1 |
| uiTracks.test.ts | 9 | TS2739 x7, TS2345 x2 |
| wiring.test.ts | 8 | TS2591 x3, TS2345 x3, TS2352 x2 |
| **total** | **250** | |

Files with 0 errors (clean), 93 of 150 test files in `extension/tests`, including `helpers/preact.ts` and `helpers/shadow.ts`:

backgroundBackend.test.ts, backgroundExamMode.test.ts, bridge.test.ts, bridgeRegister.test.ts, browser.test.ts, cloudKey.test.ts, conceptScan.test.ts, conceptScanConcurrency.test.ts, conceptScanFailure.test.ts, conceptScanWait.test.ts, contentOwnWrite.test.ts, coreClient.test.ts, coreClientAllowedSources.test.ts, coreClientExamMode.test.ts, coreClientListItems.test.ts, coreClientModelhost.test.ts, coreClientPathEncoding.test.ts, coreClientRelay.test.ts, coreClientSourceRead.test.ts, coreClientSourceReadWait.test.ts, coreClientTracks.test.ts, engine.test.ts, engineCloudGateBudget.test.ts, engineLocalConnection.test.ts, examMode.test.ts, examModeContent.test.ts, examModeContentGate.test.ts, examModeGate.test.ts, examModeLeak.test.ts, examModeLocalDate.test.ts, examModePageText.test.ts, examModeQueue.test.ts, examModeReader.test.ts, failureMessages.test.ts, helpers/preact.ts, helpers/shadow.ts, highlight.test.ts, identityWiring.test.ts, localModelPermission.test.ts, offlineQueue.test.ts, oidcAuth.test.ts, oidcSettings.test.ts, overlayHost.test.ts, panelFallback.test.ts, readSourceProduction.test.ts, relayKeepalive.test.ts, relayKeepaliveFlow.test.ts, relayLoop.test.ts, relayLoopConcurrency.test.ts, relayModel.test.ts, rescan.test.ts, scanSession.test.ts, scanStripButtons.test.ts, serverUrl.test.ts, settingsStore.test.ts, setupWebAwesome.ts, shadowHost.test.tsx, sidepanelCloudKey.test.ts, sidepanelDraw.test.ts, sourceAddFailure.test.ts, sourcePickers.test.ts, sourceReadReason.test.ts, subjectGroups.test.ts, tokenStore.test.ts, trackCreate.test.ts, trackSourceWiring.test.ts, trackSources.test.ts, trackTree.test.ts, trackTreeWiring.test.ts, uiCard.test.ts, uiCloudKey.test.ts, uiExam.test.ts, uiFailureDetails.test.ts, uiHeaderCss.test.ts, uiJobsVisible.test.ts, uiJokeCloud.test.ts, uiOfflineQueueRoute.test.ts, uiPageChanged.test.ts, uiPanelScale.test.ts, uiPin.test.ts, uiQuiz.test.ts, uiQuizOptional.test.ts, uiQuizPinTiming.test.ts, uiReviewStyle.test.ts, uiScanEnd.test.ts, uiScanResultsAliases.test.ts, uiSettingsStyle.test.ts, uiSignin.test.ts, uiSignoutUnsynced.test.tsx, uiSortControl.test.tsx, uiSources.test.ts, uiTracksLine.test.ts, userMessage.test.ts

Counts: 57 failing rows, 93 clean files, 150 files total; 57 + 93 = 150.
