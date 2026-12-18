# Add-on calls of core and the untyped routes behind them

Research inventory for the api-contract work. No code was changed. Every call site below is a call the
add-on makes to kata core, grouped by the client module that makes it.

## Totals

Summed from the tables below.

- Add-on calls of core: 81 = 79 through `CoreClient` (83 grep hits in the client modules, minus 1 doc comment in `CoreClient` and 1 property line in `relayApi` = 81 grep call sites, minus the 2 generic wrappers) + 2 bypass calls (`CoreTransport.probe`, `fetchOidcSettings`).
- Calls rows in the Calls table: 81 = 79 client-module functions + 2 bypass rows (`CoreTransport.probe`, `fetchOidcSettings`).
- The 2 generic wrappers `CoreClient.request` and `CoreClient.requestStatus` have no row of their own (they forward the path of each call above).
- Rows with a typed 2xx schema: 68. Rows with an untyped 2xx schema: 13.
- Distinct untyped operations called: 13 (one row each; see the Untyped routes section).
- Bypass hits (not through `CoreClient`) that reach core: 2 (`CoreTransport.probe`, `fetchOidcSettings`).

## Grep commands used

- `Grep` `\.(request|requestStatus)\b` in `extension/src`, content mode: 93 hits in 19 files. 83 of them are in the `coreClient*.ts` modules; 10 are in other files (`background.ts`, `backgroundPanel.ts`, `cloudAdapters.ts` (3), `localModelPermission.ts`, `relayLoop.ts`, `sidepanelBoot.ts`, `sidepanelSettings.ts`, `sidepanelSignIn.ts`). Those 10 are chrome permissions, a panel message field, a cloud request body or an engine call, not core.
- `Grep` `\bfetch\(|fetchFn\(|new CoreTransport|new CoreClient|: CoreClient\b|CoreClient\)|CoreTransport\b` in `extension/src`.
- `grep -n -E "CoreClient|oidcSettings|sidepanelLink|CoreTransport|MESSAGES_PATH =|\bfetch"` on the non-client files that hold a client or fetch (`backgroundRescan.ts`, `config.ts`, `conceptScan.ts`, `offlineQueue.ts`, `scanSession.ts`, `ui/overlay/hlMenu.ts`, `ui/overlay/whichOne.ts`, `ui/panel/signin.tsx`, `oidcAuth.ts`, `oidcSettings.ts`, `sidepanelLink.ts`, `cloudCall.ts`, `relayLoop.ts`, `sidepanelBoot.ts`, `sidepanelHandlers.ts`).
- `Grep` `exam-mode/rules|exam-mode/import|jokes/next|/summary|progress"|extension-settings|scan/overview|health/deep` in `tests`, to find the tests that name each untyped route.
- Operation list: `jq` over `docs/openapi.json` (paths, methods, 2xx response schema), written to the scratchpad.

## Calls

Matching openapi operation is read from `docs/openapi.json`. "typed" means a named schema with properties, an array of a named schema, or a 204. "untyped" means a free inline object or no schema (`free:?`, `free:object`).

### extension/src/coreClient.ts

| Function | Method | Path template and keys | Hand-written reply | Openapi operation | 2xx typed |
|---|---|---|---|---|---|
| `CoreClient.enqueue` | POST | `/jobs` (body `payload`, `kind` absent) | `{ id: number }` | POST /jobs | typed (EnqueueResponse) |
| `CoreClient.enqueueKind` | POST | `/jobs` (body `payload`, `kind`) | `{ id: number }` | POST /jobs | typed |
| `CoreClient.chooseConcept` | POST | `/scan/choice` (body topic_id, word, concept_id) | void | POST /scan/choice | typed (204) |
| `CoreClient.reassignConcept` | POST | `/scan/reassign` (body) | void | POST /scan/reassign | typed (204) |
| `CoreClient.undoConceptMerge` | POST | `/concepts/merges/{merge_id}/undo` | void | POST /concepts/merges/{merge_id}/undo | typed (204) |
| `CoreClient.sortedConcepts` | GET | `/concepts/sorted` (query sort, order) | `ConceptListRow[]` | GET /concepts/sorted | typed (array of ConceptListOut) |

### extension/src/coreClientConcepts.ts

| Function | Method | Path template and keys | Hand-written reply | Openapi operation | 2xx typed |
|---|---|---|---|---|---|
| `getClassification` | GET | `/scan/classification` (query page_key) | `ScanClassification` (inline object) | GET /scan/classification | typed (ClassificationOut) |
| `topicOverview` | GET | `/scan/overview` (query topic_id) | inline `{ topic_id, area, topic, counts, concepts[{ concept_id, label, state }] }` | GET /scan/overview | untyped (free:object) |

### extension/src/coreClientCourses.ts

| Function | Method | Path template and keys | Hand-written reply | Openapi operation | 2xx typed |
|---|---|---|---|---|---|
| `listCourses` | GET | `/v1/courses` | `{ items: CourseSummary[] }` | GET /v1/courses | typed (CoursePageOut) |
| `listCoursesMeta` | GET | `/v1/courses` | `CourseListMeta` | GET /v1/courses | typed (CoursePageOut) |
| `createCourse` | POST | `/v1/courses` (body title) | `CourseAccepted` | POST /v1/courses | typed (202 CourseAcceptedOut) |
| `regenerateCourse` | POST | `/v1/courses/{course_id}/regenerate` | `CourseAccepted` | POST /v1/courses/{course_id}/regenerate | typed (202 CourseAcceptedOut) |
| `regeneratePreview` | GET | `/v1/courses/{course_id}/regenerate-preview` | `RegeneratePreview` | GET /v1/courses/{course_id}/regenerate-preview | typed (RegeneratePreviewOut) |
| `deleteCourse` | DELETE | `/v1/courses/{course_id}` | `void` (returns true) | DELETE /v1/courses/{course_id} | typed (204) |
| `getProgress` | GET | `/v1/courses/{course_id}/progress` | `CourseProgress` | GET /v1/courses/{course_id}/progress | untyped (free:?) |
| `putProgress` | PUT | `/v1/courses/{course_id}/progress` (header If-Match = revision, raw body) | `ProgressSaved` | PUT /v1/courses/{course_id}/progress | untyped (free:?) |

### extension/src/coreClientExamMode.ts

| Function | Method | Path template and keys | Hand-written reply | Openapi operation | 2xx typed |
|---|---|---|---|---|---|
| `startSession` | POST | `/exam-mode/sessions` (body site host) | `ExamModeSession` | POST /exam-mode/sessions | typed (SessionOut) |
| `getSession` | GET | `/exam-mode/sessions/{session_id}` | `ExamModeSession` | GET /exam-mode/sessions/{session_id} | typed (SessionOut) |
| `getRules` | GET | `/exam-mode/rules` | `unknown` | GET /exam-mode/rules | untyped (free:object) |
| `endSession` | POST | `/exam-mode/sessions/{session_id}/end` | `ExamModeSession` | POST /exam-mode/sessions/{session_id}/end | typed (SessionOut) |
| `saveResult` | POST | `/exam-mode/sessions/{session_id}/result` (body) | `ExamModeSession` | POST /exam-mode/sessions/{session_id}/result | typed (SessionOut) |
| `postSignal` | POST | `/exam-mode/sessions/{session_id}/signals` (body) | `ExamModeSignalReply` via `requestStatus` | POST /exam-mode/sessions/{session_id}/signals | untyped (free:?) |
| `postPage` | POST | `/exam-mode/sessions/{session_id}/pages` (body text) | `ExamModePageReply` via `requestStatus` | POST /exam-mode/sessions/{session_id}/pages | untyped (free:?) |
| `listProposals` | GET | `/exam-mode/sessions/{session_id}/proposals` | `ExamModeProposal[]` | GET /exam-mode/sessions/{session_id}/proposals | typed (array of ExamModeProposalOut) |
| `confirmProposal` | POST | `/exam-mode/sessions/{session_id}/proposals/confirm` (body) | `ExamModeProposalDecision` | POST /exam-mode/sessions/{session_id}/proposals/confirm | typed (200 DecisionOut) |
| `dismissProposal` | POST | `/exam-mode/sessions/{session_id}/proposals/dismiss` (body key) | `ExamModeProposalDecision` | POST /exam-mode/sessions/{session_id}/proposals/dismiss | typed (200 DecisionOut) |
| `postImport` | POST | `/exam-mode/import` (raw text body) | `ExamImportTicket` | POST /exam-mode/import | untyped (free:?) |
| `getImport` | GET | `/exam-mode/import/{ticket}` via `requestStatus` | `ExamImportPreviewBody` in `{ status, body? }` | GET /exam-mode/import/{ticket} | untyped (free:?) |
| `confirmImport` | POST | `/exam-mode/import/{ticket}/confirm` (body positions) | `{ session_id: number }` | POST /exam-mode/import/{ticket}/confirm | untyped (free:?) |

### extension/src/coreClientLibrary.ts

| Function | Method | Path template and keys | Hand-written reply | Openapi operation | 2xx typed |
|---|---|---|---|---|---|
| `markConceptViewed` | POST | `/concepts/{concept_id}/viewed` | void | POST /concepts/{concept_id}/viewed | typed (204) |
| `listIgnored` | GET | `/concepts/ignored` | `IgnoredConcept[]` | GET /concepts/ignored | typed (array of IgnoredConceptOut) |
| `ignoreConcept` | PUT | `/concepts/{concept_id}/ignore` | void | PUT /concepts/{concept_id}/ignore | typed (204) |
| `deleteConcept` | DELETE | `/concepts/{concept_id}` | void | DELETE /concepts/{concept_id} | typed (204) |
| `unignoreConcept` | DELETE | `/concepts/{concept_id}/ignore` | void | DELETE /concepts/{concept_id}/ignore | typed (204) |
| `listConceptAliases` | GET | `/concepts/{concept_id}/aliases` | `ConceptAlias[]` | GET /concepts/{concept_id}/aliases | typed (array of ConceptAliasOut) |
| `addConceptAlias` | POST | `/concepts/{concept_id}/aliases` (body alias) | `ConceptAlias` | POST /concepts/{concept_id}/aliases | typed (ConceptAliasOut) |
| `listNamedLists` | GET | `/v1/lists` | `NamedList[]` | GET /v1/lists | typed (array of ListOut) |
| `createNamedList` | POST | `/v1/lists` (body name) | `NamedList` | POST /v1/lists | typed (ListOut) |
| `listListItems` | GET | `/v1/lists/{list_id}/items` | `{ items: ListItem[] }` | GET /v1/lists/{list_id}/items | typed (ListItemsOut) |
| `addConceptsToList` | POST | `/v1/lists/{list_id}/concepts` (body concept_ids) | `{ added: number }` | POST /v1/lists/{list_id}/concepts | typed (AddedOut) |
| `requestSummary` | POST | `/summary` (body url, text) | `SummaryReply` | POST /summary | untyped (free:?) |
| `cachedSummary` | GET | `/summary` (query url, text_sha256) | `{ summary: string }` | GET /summary | typed (SummaryOut) |
| `nextJoke` | GET | `/jokes/next` | `Joke` | GET /jokes/next | untyped (free:?) |
| `listJokeSources` | GET | `/jokes/sources` | `JokeSource[]` | GET /jokes/sources | typed (array of SourceOut) |

### extension/src/coreClientMarks.ts

| Function | Method | Path template and keys | Hand-written reply | Openapi operation | 2xx typed |
|---|---|---|---|---|---|
| `jobStatus` | GET | `/jobs/{job_id}` | `JobStatus` | GET /jobs/{job_id} | typed (JobStatusResponse) |
| `setKnown` | PUT | `/marks/{topic_id}` (body status "known") | void | PUT /marks/{topic_id} | typed (MarkOut, reply not read) |
| `listMarks` | GET | `/marks` | `MarkRow[]` | GET /marks | typed (array of MarkOut) |
| `listConceptMarks` | GET | `/concepts/marks` | `ConceptMark[]` | GET /concepts/marks | typed (array of ConceptMarkOut) |
| `setConceptMark` | PUT | `/concepts/{concept_id}/mark` (body state, evidence) | `ConceptMark` | PUT /concepts/{concept_id}/mark | typed (ConceptMarkOut) |
| `reviewTree` | GET | `/v1/review/tree` (query q, state repeated, ids) | `ReviewArea[]` | GET /v1/review/tree | typed (array of AreaOut) |
| `reviewConcepts` | GET | `/v1/review/concepts` (query q, state, ids, sort, order) | `ReviewConcept[]` | GET /v1/review/concepts | typed (array of ReviewConceptOut) |
| `lessonCheck` | POST | `/lesson-check` (body) | `{ results: LessonCheckResult[] }` | POST /lesson-check | typed (LessonCheckOut) |
| `blockState` | POST | `/concepts/block-state` (body concept_ids) | `{ state: BlockState }` | POST /concepts/block-state | typed (BlockStateOut) |

### extension/src/coreClientModelhost.ts

| Function | Method | Path template and keys | Hand-written reply | Openapi operation | 2xx typed |
|---|---|---|---|---|---|
| `queue` (inside `modelhostApi`; used by `modelhostUp`, `modelhostUse`, `modelhostMeasure`, `modelhostStatus`, `modelhostResult`) | POST | `/jobs` (body payload, kind) | `{ id: number }` | POST /jobs | typed (EnqueueResponse) |

### extension/src/coreClientRelay.ts

| Function | Method | Path template and keys | Hand-written reply | Openapi operation | 2xx typed |
|---|---|---|---|---|---|
| `takeNext` | GET | `/relay/next` (query target repeated, format=2) | `unknown`, checked by `isNextBody`; 204 gives null | GET /relay/next | typed (NextResponse, 204) |
| `failCall` | POST | `/relay/{job_id}/fail` (query lease_expires_at; body reason, rule, found_in) | void | POST /relay/{job_id}/fail | typed (204) |
| `postResult` | POST | `/relay/{job_id}/result` (query lease_expires_at; body result) | void | POST /relay/{job_id}/result | typed (204) |

### extension/src/coreClientSourceRead.ts

| Function | Method | Path template and keys | Hand-written reply | Openapi operation | 2xx typed |
|---|---|---|---|---|---|
| `startSourceRead` | POST | `/v1/tracks/{track_id}/source-reads` (body) | `{ job_id: unknown }` | POST /v1/tracks/{track_id}/source-reads | typed (202 SourceReadQueuedOut) |

### extension/src/coreClientTracks.ts

| Function | Method | Path template and keys | Hand-written reply | Openapi operation | 2xx typed |
|---|---|---|---|---|---|
| `listTracks` | GET | `/v1/tracks` (query limit, before_id) | `TrackPage` | GET /v1/tracks | typed (TrackPageOut) |
| `createTrack` | POST | `/v1/tracks` (body) | `Track` | POST /v1/tracks | typed (201 TrackOut) |
| `getTrack` | GET | `/v1/tracks/{track_id}` | `Track` | GET /v1/tracks/{track_id} | typed (TrackOut) |
| `patchTrack` | PATCH | `/v1/tracks/{track_id}` (body) | `Track` | PATCH /v1/tracks/{track_id} | typed (TrackOut) |
| `deleteTrack` | DELETE | `/v1/tracks/{track_id}` | void | DELETE /v1/tracks/{track_id} | typed (204) |
| `listGoals` | GET | `/v1/tracks/{track_id}/goals` | `Goal[]` | GET /v1/tracks/{track_id}/goals | typed (array of GoalOut) |
| `createGoal` | POST | `/v1/tracks/{track_id}/goals` (body) | `Goal` | POST /v1/tracks/{track_id}/goals | typed (201 GoalOut) |
| `listGoalSources` | GET | `/v1/tracks/{track_id}/goals/{goal_id}/sources` | `GoalSource[]` | GET /v1/tracks/{track_id}/goals/{goal_id}/sources | typed (array of SourceOut) |
| `addGoalSource` | POST | `/v1/tracks/{track_id}/goals/{goal_id}/sources` (body) | `GoalSource` | POST /v1/tracks/{track_id}/goals/{goal_id}/sources | typed (201 SourceOut) |
| `listGoalsBatch` | GET | `/v1/tracks/goals` (query track_ids) | `{ goals: Record<number, Goal[]> }` | GET /v1/tracks/goals | typed (GoalsBatchOut) |
| `createGoalList` | POST | `/v1/tracks/{track_id}/goals/{goal_id}/list` (body) | `GoalList` | POST /v1/tracks/{track_id}/goals/{goal_id}/list | typed (201 GoalListOut) |
| `addDecisionPoint` | POST | `/v1/tracks/{track_id}/decision-points` (body) | `DecisionPoint` | POST /v1/tracks/{track_id}/decision-points | typed (201 PointOut) |
| `addQuizSource` | POST | `/quiz/sources` (body url) | `EnqueueResponse`, returns its id | POST /quiz/sources | typed (202 EnqueueResponse) |
| `listAllowedSources` | GET | `/quiz/sources` | `AllowedSource[]` | GET /quiz/sources | typed (array of AllowedSourceOut) |
| `trustAllowedSource` | POST | `/quiz/sources/{source_id}/trust` | void | POST /quiz/sources/{source_id}/trust | typed (204) |
| `removeAllowedSource` | POST | `/quiz/sources/{source_id}/revoke` | void | POST /quiz/sources/{source_id}/revoke | typed (204) |
| `miniQuiz` | GET | `/quiz/mini` | `MiniQuestion[]` | GET /quiz/mini | typed (array of QuestionOut) |
| `importExamResult` | POST | `/exams/import` (raw text body) | `ExamResult` | POST /exams/import | typed (ExamOut) |
| `confirmExamResult` | POST | `/exams/{result_id}/confirm` (body concept_ids) | `ExamResult` | POST /exams/{result_id}/confirm | typed (ExamOut) |
| `dismissExamResult` | POST | `/exams/{result_id}/dismiss` | `ExamResult` | POST /exams/{result_id}/dismiss | typed (ExamOut) |

### extension/src/coreClientUsage.ts

| Function | Method | Path template and keys | Hand-written reply | Openapi operation | 2xx typed |
|---|---|---|---|---|---|
| `getAddonUsage` | GET | `/usage` | `{ addon?: AddonModelUsage[] }` | GET /usage | typed (UsageReadOut) |

### Bypass rows (core calls that do not go through `CoreClient`)

| Function | Method | Path template and keys | Hand-written reply | Openapi operation | 2xx typed |
|---|---|---|---|---|---|
| `CoreTransport.probe` (reached as `CoreClient.probe`, and from `linkProbe` in `extension/src/sidepanelLink.ts`) | GET | `/v1/health/deep` (no keys, no auth) | `HealthReport` | GET /v1/health/deep | untyped (free:?) |
| `fetchOidcSettings` in `extension/src/oidcSettings.ts` | GET | `/v1/oidc/extension-settings` | `OidcSettings` | GET /v1/oidc/extension-settings | untyped (free:object) |

## Completeness

Grep totals of `\.(request|requestStatus)\b` against the Calls rows, by client module. Difference = hits that are not call sites.

| Module | Grep hits | Call sites | Rows | Difference and reason |
|---|---|---|---|---|
| `coreClient.ts` | 9 | 8 | 6 | 1 doc comment; 2 call sites are the generic wrappers `transport.request` and `transport.requestStatus`, no row |
| `coreClientConcepts.ts` | 2 | 2 | 2 | none; both calls split over lines (generic on one line, path on the next) |
| `coreClientCourses.ts` | 8 | 8 | 8 | none |
| `coreClientExamMode.ts` | 13 | 13 | 13 | none |
| `coreClientLibrary.ts` | 15 | 15 | 15 | none; `cachedSummary` path is on the next line |
| `coreClientMarks.ts` | 9 | 9 | 9 | none |
| `coreClientModelhost.ts` | 1 | 1 | 1 | one helper `queue` serves five modelhost functions |
| `coreClientRelay.ts` | 4 | 3 | 3 | 1 property line (`request` field of the returned call); no row |
| `coreClientSourceRead.ts` | 1 | 1 | 1 | none; path on the next line |
| `coreClientTracks.ts` | 20 | 20 | 20 | none |
| `coreClientUsage.ts` | 1 | 1 | 1 | none |
| Total | 83 | 81 | 79 | plus 2 bypass rows = 81 rows |

Calls without a generic type argument (13): `chooseConcept`, `reassignConcept`, `undoConceptMerge`, `markConceptViewed`, `ignoreConcept`, `deleteConcept`, `unignoreConcept`, `setKnown`, `deleteTrack`, `trustAllowedSource`, `removeAllowedSource`, `failCall`, `postResult`.

Calls split over lines (7): `getClassification`, `topicOverview`, `cachedSummary`, `startSourceRead`, `listGoalSources`, `addGoalSource`, `createGoalList`.

Non-core grep hits (10) are not in the table: chrome permissions (`background.ts`, `sidepanelSettings.ts`, `sidepanelSignIn.ts`, `sidepanelBoot.ts`, `localModelPermission.ts`), a panel message field (`backgroundPanel.ts`), cloud request bodies (`cloudAdapters.ts`, 3 hits), and an engine call (`relayLoop.ts`).

## Bypass

Each hit of the bypass grep, classified. "core" hits get a Calls row (the 2 bypass rows above are the only ones that do not go through a `CoreClient` method).

| File | Hit | Classification | Reason |
|---|---|---|---|
| `backgroundBackend.ts` | `fetch` option of the `CoreClient` it builds | core | The fetch is the transport's `fetchImpl`; the calls go through `CoreClient` methods already listed |
| `backgroundBackend.ts` | `MODELHOST_QUEUE` holding `CoreClient` | core | Calls `modelhostApi` functions, rows above |
| `backgroundBackendExamMode.ts` | `fetchRules(client: CoreClient)` | core | Calls `getRules`, row above |
| `backgroundBackendExamMode.ts` | `endOnCore(client: CoreClient)` | core | Calls `endSession`, row above |
| `backgroundBackendLibrary.ts` | `clientFor(session): CoreClient` | core | Holder only; calls go through `libraryApi` rows |
| `backgroundBackendPublish.ts` | `clientFor(session): CoreClient` | core | Holder only; calls go through `coreClientCourses` / `coreClientTracks` rows |
| `backgroundBackendSignIn.ts` | `clientAt(baseUrl): CoreClient` | core | Holder only; calls go through `CoreClient` rows |
| `backgroundRescan.ts` | `clientFor(session): CoreClient` (type import) | core | Holder only |
| `conceptScan.ts` | `CoreClient` picked for the concept scan | core | Holder only; the scan calls `enqueue`, `jobStatus` and `getClassification` rows |
| `offlineQueue.ts` | `CoreClient` injected into the queue | core | Holder only; the queue sends through `CoreClient` rows |
| `scanSession.ts` | `Pick<CoreClient, "enqueue" \| "jobStatus">` | core | Holder only; rows `enqueue`, `jobStatus` |
| `ui/overlay/hlMenu.ts` | `Pick<CoreClient, "chooseConcept" \| "reassignConcept" \| "undoConceptMerge">` | core | Holder only; rows above |
| `ui/overlay/whichOne.ts` | `Pick<CoreClient, "chooseConcept">` | core | Holder only; row above |
| `sidepanelHandlers.ts` | `allowlistClient` and the client at the review handler, both `new CoreClient` with a wrapped fetch | core | Calls allowlist and review wrappers, rows above |
| `sidepanelLink.ts` | `new CoreClient({ fetchImpl: fetchFn })` then `client.probe()` | core | Calls the `probe` bypass row; `OfflineQueue` also takes the client |
| `sidepanelBoot.ts` | `fetchFn: (input, init) => fetch(input, init)` in the sidepanel api | core | Passed to `linkProbe`, which probes core (the `probe` row) |
| `relayLoop.ts` | `relayFor` builds `new CoreClient` | core | Relay rows `takeNext`, `failCall`, `postResult` |
| `relayLoop.ts` | `fetch: (input, init) => fetch(input, init)` in engine deps | not core | Engine dependency: model calls outside core |
| `cloudCall.ts` | `fetchFn(`${stored.baseUrl}/v1/messages`)` | not core | The user's cloud model provider, not core |
| `cloudAdapters.ts` | `fetchFn(url, ...)` | not core | Cloud model adapters |
| `localModel.ts`, `relayModel.ts` | `fetchFn(localModelUrl(...))` | not core | Local model host, not core |
| `oidcAuth.ts` | `deps.fetch(`${settings.issuer}/token`)` | not core | Token call to the OIDC issuer, an identity provider, not kata core |
| `oidcSettings.ts` | `fetchOidcSettings` default `fetch` | core | Bypass row `GET /v1/oidc/extension-settings` |
| `coreClientTransport.ts` | `CoreTransport.probe` calls `this.fetchImpl` directly | core | Bypass row `GET /v1/health/deep` |
| `config.ts` | comments naming the core settings | not core | Comments only |
| `ui/panel/signin.tsx` | imports `OidcSettingsError` | not core | Error type only |

## Untyped routes

Each row is an operation called from the add-on whose 2xx schema is untyped. Route functions come from `lp nav symbols` on `core/kata_core/api/routes/`. Reply keys are from the returned dict or `JSONResponse` content in the route function. Tests are named from the path grep. "Asserts" lists the test functions whose assert lines pin the reply (status or body). "None found" lists the reply parts that no assert line pins.

### GET /exam-mode/rules, route `get_rules` (dict)

- Reply 200: `version`, `rules` (a list of the rule dataclass, each converted with `asdict`; the rule fields are not listed here).
- 503 with `detail` "exam rules unavailable" when the rules file fails to load. The body does not name the file.
- Conditional keys: none.
- Asserts: `tests/core/test_exam_mode_rules.py::test_rules_route_returns_shipped_rules_for_signed_in_user` (200: `version` equals 1, `rules` ids); `tests/core/test_exam_mode_rules.py::test_rules_route_answers_503_without_the_path_when_file_is_bad` (503 status; the file path is absent from the body).
- None found: the 503 `detail` text; any rule field other than `id`.

### POST /exam-mode/import, route `post_import` (JSONResponse)

- 202: `ticket`, `status`.
- 413 and 422 and 503 are `HTTPException` or `JSONResponse` with `detail`.
- Conditional keys: none.
- Asserts: `tests/core/test_exam_mode_file_import.py::test_post_queues_import_item_and_returns_ticket` (202, `status` equals "pending", `ticket` equals the queued item's ticket); `tests/core/test_exam_mode_file_import.py::test_post_over_cap_is_413_by_length_and_by_stream` (413 status); `tests/core/test_exam_mode_file_import.py::test_dropped_imports_free_the_store_for_a_new_post` (503 status).
- None found: 422 on this route; the 413 and 503 `detail` text.
- `tests/e2e/test_exam_mode_import.py::test_exam_import_confirm_saves_the_kept_questions` drives the import through the UI; it asserts UI text and the saved session, not this route's reply body.

### GET /exam-mode/import/{ticket}, route `get_import` (JSONResponse)

- 202: `ticket`, `status` (pending).
- 200: `ticket`, `status` ("ready"), `preview`. `preview` is a free-form inner document: the parsed questions of the exam file (the route reads `preview["questions"]` elsewhere). `preview` is present only at 200.
- 410 `detail` "preview expired"; 404 `detail`; 500 `detail` "preview state unknown".
- Asserts: `tests/core/test_exam_mode_file_import.py::test_preview_states_pending_ready_other_user_and_expired` (202, 200 with `preview` key, 404 for another user, 410 expired, status codes only for 202 and 410); `tests/core/test_exam_mode_file_import.py::test_worker_output_for_an_import_item_makes_the_ready_preview` (200: `preview` `title` and `questions`); `tests/core/test_exam_mode_file_import.py::test_import_output_that_fails_validation_is_422_and_the_ticket_is_gone` (404 after a failed output).
- None found: the 202 body `status` value; the 200 `status` value "ready"; the 500 `detail` "preview state unknown"; `preview` keys other than `title` and `questions`.

### POST /exam-mode/import/{ticket}/confirm, route `confirm_import` (JSONResponse)

- 200: `session_id`.
- 404, 409 (`detail` "preview not ready" or "an exam session is open"), 410 (`detail`), 422 from `_check_positions`.
- Conditional keys: none on 200.
- Asserts: `tests/core/test_exam_mode_file_import.py::test_confirm_saves_kept_questions_and_repeat_returns_same_id` (200 `session_id`; a repeat returns the same id); `tests/core/test_exam_mode_file_import.py::test_confirm_rejects_positions_outside_preview` (422 status); `tests/core/test_exam_mode_file_import.py::test_confirm_holds_the_confirm_lock_across_the_write` (200 status).
- None found: 404, 409 and 410 status or `detail` on this route; the 422 `detail` text.

### POST /exam-mode/sessions/{session_id}/signals, route `post_signal` (JSONResponse)

- 202: `position`, `status` (pending).
- 200: `position`, `recorded` (false, when the position is already recorded). `recorded` is absent on 202, `status` is absent on 200.
- 409 `detail` "session ended"; 503 `detail` "analysis lane full"; 404 and 422 are `HTTPException`.
- Asserts: `tests/core/test_api_exam_mode.py::test_signal_is_queued_with_text_only_in_the_lane` (202 status; signal row `pending`); `tests/core/test_api_exam_mode.py::test_repeated_position_is_200_and_changes_nothing` (200 status on repeat); `tests/core/test_api_exam_mode.py::test_signal_on_idle_session_is_409` (409 status); `tests/core/test_api_exam_mode.py::test_signal_with_lane_full_is_503_and_row_failed` (503 status); `tests/core/test_api_exam_mode.py::test_signal_choices_over_cap_is_422` (422 status).
- `_queue_question` in `tests/core/test_api_exam_analysis_machine.py` is a helper, not a test; it asserts the 202 status only.
- None found: the 202 body `position` and `status`; the 200 `recorded` key (false on repeat); the 409 and 503 `detail` text ("session ended", "analysis lane full").

### POST /exam-mode/sessions/{session_id}/pages, route `post_page` (JSONResponse)

- 202: `status` (pending), `queued`. `queued` is false when `[targets] exam_analyse` is the cloud target, and then nothing enters the lane.
- 409, 413 (`HTTPException`), 503 `detail`.
- Conditional keys: `queued` is always present on 202; its value depends on the config.
- Asserts: `tests/core/test_api_exam_mode.py::test_page_is_queued_as_a_page_item_with_text_only_in_the_lane` (`queued` true); `tests/core/test_api_exam_mode.py::test_page_with_cloud_target_is_202_and_queues_nothing` (`queued` false); `tests/core/test_api_exam_mode.py::test_page_over_max_chars_is_413` (413 status); `tests/core/test_api_exam_mode.py::test_page_on_ended_session_is_409` (409 status); `tests/core/test_api_exam_mode.py::test_page_with_lane_full_is_503` (503 status).
- None found: the 202 `status` value; the 409, 413 and 503 `detail` text.

### POST /summary, route `request_summary` (JSONResponse)

- 200: `status` ("done"), `summary` (cached text).
- 202: `id` (the job id, `EnqueueResponse`). `status` and `summary` are absent on 202, `id` is absent on 200.
- 413 `detail` "text too large"; 422 `detail` from the summary payload error.
- Asserts: `tests/core/test_api_summary.py::test_post_queues_one_job_for_the_caller` (202, `id` is an int); `tests/core/test_api_summary.py::test_second_post_after_hook_is_cached_with_no_new_job` (200 body equals `{"status": "done", "summary": ...}`, so `id` is absent on 200); `tests/core/test_api_summary.py::test_text_over_max_is_413_and_queues_nothing` (413 status); `tests/core/test_api_summary.py::test_text_with_prompt_marker_is_422_and_queues_nothing` (422 status).
- None found: `status` and `summary` absent on 202; the 413 and 422 `detail` text.

### GET /jokes/next, route `get_next_joke` (JSONResponse)

- 200: `text`, `source_id`, `attribution`, `licence_name`, `licence_url`, from `JokeOut.model_dump()`. All five keys are always present; the route does not condition them, so a source row with no licence URL gives `licence_url` as whatever the source holds.
- 404 `detail` "jokes disabled" (asserted) and "no joke cached" (asserted).
- Tests: `tests/core/test_api_jokes.py` asserts both 404 `detail` strings.

### GET /v1/courses/{course_id}/progress, route `get_progress_doc` (JSONResponse, ETag header)

- 200: `revision`, `doc`. `doc` is the free-form course progress document (per-item `ok`, `bad`, `stage` counters in the tests).
- 404 `detail` "course not found".
- Asserts: `tests/core/test_api_course_progress.py::test_get_before_any_save_is_revision_zero` (200 body `{"revision": 0, "doc": None}`, ETag `"0"`); `tests/core/test_api_course_progress.py::test_put_saves_then_get_shows_revision_and_etag` (200 body `{"revision": 1, "doc": DOC}`, ETag `"1"`); `tests/core/test_api_course_progress.py::test_put_real_dojo_shape_pretty_printed_600kb_saves_verbatim` (`doc` keys `resetAt` and `exported_by`); `tests/core/test_api_progress_wire.py::test_round_trip_350kb_doc_is_byte_equal` (`doc` byte-equal to the PUT body); `tests/core/test_api_course_progress.py::test_foreign_course_is_404_for_get_and_put` (404 status).
- None found: the 404 `detail` "course not found".

### PUT /v1/courses/{course_id}/progress, route `put_progress_doc` (JSONResponse, ETag header)

- 200: `revision`, `evidence_written`, `skipped_items`. The client's `ProgressSaved` reads `revision` and `evidence_written` only.
- 412: `revision`, `doc` (the current document; the client reads these for `CoreConflictError`).
- 400, 404, 409 (`detail` "course is ..., not ready"), 413, 428 are errors.
- Asserts: `tests/core/test_api_course_progress.py::test_put_saves_then_get_shows_revision_and_etag` (200 body `{"revision": 1, "evidence_written": 1, "skipped_items": 0}`, ETag `"1"`); `tests/core/test_api_course_progress.py::test_put_with_stale_if_match_is_412_with_current_doc` (412 body `{"revision": 1, "doc": DOC}`); `tests/core/test_api_course_progress.py::test_put_import_stores_without_evidence` (200 body with `evidence_written` 0); `tests/core/test_api_progress_wire.py::test_second_put_with_same_counters_writes_no_evidence` (200 body with `evidence_written` 0); `tests/core/test_api_progress_wire.py::test_stale_if_match_is_412_with_revision_and_doc` (412 body and ETag); `tests/core/test_api_course_progress.py::test_put_without_if_match_is_428_and_stores_nothing` (428 status); `tests/core/test_api_course_progress.py::test_put_on_course_not_ready_is_409` (409 status); `tests/core/test_api_course_progress.py::test_put_above_cap_is_413` (413 status).
- None found: the 400 `detail` text; the 409 `detail` "course is ..., not ready"; the 404 `detail`.

### GET /scan/overview, route `get_scan_overview` (dict)

- 200: `topicId`, `area`, `topic`, `counts` (`new`, `learning`, `known`), `concepts` (list of `conceptId`, `label`, `state`).
- 404 `detail` "topic not found".
- Conditional keys: none.
- Tests: `tests/core/test_api_scan_overview.py` asserts `topicId`, `conceptId` and `state`.
- **Contract mismatch:** the client `topicOverview` reads snake_case `topic_id` and `concept_id` from this reply. The core sends camelCase. The client therefore returns `topicId` and each `conceptId` as `undefined`. Recorded here; not fixed in this research task.

### GET /v1/health/deep, route `deep_health` (JSONResponse; the probe)

- 200: `status` ("ok"), `checks` (map of check name to bool).
- 503: `status` ("fail"), `failed` (sorted list of failing check names), `checks`. `failed` is absent on 200.
- Tests: `tests/core/test_api_health.py` asserts the 200 body (`status`, `checks` with `db` and `migrations`) and the 503 bodies; `tests/core/test_core_flow.py` calls the route.

### GET /v1/oidc/extension-settings, route `extension_settings` (dict; bypass)

- 200: `issuer`, `client_id`.
- 503 `detail` "extension sign-in is not configured" (asserted).
- Conditional keys: none on 200.
- Tests: `tests/core/test_api_oidc_settings.py` asserts the 503 `detail`.

### Operations not checked in full

- The openapi operations that the add-on does not call (for example `/mcp` and `/v1/learn/courses/{course}/topic-stats`) are outside this inventory.
- The test files named above were found by path grep; their assert lines and test names were read with grep, and test bodies were not read in full.
