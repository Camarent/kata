# Vitest files a to l: decisions

Every vitest file of extension/tests whose name starts with a to l, one line each: path | keep, drop or merge | the test that still covers the behaviour.

Basis: no file pins a removed feature (syllabus import, plan triage, concept definition edit, scan-written aliases, I know this). The concept alias routes still exist in core, and alsoKnownAs is the live merge label. One file pair duplicates a case: the 204 DELETE case of coreClientTyped is merged into coreTransportTyped, because CoreClient.request delegates to CoreTransport.request. The sign-in test (identityWiring) and the core mocks test (coreMocks) are kept for the bump task. The live smoke file is opt-in and skipped without a key.

extension/tests/backgroundBackend.test.ts | keep | sends each chunk's scan:progress to the tab's content script as well
extension/tests/backgroundExamMode.test.ts | keep | start fetches the rules route once and stores the rules it serves
extension/tests/backgroundPanel.test.ts | keep | opens the side panel with the sender tab's windowId
extension/tests/backgroundRescanFailures.test.ts | keep | a rescan whose second chunk job fails keeps that chunk's old blocks
extension/tests/backgroundRescanSingleFlight.test.ts | keep | two rescan triggers while the first scan is unresolved run once
extension/tests/bridge.test.ts | keep | the injected text is the stub source called with the window and the channel
extension/tests/bridgeRegister.test.ts | keep | uses a wildcard host on the origin's scheme, so a non-default port still matches
extension/tests/browser.test.ts | keep | uses sidePanel.open with the window id when sidePanel exists
extension/tests/build.test.ts | keep | dist/%s has every output file
extension/tests/cardProgress.test.ts | keep | labels the latest running chunk by its position
extension/tests/cardRequestsCalibration.test.ts | keep | prefers the first new concept with an id
extension/tests/cardScanRunConcept.test.ts | keep | a done scan sets the page concept
extension/tests/cardSummaryAfterScan.test.tsx | keep | after a scan the summary shows the ready state, not the scan-first state
extension/tests/chromeIdDoc.test.ts | keep | docs/deployment.md names the chromiumapp.org redirect URL of the pinned key
extension/tests/cloudAdapters.test.ts | keep | accepts a well-formed v2 request and drops unknown keys
extension/tests/cloudAdaptersRetry.test.ts | keep | retries once after a 429 and returns the answer from the second reply
extension/tests/cloudCall.test.ts | keep | returns the raw body text on success
extension/tests/cloudKey.test.ts | keep | returns null when no key is stored
extension/tests/cloudKeyLeak.test.ts | keep | sends the key only in the Authorization header of the cloud call
extension/tests/conceptScan.test.ts | keep | carries each page block's heading onto its chunk blocks
extension/tests/conceptScanConcurrency.test.ts | keep | returns the blocks in page order when the jobs finish out of order
extension/tests/conceptScanFailure.test.ts | keep | emits the code and the provider outcomes of a failed job
extension/tests/conceptScanSources.test.ts | keep | fills each concept item's sources with the page url it was found on
extension/tests/conceptScanWait.test.ts | keep | a 45 s extract job is waited for: one extract call, chunk done
extension/tests/contentOwnWrite.test.ts | keep | does not report a DOM write made inside ownWrite to the page watcher
extension/tests/coreClient.test.ts | keep | a slow token refresh does not use up the request budget
extension/tests/coreClientAllowedSources.test.ts | keep | listAllowedSources sends GET /quiz/sources and parses the rows
extension/tests/coreClientConcepts.test.ts | keep | GETs /scan/classification with the page_key query and returns the classification
extension/tests/coreClientCourses.test.ts | keep | createCourse posts the title and returns the 202 accepted course
extension/tests/coreClientExamMode.test.ts | keep | startSession POSTs the site host
extension/tests/coreClientGraph.test.ts | keep | graphTopics GETs /v1/graph/topics and returns the tree
extension/tests/coreClientListItems.test.ts | keep | requests GET /v1/lists/{id}/items for the given list
extension/tests/coreClientMarks.test.ts | keep | sends GET /marks and returns the rows as the core sent them
extension/tests/coreClientModelhost.test.ts | keep | keeps rule and found_in of a secret block
extension/tests/coreClientPathEncoding.test.ts | keep | each client call encodes its path values so a slash cannot leave its segment
extension/tests/coreClientRelay.test.ts | keep | takeNext asks for format 2 and one target query value per target
extension/tests/coreClientRelayRoute.test.ts | keep | takeNext passes a good route through with the call
extension/tests/coreClientSourceRead.test.ts | keep | queues the read with the body and returns the job id
extension/tests/coreClientSourceReadWait.test.ts | keep | returns the rows of a job that finishes after MAX_WAIT_MS
extension/tests/coreClientStudy.test.ts | keep | each study call sends its method and url with the bearer token
extension/tests/coreClientStudyFront.test.ts | keep | each study goal call sends its method and path with the bearer token
extension/tests/coreClientTracks.test.ts | keep | each track call sends its method and url and returns the reply
extension/tests/coreClientTyped.test.ts | merge | 204 DELETE case moved into extension/tests/coreTransportTyped.test.ts (returns undefined for a 204 answer); typed GET case kept here: sends a typed GET with its path value and query to the right URL
extension/tests/coreMocks.test.ts | keep | answers a typed body with the declared status (core mocks test, kept for the bump task)
extension/tests/coreTransportTyped.test.ts | keep | returns undefined for a 204 answer: DELETE /v1/courses/{course_id} answers undefined and sends DELETE to the course url (receives the merged 204 case)
extension/tests/engine.test.ts | keep | local_first_ok_runs_local_and_stores_last_engine
extension/tests/engineCloudGateBudget.test.ts | keep | answers three queued local-target calls from the cloud
extension/tests/engineLocalConnection.test.ts | keep | connection_dropped_once_then_answers_retries_local_once
extension/tests/engineRoute.test.ts | keep | the route table cases (it.each)
extension/tests/engineRouteUnreachable.test.ts | keep | refused fetch and failed probe gives local_unreachable
extension/tests/engineRouteWiring.test.ts | keep | answers from the cloud tier and posts kata-m as a local_unreachable answer
extension/tests/examMode.test.ts | keep | is on after set and reads on
extension/tests/examModeContent.test.ts | keep | sends every question on the page, each at its own position
extension/tests/examModeContentGate.test.ts | keep | exam mode on: no highlight marks and no overlay attach
extension/tests/examModeFlow.test.ts | keep | the end click shows the result screen and fetches no proposals before it
extension/tests/examModeGate.test.ts | keep | auto-scans no listed site while exam mode is on
extension/tests/examModeLeak.test.ts | keep | the sentinel reaches only the request body of the send
extension/tests/examModeLocalDate.test.ts | keep | zero-pads month and day
extension/tests/examModePageText.test.ts | keep | returns the visible text in one line, without markup
extension/tests/examModeQueue.test.ts | keep | sends a reading once and reports sent on success
extension/tests/examModeReader.test.ts | keep | reads a question, its radio labels and the picked choice
extension/tests/examModeRules.test.ts | keep | keeps a valid rule
extension/tests/examModeWiring.test.ts | keep | flag on and a readable page: exactly one reading message
extension/tests/failureMessages.test.ts | keep | each failure code returns its own copy, not the unknown copy
extension/tests/failureSurfaces.test.ts | keep | shows the mapped message for the core failure code and a Details disclosure
extension/tests/highlight.test.ts | keep | adds kata-known or kata-new by the known flag
extension/tests/identityWiring.test.ts | keep | sign-in launches the supplied identity, not NO_IDENTITY (sign-in test, kept for the bump task)
extension/tests/jobPoll.test.ts | keep | returns the done status once the job reports done, after polling through running
extension/tests/jsx.test.tsx | keep | renders JSX into the DOM
extension/tests/live/cloudSmoke.live.test.ts | keep | anthropic adapter answers one short call (opt-in live test, skipped without a key)
extension/tests/localModel.test.ts | keep | accepts 127.0.0.1, localhost, ::1 and [::1]
extension/tests/localModelPermission.test.ts | keep | the route table of refused credentials (it.each)
