# Changelog

All notable changes to this project are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Entries are grouped by component: core, worker, extension, trainer, deploy.

## [0.6.31] - 2027-01-02

### Fixed

- turn a goal into a guided path of lessons

## [0.6.30] - 2027-01-01

### Fixed

- tell the tutor what the person reads and quiz from the points of the page

## [0.6.29] - 2027-01-01

### Fixed

- goals with a date, daily guidance and one reminder

## [0.6.28] - 2026-12-31

### Fixed

- keep one learning record per concept and ask before lowering Known

## [0.6.27] - 2026-12-31

- Maintenance release.

## [0.6.26] - 2026-12-31

### Fixed

- new panel layout with Today, This page, Goals and Library

## [0.6.25] - 2026-12-30

### Fixed

- send only changed parts, run cloud calls in parallel and show what scans cost

## [0.6.24] - 2026-12-29

### Fixed

- define what a concept is in the scan prompt

## [0.6.23] - 2026-12-29

### Fixed

- keep lettered lists, improve recall wording, make scan eval comparable

## [0.6.22] - 2026-12-29

- Maintenance release.

## [0.6.21] - 2026-12-29

### Fixed

- read each page part once
- one concept store with one id for page and study concepts

## [0.6.20] - 2026-12-28

### Fixed

- several cloud setups with ordered fallback per level

## [0.6.19] - 2026-12-28

### Fixed

- reset the shared browser before a harness test reads it

## [0.6.18] - 2026-12-27

### Fixed

- show the real reason of a failed model call and stop on fatal ones

## [0.6.17] - 2026-12-27

### Fixed

- record the right result for imported and observed exams

## [0.6.16] - 2026-12-27

### Fixed

- keep the side panel's work and fix its dead controls

## [0.6.15] - 2026-12-27

### Fixed

- mark concept words in page text and fix the page menus

## [0.6.14] - 2026-12-26

### Fixed

- show app name at narrow width and drop sign-out host box
- quiz right-answer mark sits apart from its choice on the card
- partial-scan browser test follows part wording
- show retry-all only for two or more failed chunks
- summary and quiz cards get the main cross; no empty topics heading
- keep sign-out host box so the connection page test holds
- defer card re-placement to a frame; select short-window case by name
- banner dot uses its tint token, not currentColor
- one box per panel button and a filled primary action
- question and answer on separate styled lines
- give the inline quiz pin its own readable surface

### Changed

- move quiz screen wiring into createQuiz in cardQuiz.tsx
- shared CardHead for the four card headers
- move card placement observers into watchPlacement

## [0.6.13] - 2026-12-26

### Fixed

- run the full Chrome tier when the UI selector fails
- browser engine and full-arm pins follow the shots selection
- list settings-cloud-key and settings-transcripts in report expected screens

### Changed

- state ui_changed exit 2 cases exactly
- name the browser-chrome job in the screenshot-selection line
- document screenshot selection, review rule and screen ids

## [0.6.12] - 2026-12-26

### Fixed

- clear add-source draft and track screen with the panel session
- aborted scan reports no events when Stop lands during page read
- hand the next case the extension panel tab again
- pin the capped pytest step line in the check-all report test
- stop the browser reset revisiting old origins
- refuse a used timing dir and resolve the output path
- click settings buttons through panel redraws
- quit the browser when the launch record fails; e2e records timing only
- skipped probe still records the published link
- picker row click falls back to WebDriver on a closed root

### Changed

- drop stale maxprocesses 4 literal from module doc
- name clearPanelSession as a sourceAddDraft clearing path
- drop internal pipeline names from gates report
- name the timing script, live_server, worker cap and draft state
- fix Firefox cause section wording and BEFORE reference
- name the Firefox extra time cause in the gates report

## [0.6.11] - 2026-12-25

### Fixed

- wrap the test file pattern in an object so knip reads the vitest config
- set_viewport returns only on a matching viewport; run its guard tests in the non-browser gate
- sweep dead browser roots that have no owner pid file
- quit shared browsers before removing the run root
- end the viewport wait once a resize has taken effect
- keep shots.py importable by shots-report and list em-import
- make the merge gate green after the node-env test split

### Changed

- scope the Firefox wait count to the alone run
- record the decision on the slower Firefox job
- record the full Firefox viewport wait count
- restore new in ungated browser bullets, fix moved set_viewport count
- fix wording in dev and stage docs
- document the faster gates in development and tests docs
- add skipped counts to browser rows and fix test count wording
- merge the shared browser imports
- correct run spread, failure causes and BEFORE counts in gate timing doc

## [0.6.10] - 2026-12-25

### Added

- panel reads for study quiz, grade and scoped mini quiz answer

### Fixed

- exam mode refuses quiz source add, pending source by detail code
- keep quiz mounted when free text is sent mid-quiz
- one choice-quiz controller for card and panel, failed send shows study copy
- read the source_pending code, not the plain detail string
- refuse a daily answer on a point hidden after today's answer
- grade read hides other users' private points and gates study.ask
- keep the typed quiz source address on the first draw
- close review findings a318 (stale-reply test, choose guard, named constant, Finish button tests)
- style the quiz-* session, view and result classes
- memoize quiz api so typing keeps quiz progress; restore out-of-order and disabled tests; cover explain without wiring
- style daily session, limit, finished and results classes
- do not resend a saved daily answer
- study errors get own message; calibrate names the concept
- move the failed-answer concept lookup SQL out of the route
- quiz and daily use only points the person has met
- add quiz.fetch_contact to the host config template
- correct wrong-answer contract in quiz routes docstring
- pin the job kind filter of the owner backfill
- pin the button path and clamp the history length
- require a host in web sources and pin http and second-goal sources
- int point_id from ask ref_ids; test re-answer after a done ask with no GRADE line

### Changed

- move the point visibility query out of the pure planner module
- one point_visible_to visibility rule for grade read, daily answer and attempt
- correct answer check, met-points rule, study buttons and quiz grading
- one grade-wait hook for the daily session and the quiz
- cold tests lower known on wrong answers, quiz questions per owner
- fix question-owner symbol and mark-known wording

## [0.6.9] - 2026-12-24

### Added

- print slowest pytest tests and a time budget warning in the gate
- apply durability-off settings to the throwaway test postgres

### Changed

- correct gate budget comment and db fixture docstring
- fix setup-cost claims and before-row condition
- describe template-copy test databases and gate budget

## [0.6.8] - 2026-12-24

### Added

- say why a page was refused and what was left out
- block memory keeps the word a concept was found under
- page reports its url, title and refusal on scan
- cancel route for queued and leased jobs
- scan output carries visible candidates and unseen chunk ids
- add nullable word column to scan_block_concepts

### Fixed

- move SCAN_CANCELLED to config to break the import cycle
- hide stale left-out line after a chunk retry
- list the scanPageOf test helper for knip
- keep badLines on the chunk done event type
- match study concept by also-known-as names
- send graph part as part object and requeue cancelled match jobs on rescan
- lift only the near_empty refusal for an explicit card Scan
- reuse the scan.graph job of an unchanged page part
- restore marks per tab and after the exam flag load
- redraw on a new page pick and pin the refusal and left-out texts
- style the unmatched assistant reason line
- a scan stopped after a no-concepts chunk keeps that block empty
- Stop on chunk-retry graph read, clear stale part failures, one part retry at a time
- test marks 404 for invisible topic, state empty-block choice in docstring
- match study concept end to end, drop match on page change, revert reflow
- type the study concept ref from GraphPageOut and test gate and panel routing
- clear the worker config cache in the scan browser test
- fix the merge gate: drop duplicate badLines key, make scanHandlers handlers required
- keep stored concept ids in block memory so a merge undo returns them
- expect bad_lines in the scanConcepts reply test
- Stop clears a pending rescan, retry reports cancelled, abort cancels pre-Stop open jobs

### Changed

- note scan.graph re-queue after a cancelled match job
- use SCAN_CANCELLED for every scan cancel error
- split conceptScan job and plan helpers into their own modules
- extension.md matches the scan code
- delete test-only block_concepts and parse_extraction
- document job cancel route and scan marks in core
- describe per-row storing and match jobs of the scan graph

## [0.6.7] - 2026-12-23

### Fixed

- hide merge undo rows on the scan tab in exam mode
- wrap Local model Start, Measure and Status in one row
- keep re-seen remembered concepts within the cap
- keep Stop when a late scan event beats the cancel reply

### Changed

- correct when the scan page is read on panel open
- fix track deadline claim and phone-width wording per review

## [0.6.6] - 2026-12-23

### Added

- cap new scan.match jobs per scan at max_match_jobs_per_scan

### Fixed

- clear stored graph on failed exam-mode read; pin flag gate on first open
- read exam mode through a call so the build keeps the check after await
- restore conftest opt-in gate; use shared sign_in_panel and SIGNIN_SUBMIT_SELECTOR
- return a track quiz to detail on tab change; drop dead match answer path
- skip stored answers when exam mode turns on during the page-key read
- accept the scan.match name_hit flag; add one-scan browser e2e
- keep the usage line across a graph reload, drop re-wrapped lines
- show why matching is paused when the stored engine note is set
- summary and main card read the stored scan of the page
- stop the Ask kata poll when the assistant screen is removed
- track quiz sends the mini quiz request; panel quizzes offer Retry on empty, error and timeout
- match the parse_error output of a rejected reply and the retry button
- say why Open course page and Start exam do nothing
- quiz shows no-questions, error and timeout messages with Retry
- no early or late pace claim while goal progress is 0
- show plain copy when exam mode refuses a scan
- remove match question rows from the scan results
- rescan only on changed block text, skip kata's own elements
- leave Known named concepts out of a new course

### Changed

- one Known rule in gaps.is_known; gap helpers move to trainer/course_gaps

## [0.6.5] - 2026-12-22

### Fixed

- keep the edited server URL when the form redraws after a rejected submit

## [0.6.4] - 2026-12-22

### Added

- read exam import replies as lines, drop unmarked-answer questions
- exam analyse and page replies in lines
- tag answers in one TAG line
- scan.graph prompt ordering rule, tolerant level and edge words, version 2
- course.generate payload carries each concept's definition

### Fixed

- source_read fails a reply whose only CONCEPT names are blank
- reuse tagged_lines for block fields and pin blank line in Q
- store an unmarked imported question as unsure, not wrong
- mark an unanswered import question Unknown
- accept a minimal correct scan_classify line reply
- raise on unusable concept lines; split optional fields out of _concept
- PIPE separator splits on bare pipes, default keeps the spaced-pipe rule
- audit scores scan_classify lines in the JSON form's structure
- scan.extract keeps the word rule and repeated blocks
- explain_back prompt labels points 1: not Point 1:

### Changed

- a blank-name-only source read reply fails the job
- course description and relaxed exam import rule
- drop ask_json and its JSON retry path
- list study_quick and tutor in tier table

## [0.6.3] - 2026-12-21

- Maintenance release.

## [0.6.2] - 2026-12-21

### Fixed

- export the pinned TEXT_ consts again

### Changed

- cite latency_summary by symbol, drop pinned line
- fix covering test cell in test-removal-log
- core.md concept matching bullet, drop bare paths
- fix read-route, merge-route and match-route claims
- drop I know this wording from state menu note
- add decision row for coreTransportTyped vitest file
- name the Known state button in round-trip test
- fix worker test decision row for fake model
- decide keep for each core test file m to z
- decide keep for each browser test file

## [0.6.1] - 2026-12-20

### Added

- drop planning_budget table in migration 0038 with down script

### Fixed

- drop dead links to removed syllabus and triage files
- drop links to removed syllabi files and sync generated API outputs

### Changed

- delete dead list_all_tracks and list_open_points
- drop dead links to removed planning tests
- drop definition route, note planning_budget drop in core doc
- unlink docs references to removed planning files
- remove plan routes and their tests
- drop links to removed syllabus handler and test
- remove concept definition PUT route

## [0.6.0] - 2026-12-20

### Added

- match question, merge list and undo client calls
- embedder candidate list at k for match eval
- add candidate-list match prompt builder with tests
- merge stores quote, model and prompt_version on kg_merges
- concept text, text hash and nearest concept vectors

### Fixed

- pin retrieval.revision in model embedder tests
- reject model embedder with empty retrieval.revision
- key the scan.match embedder cache on retrieval.revision
- shared concept_name, scan.match cache, shared-points-only judge side
- optional-call match and undo handlers in sidepanel test
- delete unmounted coreClientMatch module, empty knip baseline
- baseline unmounted coreClientMatch module for knip
- sync scan_match into extension task classes and regen OpenAPI artifacts
- document shared match merges, name 404 literals, assert accept applies merge
- scan.match applies the answer to the judged concept
- reverse-pair block by rejected only; rescan resolves names; cover error branches
- drop stray empty-list topic arg from upsert_concept test calls
- fail setup when torch source index is undeclared

### Changed

- single-user assumption and open items
- move match handlers to sidepanelMatch
- decisions entries for matching choices

## [0.5.2] - 2026-12-20

### Added

- fill concept item sources with the page url

### Fixed

- wiring scanConcepts expects page sources on concept items
- revert formatting churn in scan cancel files
- graph fixtures carry the trust field the schema requires
- shared click_retrying_stale helper for local-model browser tests
- drop dead rrow and also-known rules from scanRowsCss
- topic load failure keeps the graph view

### Changed

- describe state buttons instead of removed I know this button

## [0.5.1] - 2026-12-19

### Added

- extension client methods for goals, daily, transcripts and assistant
- project check event writes build attempts and known built
- goals store and routes with track concept import
- transcript and assistant ask purposes with prompts, line formats and targets
- pure daily planner with lowest-R due points and one core goal point
- shared concept name resolver with unmatched count
- extension study client methods
- explain back compare, attempts and route
- pure parser for KIND|field model reply lines
- pure connection anchors over known concepts
- add migration 0034 study core tables

### Fixed

- map bad [study] setting to 422 on transcript route
- a concept report hides its points from plans and quizzes
- name explain-back points by question, clear grade per check, cover waits
- fix merge gate after daily card
- keep daily item on pending answer
- style calibrate card classes and list its button hooks
- clear the page concept after an empty, failed or cancelled scan
- style the assistant screen classes and list the ask action as JS-only
- keep the typed assistant text when the post fails
- include study turn styles in the panel css so the module is used
- baseline unmounted studyTurns module in knip
- keep transcript screen mounted across panel redraws
- token styles for study turns and list render for points
- regenerate openapi schema, TS client and route reference for study routes
- explain back on invisible concept answers 404
- type transcript pending status as Final literal for mypy
- regenerate openapi schema, TS client and route reference
- daily item lock and pending-ask 409
- use qualified GoalOut schema name for Goal type
- regenerate openapi, typescript and api.md after merge
- wire the notifications switch into the settings home
- lock cold test pick per user, name pick constants
- add verdict to postStudyAttempt test input
- regenerate OpenAPI artifacts after merge
- planner leaves out accepted reports too
- map pydantic value bounds in openapi TypeScript emitter; regenerate OpenAPI artifacts
- close calibration run on minute-cap refusal
- raise on invalid retest days; due retests return str point ids
- quiz item refuses a second model answer; report scoped per user; grading chain 503
- grade ask payload carries the model name from the study_quick chain
- annotate choice reason so mypy passes
- retests follow given order
- count replies dropped for an unknown purpose
- reject out-of-order skipped attempts

### Changed

- list all five cardAssistant modes
- share grading_model_or_503 route helper
- study UI, notification permission gap, deferred editor check
- document phase 2 goals, daily, cold tests, transcripts, assistant
- add reason to decisions for L18-L22 and phase 2 tables
- study core modules and architecture map
- state FSRS curve form in study scheduler entry

## [0.5.0] - 2026-12-19

### Added

- list title opens the list, remove item and delete list wired to the core
- Summary topic list says what it counts on panel and card
- Quiz me on the card opens the on-page quiz
- scope the exam controls to the Scan tab and track detail

### Fixed

- drop dead state-button CSS and its allowlist names
- error state is the banner; allow auto margin on scan strip button
- concept offset rule applies without graph-view; browser test
- which-one imports hover helpers from hover_flow
- a stopped strip with no id takes a new run's events, Stop learns the run id from the cancel reply
- tint fill on pressed state buttons, pin token colours in browser test
- pin course list and remove copy in the screen inventory
- wrap course generate JSDoc and keep base formatting
- float card fixed in the viewport, with scroll and pin open tests
- card and tab text use the type scale tokens

### Changed

- fix sort control key set in decisions.md
- unlink deleted exam run screen in module doc

## [0.4.39] - 2026-12-19

### Added

- log one latency line per request with route template

### Fixed

- type the local parse_error outcome as FailureOutcome for mypy
- narrow core config load catch in host config key check
- config key tests use a no-default key for missing-key errors
- exam e2e modules turn local tiers on, live core keeps the base config
- walk every Firefox history entry so reset clears repeated-url origins
- track tree guard list items, map areas once
- job_kinds doc names page_text, refuse marker before source row, cap context concepts
- narrow optional trackCreate handler in trackCreatedState test
- refuse cap separately from trusted no-op, lock per user
- quit shared browsers on SIGTERM, SIGHUP and exit
- keep local parse outcome ahead of cloud error in output detail

### Changed

- name sidepanelReview.ts as fetchReview sender
- split review handlers into sidepanelReview
- fix stale config, tests and extension module notes
- regenerate route region for quiz sources error text
- host config defaults and ship key check
- document live_core fixture, shared browser reset and latency log
- flaky list item 4 cause ruled out, item 2 one sentence
- move track sort helpers into sidepanelTrackSort
- note latency log and summary script
- align module docs with the stage's code and test changes
- explain ask_json cloud retry in anthropic_addon section
- drop removed benchmark runner pointer from lesson check thresholds
- fix coverage percent spacing and postinstall lower-bound note
- drop concrete version numbers from release doc
- revert unrelated uv.lock re-resolve from spike fix
- drop dead paths for removed smoke and dojo fake
- share cloudOriginPattern and guardBlocks from engineRoute

## [0.4.38] - 2026-12-18

### Added

- mount graph read routes for the caller
- read topic tree, concept detail and page view per user
- scan.graph handler, prompt pin test and handler tests
- migration 0033 kg_ graph schema with down script and schema tests
- ship backs up the database and prunes old kata images
- add rollback of the latest migration via down scripts
- scan line parser for the D10 output format

### Fixed

- hide edge to a bare concept no reader owns (audit-sec-3 N-A)
- hide edge to concept with only merged private point (audit-sec-3 M2)
- hide concept_detail edges to concepts the reader cannot see
- keep graph wording on pollJob errors at the graph wait
- solid concept needs two distinct users; sql.Identifier in _set_trust
- hide private graph concepts from other users in page_view and concept_detail
- drop removed scan-results screen from extension navigation map
- join graph view css into panel stylesheet
- scanPage rejects empty blocks
- import graph point/mention types from generated schemas, drop coreClient aliases
- regenerate openapi, typescript and api guide for graph routes
- map merge INSERT race to ValueError, tighten refusal tests
- type point trust version entity as Entity literal
- list kg_ graph tables in the schema test
- drop home-directory paths from kata-scan fixtures note
- escape LIKE wildcards in leftover check; regenerate doc RSS label

### Changed

- note merge write functions await a graph-management caller
- move graph calls from coreClient into coreClientGraph
- document scan.graph job, graph routes and known gaps
- first graph deploy numbers and VM memory spec
- scan polls go through pollJob, drop local sleep loops
- qualify POINT and CONTEXT concept failure rule
- drop TypeError base, move field comment, pin missing-concept failure
- drop removed Router._walk from scan-quality-wire read list
- mark removed scanResults-era references in scan-quality-wire note
- ship order reloads the image before the database dump
- document knowledge graph modules, scan.graph job and graph view
- point scan doc links at test_panel_scan_graph.py
- reword scan tab comment to current contract
- ruff format graph package and its tests
- record model-host search for six fixture ids

## [0.4.37] - 2026-12-18

### Added

- mount the route runner in runEngine and the relay loop

### Fixed

- take the relay answer budget from config and test it against the core
- page route survives a broken model chain
- expect two knip baseline entries after model-router wave 4 merge
- surface scripted add-on errors on the test thread
- add cloud_usage to health fixtures and type relay lease fixture
- overlapping cloud tiers count own calls; health tests pin exact body
- exam page cloud check reads the exam_analyse chain, tests drop removed [targets]
- check abort after backoff, carry status on 200 parse failures, keep base formatting
- read host-only tiers and chains, accept env table, type-check names

### Changed

- deep health docstring names soft-limit flags, not counts
- document model tiers, chains and routing in the module docs

## [0.4.36] - 2026-12-18

### Added

- merge always smoke, add --final mode

### Fixed

- revert opt-in rule; sweep own roots, chain SIGTERM handler, bounded child read
- wait on confirm state before reading it in track tree e2e

### Changed

- drop diff-based merge rule, list --final
- drop links to the removed browser path files
- table of the merge, final and CI gate levels

## [0.4.35] - 2026-12-18

### Added

- typed route keys in model host, source read and usage calls
- course calls use the typed contract; progress If-Match and 412 tested
- type scan overview call (api-contract task-7)
- typed request and requestStatus overloads on CoreClient
- type scan overview, deep health and extension settings replies
- regenerate schema, route guide and add-on types for exam-mode replies
- journal, usage, health and jokes error statuses and semantics in the schema
- quiz, exam, review and mcp error statuses and semantics in the schema
- syllabi, reader, source-read and import error statuses in the schema
- scan and summary route error statuses and semantics in the schema
- concept, mark and list error statuses and semantics in the schema
- document plan and track error statuses and semantics
- course, progress, learn and lesson-check error statuses in the schema
- exam-mode route error statuses and semantics in the schema
- job and relay route error statuses and semantics in the schema
- one command writes the schema, TypeScript types and route region

### Fixed

- check failure outcome list against the generated union, add review tests
- restore progress bridge token leak check
- mark getImport preview cast as server MISMATCH, add import call tests
- core relay mocks through typed fakeCoreFetch; drop widening unknown on next answer
- type the coreClient test core replies by route; sortedConcepts takes the route type
- ts-expect-error the string course_id dot-guard calls in coreTransportTyped
- show thrown scan error in failure details
- rawBody test uses POST route; reject dot path values; pin requestStatus body unread
- assign the wrapped openapi through setattr so mypy passes
- ignore generated coreApi.ts in knip
- raise on required keys with no property schema in the emitter
- resolve chained parameter refs in the route table renderer
- drop home paths and fix relative link in research docs

### Changed

- POST /concepts note states 409 on repeated label
- describe the generated contract and the test type-check step
- drop legacy generic request overloads, guard core-mock ts-nocheck
- typed route calls in library, marks, review and transport
- drop hand route table, add change and version-skew guide
- regenerate schema, route guide and add-on types for progress replies
- generic wording and excluded matches in test inventory
- inventory route-table facts missing from openapi
- correct the add-on call total derivation

## [0.4.34] - 2026-12-17

### Fixed

- failed chunk keeps its old blocks by matched block id
- local sends stay inside the relay answer budget
- source read lease reads its key directly, add C5 test for example value
- keep single-flight diff to the rescan logic, add blocked and page-change tests
- keep failed chunk block ids so a retry leaves one block
- correct ScanChunkState failed doc comment
- drop manifest main that points at an unbuilt entry
- skip cloud call that cannot finish inside the relay answer budget
- run checks pytest step with -n auto
- idle pass polls the exam lane at once, wait only after both routes idle
- sleep runner round only when no job was handled or it raised
- drop a concept with a blank name instead of failing the source read
- failed add shows on the open confirm screen and clears the status
- retry failed chunks inside the scan extract window
- retry a dropped local connection once, then treat local as unusable
- parse image wire data in the add-on and fail back unparsable calls

### Changed

- state relay timeout relation, pin it in timeout budget test
- fix stale test ids, mark snapshot and superseded rows, state add-on timeout budget
- runner also sleeps when a round raises
- share shot group coverage assertion in last four proto files
- share shot group coverage assertion across four proto files
- match the new timeout budget defaults in the config rows

## [0.4.33] - 2026-12-17

### Added

- show the read failure reason on the source confirm screen
- POST source-reads route queues track.source_read with cap, blank and ownership checks
- add source-read client and panel:readTrackSource request
- track.source_read output hook validates names and resolves concepts

### Fixed

- send pieces as UTF-8 and size the read wait for non-Latin text
- regenerate openapi.json after merge
- fail unstorable source-read output, drop Cs names, match area ignoring case
- give source read its own wait limit for sequential model requests
- blank NUL, surrogate and over-long concept fields before the output post
- stub the source-reads route in the browser e2e tests
- keep readSource seam only, revert unrelated reflow

### Changed

- move add-source flow to sidepanelSourceAdd
- list track.source_read kind, refresh confirm line refs
- align source-read contract with code and describe route, job kind, handler and add-on reader
- source-read contract for route, cap and untrusted text

## [0.4.32] - 2026-12-16

### Added

- upload browser failure artifacts from browser-chrome job

### Fixed

- drop hidden home path and avoidable public-words baseline entry
- drop unused noqa and format browser failure artifacts
- clear public-words hits in scripts and tests

### Changed

- point closing report C3 at panelSend
- point C12 row at the tag-trigger section
- document public-words gate and browser failure artifacts
- add later sweep 2 closing report
- fix extension after-coverage to 93.02% in coverage table
- drop stale dojo path, qualify secrets and dist paths in module docs
- correct OLLAMA_ORIGINS claim in add-on spike
- document ship host-key refusal, neutral public words
- drop lesson-check benchmark mentions from architecture, decisions and test-speed docs
- merge exact course write wrappers into sendCourseWrite

## [0.4.31] - 2026-12-16

### Fixed

- reset shared browser before extension-storage reset case; close chrome side panel on reset
- exit 2 when paths_changed cannot read the extension list
- drop min-width 0 from header chip so the 36px control rule holds
- keep 8px gap around tab labels at 390px with xs tab font
- give the quiz pin tests two new concepts
- keep running chunk label, row label width and stale scan test copy

### Changed

- one cdp_http helper for the CDP HTTP calls
- describe shared browser, tier choice and public-word fixes
- move shared-browser pool out of conftest and split _open_driver
- merge tier and worker cap match check-all.sh
- cite merge-gate failure record, drop unsourced relay claim
- browser marker runs at merge and in CI, fix stale claims
- record loaded repeats and temp and process leak check
- record shared-browser tier time and three repeat results
- time Firefox q-s and t-z chunks in the closing record
- record firefox browser tier failures and run time
- record 24 failing Chrome browser cases before red fix

## [0.4.30] - 2026-12-15

### Added

- failure details block with labelled text and Copy button
- add SCAN_STATUS_COPY for scan status strings

### Fixed

- failure details labels from strings, copy writes the pre body, settings action in the copy table
- one gutter token for panel and banner padding, restore unrelated test lines
- sidepanel server-down test asserts the scan status slot
- scan tab keeps one status slot, server-unreachable banner in it
- scan strip error label separated, strip row laid out, sidepanel tests on new copy
- wiring test progress events carry the chunk position
- waiting event starts a scan only when the held scan is full or empty
- align stale scan tests with dropped results heading
- header chip follows link.serverUp, drop app-name, shared radius token
- show the jobs line only off the job's own tab
- scan results drop heading and loading caption, primary Scan page button
- failure copy uses SCAN_STATUS_COPY, settings action, labelled Error code details

### Changed

- scan status slot, string and token homes
- scan-ui-fix review row 25 verdict, renumber follow-ups

## [0.4.29] - 2026-12-15

### Added

- scan extract asks for one-sentence definition of at most 25 words
- retry course drafts with ask_json and answer in concept label language
- failed-chunk count and Retry failed chunks button
- generate_course uses kata-m, rest kata-l
- add parse_error failure code and detail message

### Fixed

- map too-deep model reply to QuizShapeError
- keep only reply-shape messages on parse failure
- quiz reply reader repairs mismatched closers like worker helper
- drop repeated parse_error from failure Literals
- panel handlers tolerate a fake api without storage
- failed no_engine chunk row reads the images copy from the stored note
- keep 4 extract jobs in flight, report chunks in page order
- accept host files without extract_concurrency and document the key
- assert validate_result returns None in the two valid-result spool tests
- decode extract_syllabus reply before parse_modules shape check
- keep repaired across failed attempts and join blocks in input order
- show parse_error copy and its detail message
- read fenced quiz replies and repair missing closers in core
- add parse_error copy to FAILURE_PENDING_COPY and screen inventory

### Changed

- remove unused validate parameter
- restore kata-m bench note
- add worker.model_attempts row to configuration doc

## [0.4.28] - 2026-12-14

### Fixed

- delay panel keepalive reconnect after port disconnect
- keepalive listener registers only, test asserts registration
- update knip baseline for wave 1
- name a missing local model host permission

### Changed

- describe relay keepalive and local permission note

## [0.4.27] - 2026-12-13

### Added

- confirm tree before concepts join a track
- render area, topic, concept tree with remove in confirm screen
- list items call, backend method and panel message
- track tree model with removal for confirm

### Fixed

- type removeFromConfirm path as TrackTreePath
- jobs-line tests send from the confirm screen
- list detail loading state, drop unlabeled items, test missing list
- baseline src/trackTree.ts in knip-baseline.txt (unmounted until task-7 wires the tree screen)
- regenerate docs/openapi.json after track-tree merge

### Changed

- revert unrelated re-wrapping in named_lists routes
- fix add-source flow and track tree section
- inventory of track tree and list items

## [0.4.26] - 2026-12-13

### Added

- page route queues model fallback text with max_page_chars cap
- fetch and store rules at start, send every question read
- proposal rows show Known or Needs practice target
- right answers propose a concept as Known
- rule-driven reader reads every question on the page

### Fixed

- discard import tickets on fail path; validate page output before completing
- express native groups as rule groupBy, drop the hard-coded path
- drop a stale import start, key choices by index
- regenerate docs/openapi.json after wave 4 merge
- dropped imports free their preview, pending tickets expire
- page output locks the session and raises on a position conflict
- limit page text in content, prune limiter, pin page refusals
- regenerate docs/openapi.json to match exam-mode routes
- regenerate docs/openapi.json after exam-mode merge
- catch deep-nesting in rules load, drop unused RULES_VERSION, name picked gap

### Changed

- document negative signal position rule of the worker lane
- public names across exam-mode modules, no private cross-imports
- ruff format recorder browser tests
- record rules, fallback, import and their routes
- drop PARTIAL status from gap report

## [0.4.25] - 2026-12-13

### Added

- exam proposals rows carry concept aliases

### Fixed

- one scan outcome rule so a failed chunk ends the scan failed
- set real viewport width in controls browser test
- jobs line shows Done for a quiz-source add the user left during its send
- quiz pin needs two new concepts and reads up to 5 questions
- also-known-as line uses the muted text token
- keep Dismiss out of the inline quiz pin inventory text
- quiz pin reads blocked storage safely and its no-dialog test checks the card
- joke card header row, body text size, gap under scan card
- tracks row shows Not set yet for empty progress
- proposal row shows aliases, separator and wrapping action container
- drop internal work path from ui-pass-2 inventory

### Changed

- one pinHidden rule for the section quiz pin
- per-screen shot sub-table in closing report
- describe jobs line, also-known-as undo and quiz pin dismissal
- fix inventory symbols for rows 1, 2, 13, 14, 19
- drop a home path from the UI review copy
- drop work-folder paths from the UI review copy
- keep the agent UI review report where job worktrees can read it

## [0.4.24] - 2026-12-13

### Added

- allowed-source list, trust and revoke by row id; unknown host becomes pending
- ground questions on min quote length, stem overlap and context block
- add quiz_allowed_source table migration 0032

### Fixed

- page mini-quiz SQL with LIMIT, wrap docstrings
- serve mini questions by the one url_host parser
- serve mini quiz only from the caller's trusted sources
- drop allowed sources on sign-out, revert re-wrap churn
- keep Pending and Trust out of the inventory text array
- move mini-quiz doc onto MiniQuestion
- raise TypeError for non-string page_text
- lowercase host in allowed-source mutators so allowed_tier finds mixed-case hosts
- list quiz_allowed_source in provision schema test
- list_mini_questions fills tier 1 first, tier 2 only for the gap

### Changed

- regenerate openapi.json for mini quiz trusted-sources description
- drop unused list_sources from quiz_sources storage
- allowlist defaults seeded as data, removable in Settings

## [0.4.23] - 2026-12-12

### Added

- alsoKnownAs type and undoConceptMerge wiring, base formatting kept
- add POST merges undo route with owner-scoped 404
- add concept_merges storage module with merge, undo and effective state
- accept and validate same_as in scan extraction reply
- add concept_merges and concept_merge_rejected tables

### Fixed

- merged item takes the canonical concept's definition
- drop a bad optional same_as hint instead of failing the job
- pin also-known-as and undo strings in hover-menu inventory
- also-known-as line inline in hover menu, existing classes
- follow merges in same-name fallback of resolve_item; revert stray re-wrap
- list concept_merges tables in SCHEMA_TABLES

### Changed

- document concept merges, auto-merge scan hook, migration 0031 and the undo route in core module doc
- add scan.alias_merge_threshold row

## [0.4.22] - 2026-12-12

### Added

- course delete upstream call moves to course.unpublish job

### Changed

- course delete queues upstream unpublish job
- regenerate openapi.json after worker-audit merge
- audit blocking user waits, list move and keep rows

## [0.4.21] - 2026-12-12

### Added

- add panel trackGoals batch and addGoalSource messages
- batch track goals route GET /v1/tracks/goals
- offline queue opens from the connection detail
- exam screens separate proposal state, wrap radios and score in labels, button borders

### Fixed

- offline-queue built cell names registry shot; counts 38/17
- guard source reload and drop stray source-add test
- open the Models page before the local model status check in browser test
- mount review/scan-rows/settings css in panelCss, drop mounted knip baseline entries
- refresh review tab snapshot for labelled search field
- failed scan keeps error banner when no scan state
- settings danger buttons, appearance hierarchy, no Server down chip on sign-in
- review search has a visible label, state-marked filters, bordered topic cards
- wire per-screen css into the panel, align merged tests
- header Settings and exam switch share header size
- tracks card draws Progress only when the track has a value
- course-generate labelled exam and title, course-detail action row wraps
- scan tab passes topics to the summary segment, trim unrelated reformat
- courses tab uses the shared SortControl
- rewrite sign-out note comment to state singular/plural contract
- drop unpinned wa-input rule, dedupe quizPinsNear roots
- hover menu sits HL_MENU_GAP_PX below its word, marked as word anchor
- exam unreadable notice takes the theme class, no inline style
- block menu moves below the section quiz pin
- overlay host takes the plugin theme too

### Changed

- name the batch goals route and the stage fixtures in the docs
- fix page-size claim and history wording in extension.md/tests.md
- recheck em-* rows against wrong-view reference
- move BackButton to its own panel module

## [0.4.20] - 2026-12-12

### Added

- card-scan header with Scan page title and close mark
- compact exam switch in panel header, Scan results tab nowrap
- sign-in header logo and real connection chip
- goal list, goal sources and preview mastery on the panel client
- goal sources list route
- regenerate preview carries mastery per concept

### Fixed

- reject no-390 and no-dark cells where reference shots exist
- wire the list picker New list button to a name form
- show the goal and deadline line on track cards
- style course preview state chips and pin lists/course gap fixes
- one create-list sender, drop onCreateGoalList
- page changed closes the open scan card, one card at a time
- pin cross shows a close mark, pin count tests for 5, 6 and null
- revert unrelated reformat in ignored list, keep restore icon
- Allowed sources page opens with no store page loaded
- Open course items sits on each wrong row; exam result tests cover error lines
- refresh courses tab snapshot for the New list button
- refused list save keeps the typed name in the New list field
- course page clears course preview so Back returns to Courses list
- name Create list as Missing: track, per prototype
- clear trackCreated on new track; tighten progress test
- restore base formatting in sort tests, update review snapshot
- drive conn-detail shot to server-down child, fix signed-out wait and allowlist citation
- collapse pin before the pin-collapsed shot and fix timeout handling
- assert one shoot per plan size in proto list shots

### Changed

- split settings pages into allowlist and account modules
- restore base test and sidepanel text, keep import edits only
- sources GET row and regenerate preview mastery field
- allowlist page is in the settings home
- track screen handlers move to trackHandlers in sidepanelTracks
- one create-list sender, Missing and week strings in strings.ts
- add run_shots and check_unreachable scripts

## [0.4.19] - 2026-12-11

### Added

- track detail gets Enter exam results; panel drops the exam entry button
- exam result state chips, Open course items to a listed course, no empty Known section
- panel asks for a course's concepts and states

### Fixed

- open course items shows the course page or says why not
- card Escape skips keys the page handled; test: pin undo selector, reduced-motion regex, drop unused helper
- pin examEntry in track detail keys and courses reply with concept_ids
- pin course page's two new strings in the screen inventory
- course page shows could-not-load on rejected concepts request and no rows while loading
- card, scan card and page-changed prompt anchor beside the pin and follow it
- header cross shows glyph with collapse aria-label
- pin the Core connected dot text in the screen inventory
- pin bar holds Undo and connection dot, mascot opens the card, popover menu removed
- sign-in screens get app header, brand button, one box
- tab labels stay on one line at 390 px, all four tabs checked
- grip drags from a 36 px hit box with a Drag tooltip
- clear pin new count when a scan is stopped
- exam notice placement pinned under the switch; one exam-error predicate
- card click from an inactive tab never opens the fallback panel tab
- float pin and menu follow theme change without reload
- exam entry and exam-off result show over an open Settings sub-page
- one fallback panel tab per window acts on its source page
- focus, flash, inset and shared rules on the type and spacing scale
- exam entry and exam-off result open from the Review tab
- float menu opens inside the viewport and follows the pin
- scope settings button box reset to change-server and disconnect, check sign-out box
- float pill and menu follow the plugin theme
- stop tab labels breaking mid-word at 390 px
- wait for released pin spot before reopen assert
- card:openPanel falls back to a panel tab when the browser rejects the open

### Changed

- pin bar, pin dot, exam open-items and fallback panel match code
- drop internal task labels from two course comments
- split card host into placement, requests, focus, progress and scan run modules

## [0.4.18] - 2026-12-10

### Added

- show the stored model fallback line in the local model section

### Fixed

- restore matchModelId cases, drop off shot, throw on missing level input
- post secret rule and found_in with a blocked call
- keep secret rule and place in failure detail, drop formatting churn
- usage carries the answering model
- align host relay timeout, regenerate openapi, resolve modelLevels path
- TS port of URL path entropy floor 4.5
- store secret rule and found_in on failed relay calls and job detail
- fail a 4xx result post at once as model_error

### Changed

- drop saved-model-name wording from local model intro
- extract minEntropyFor helper in ts secret scanner
- move scanner entropy floor into _min_entropy_for
- document fail fields, timeout, guard entropy floor and model fallback
- match relay timeout_seconds row to example value 90

## [0.4.17] - 2026-12-09

### Added

- add dev test client that answers relay calls behind KATA_DEV_CLIENT
- engine status line on the cloud key settings page
- engine chooser with client secret guard and last-engine store
- cloud key stores kind and model; old value reads as anthropic
- coreClientRelay contract v2 takeNextV2 and postResultV2
- loopback hosts become required host permissions
- add neutral v2 types and anthropic/openai cloud adapters

### Fixed

- entropy rule exempts URL host only, scans URL path
- drop model_name from VisionProvider and FakeProvider
- test readers of removed model sections use targets
- drop needs_cloud 409 from reader and summary job creation
- drop links to deleted provider modules and tests
- type the local target and put dev_client on the mypy path
- name the refused target in RouteExhausted.skipped_models; pin route_vision task class
- type the relay offline code as Final for mypy
- add [targets] to host template and config docs rows
- test a keyless openai server instead of reporting a bad key
- request loopback https host permission on Save
- drop the retired local model flag without losing stored settings
- save the failure missing note from the relay call
- baseline engine chooser modules after client-cloud wave 4 merge
- regenerate openapi.json after client-cloud wave 4 merge
- update knip baseline after client-cloud wave 3 merge
- secret scan finding shape, code point offsets, entropy boundary tests, test tsconfig
- compat raw-answer engine typed as Target for mypy
- baseline relayModel removed (mounted), neutral and cloudAdapters listed until task-14 mounts them
- stop URL span at delimiters so JSON after a URL is scanned
- reword placeholder copy docs and outcome vocabulary comment
- measure contract v2 result in UTF-8 bytes; cover target kind and poll

### Changed

- worker holds no model, drop [models] and Ollama wording
- drop compat window, old-section warning and usage addon route
- delete raw-text post_result, test neutral result path
- regenerate openapi.json to drop POST /usage/addon
- regenerate openapi.json for the compat removal
- remove POST /usage/addon, keep usage rows and GET /usage
- stop warning on old host config sections
- core log check fill-in fields, observed answers pending ops-1 notes
- drop the pending deploy check checklist
- core log check fill-in fields, observed answers pending ops-1 notes
- drop the unused usage binding from CoreClient
- drop needs_cloud, smoke and provider references left after server stops calling models
- the worker has no breaker; presence finds an offline add-on
- README routing text and configuration.md on [targets] and removed sections
- add migration note for server stop calling models
- drop needs_cloud, state engine-only job outputs and no server model key
- unlink references to deleted needs_cloud guard
- delete needs_cloud guard and its tests
- drop needs_cloud 409 from course and quiz routes
- drop links to deleted guard module and test
- job outputs carry engine, not provider or model
- unlink deleted relay and addon cloud modules
- handlers log the engine, not provider
- unlink removed real_model.py from doc references
- move modelhost section keys into modelhost.section
- describe the contract v2 relay and the neutral worker providers
- list relay contract, compat and key-leak tests
- correct the engine, relay loop and local model statements
- document contract v2 and the compat window in api.md
- make engine_failure private and document cloud usage model gap
- list every LearnClient egress path in the secret guard diagnosis

## [0.4.16] - 2026-12-09

### Fixed

- mount postgres pgdata at /var/lib/postgresql for 18+

### Changed

- drop stale compose-pending sentence in Postgres upgrade
- state pgdata mount target as required, note compose still uses data path
- state Postgres 19 local binaries must match image
- restore the lead's confirmed Postgres 19 research text

## [0.4.15] - 2026-12-08

### Added

- model_rejected failure reason, worker maps it to its own message
- fill relay model from local server tags, cached per session

### Fixed

- key cached model by server, bound timeout test
- tags fetch uses the injected local model timeout
- relay diff sees renamed-out paths; missing browser fails relay mode
- fill relay model, report model_rejected for 400 and 404, injected model timeout
- drop stale cloud and settings baseline lines, baseline new relayModel until task-5 mounts it
- clear slow gate on restart so slow replies hold again
- add relay.max_tokens to host config and config row

### Changed

- JSON chat body, model from add-on, dev stub note

## [0.4.14] - 2026-12-08

### Added

- userMessage maps errors to failure table copy, drop TEXT_ERRORS
- pass per-provider failure detail on scan and reader job fails
- carry failure code and detail from job result to chunk status
- collect per-provider failure detail in router and post it with fail
- accept and store per-provider failure detail on fail call

### Fixed

- drop stale knip baseline entry for failureMessages
- track save and course generate timeout, unreachable and 5xx failures show table copy
- cloud key test shows bad_key and network copy
- succeeded count copy moves into FAILURE_PENDING_COPY, tests pin the row text
- baseline unmounted failureMessages module so knip gate passes

### Changed

- reuse providerOutcomes in local model failure copy
- describe failure detail list on job fail call
- mark explain and list save open items, note relay loop
- failure message table and copy for codes

## [0.4.13] - 2026-12-08

### Fixed

- pin test waits for the settled pin instead of retrying the collapse click

### Changed

- browser tier --merge runs only browser_smoke
- record the three measured --merge runs (median 167 s, max 232 s) and the open flaky items
- write gate purposes for task, unit, merge and final gate
- drop the re-hover retry in the list picker wait (item 6 dropped)
- test gate-fit inventory by mode, groups and merge baseline
- list flaky tests with evidence for test-speed-2

## [0.4.12] - 2026-12-08

### Fixed

- opt browser cases in when -m selects the browser marker
- select browser engines by marker, firefox-only browser gate

### Changed

- correct the run 1 start time
- name browser_firefox and browser_chrome jobs
- record coverage-after pointer from task-16
- fix extension coverage row, cold setup and vitest log cites
- correct the end-to-end flow scope and mark vitest after times open
- label first-run and warm-run setup timings

## [0.4.11] - 2026-12-07

### Fixed

- replace deprecated install_addon with install_web_extension in Firefox driver
- apply forced colour scheme to the scan panel tab
- list the Settings home rows without bullets
- show failed local model status in error colour and pin sign-in field count
- let scan row label take its own line and prove no clipping at 390 px
- place section quiz pin clear of page text
- hide the empty sign-in error strip
- set Firefox viewport to the shot width with set_viewport

## [0.4.10] - 2026-12-07

### Changed

- record python 3.14 image base
- pin versions after deps update
- fix Preact pin in development doc, note manual deploy for image changes
- add editor npm rows, revert stray uv.lock bump

## [0.4.9] - 2026-12-06

### Changed

- document shared browser wait helpers and shipped panel controls
- name chrome.identity and backgroundBackendSignIn.ts
- drop unused review-open css selector
- drop unused exports and an unused import
- reuse browser.waits helpers in shots and ui flow tests
- import sidepanel types from sidepanelState and types
- share browser panel wait helpers in waits.py
- share one sortRows helper for tracks and courses
- move statusText into ui/panel/statusText

## [0.4.8] - 2026-12-06

### Fixed

- derive the Chrome panel id from the manifest key
- reject empty chrome key and test key wiring
- refuse to overwrite an existing Chrome private key

### Changed

- document pinned Chrome id, key script and id tests
- add Chrome redirect URL and pinned key id

## [0.4.7] - 2026-12-06

### Added

- probe the server link on open and on a timer; Retry now re-probes
- theme attribute on the page root; joke asks follow the joke interval
- add settings store for auto-scan, jokes and theme
- state buttons New, Learning, Known as icons with title and aria-label

### Fixed

- scan reply ends the strip on the last chunk even when its progress lands late
- extension UI docs match shipped settings, auto-scan and server-down notices
- create the shots directory before saving a screenshot
- keep the watched tab's rescan when another listed tab's auto-scan fails
- review quiz race guard, track detail server-down test, quiz empty text in strings
- card cross leaves the pin as its icon
- keep courses sort and order in panel state across redraws
- harness pin uses lastAction; delete test drops removed concept Undo
- one concept-state store so hover, bulk and Undo agree on previous state
- redraw block bulk row after press; style bulk and concept rows
- restore stage base text in hlMenu slot and uiHlMenu test helpers
- drop border, margin and padding from block; test .block too

### Changed

- split sidepanelViews into courses, review, settings views and move tracks view to sidepanelTracks
- split block and image menus out of overlayHost
- panel course browser stub answers the health probe
- add decisions 42, 53, 54 and open item 39 to design doc

## [0.4.6] - 2026-12-05

### Added

- poll relay.cloud with the stored key and answer it via Anthropic
- record add-on token usage per user, day and model
- carry cloud calls as relay.cloud kind with per-kind presence

### Fixed

- tell a core outage from a missing cloud key
- refuse cloud request bodies with unknown keys or out-of-cap max_tokens
- regenerate openapi.json for cloud key routes
- wait for the provider and model line before asserting it
- test rendered DOM after save and handle clear failure
- relay_offline when core refuses the add-on presence check
- drop task-5 core usage files from task-6 branch
- cap streamed cloud body, require https base URL, guard empty key
- assert invalid x-api-key body and mark Firefox host grant uncontrolled

### Changed

- extract Messages payload build and body parsing

## [0.4.5] - 2026-12-05

### Added

- classify 80-char heads and report unseen chunks
- extract output carries provider and model, short concept name rule, fail block over cap
- block concept memory table and store

### Fixed

- stop test waits for chunk 1's highlight instead of reading it once
- scan-quality shot names checked by the report, not the screen matrix
- scan-quality flow test waits allow for a loaded merge gate
- clear known marks with the panel session, stub job-failed sentinel
- match displayLabel-wrapped scan label span in layout test
- group scan results by the source heading of each block
- scan browser stubs answer the cached classification and block output
- mark retried chunk done in strip, test failed-chunk producer rows
- scan progress reaches the content script; pin fails only when all chunks failed
- drop a retried chunk's old highlight, validate retry chunk id
- scan with only failed chunks reports error, not empty
- browser stubs answer the chunk index as block id
- keep a chunk's blocks out of the result until its done event lands
- drop bool picks and repeated ids in classify
- browser stubs answer the hashed block id the scan gives
- keep block memory on which-one answer, test cap and restore spec comment
- highlight split chunks on one element, keep Books furniture test
- reuse same-name concept for candidate options

### Changed

- share scan final-state rule and progress guard
- fix scanBlocks id and scan.classify fallback wording
- fix wire note worker gate and block byte sizes
- share configured model helper in router

## [0.4.4] - 2026-12-05

### Fixed

- apply last scan status to pin after mount
- guard scan status before pin mounts in content script
- pin scan strings by key, chunk-only test, drop task-4 comment
- clamp first pin spot once a hidden card is measured

### Changed

- move PinView and helpers from pin.tsx to pinView.tsx

## [0.4.3] - 2026-12-04

### Added

- panel course and track screens as Preact components
- panel sign-in, connection, offline queue and settings screens as Preact components
- overlay shadow host, overlay stylesheet and deep query helpers

### Fixed

- render overlays into a container div so the fallback style survives mount
- retry float pin collapse click until collapsed
- deep_find_all reports no match when a Preact re-render stales the JS result
- deep_find_all tolerates a shadow root made stale by a Preact re-render
- container roots kept out of JS-only class list
- point ARCHITECTURE.md examModeResult link at the .tsx file
- oidc sign-in test types into the real input inside wa-input
- edge and touch-target browser tests measure wa-button and wa-input hosts
- sign-in browser tests look up wa-button by tag and read the control inside the shadow root
- copy the Web Awesome palette base and colour variant files so button fills resolve
- scan label class lookup follows the Preact h() call
- keyboard state errors show in the menu note
- pin shows exam dot after async flag load; panel tab and browser test fixes
- browser block menu and list picker tests import deep_find; drop unused hover imports
- popover outside-click reads composedPath so shadow-root clicks keep it open; list-picker waits tolerate stale buttons
- track-detail browser selectors and test cleanups for wa-button
- tab bar opens on Enter and Space; browser specs select wa-tab
- define Web Awesome constants above the version block in build.mjs
- name the shipped nanoid copy in THIRD_PARTY_LICENSES

### Changed

- note Firefox style element fallback for highlights
- repoint .ts doc links to the .tsx sources
- answer tab paths, base path, icon fetch and licences
- move design tokens to tokens.ts with z-index and Web Awesome vars

## [0.4.2] - 2026-12-04

### Fixed

- cap and split scan.extract relay requests
- failed scan blocks counted in a failure line, not listed as rows
- drop stale knip baseline entry for userMessage
- probe matches model name with or without :latest
- Firefox manifest CSP without upgrade-insecure-requests

### Changed

- pack scan_extract blocks with a running request size
- document local model fixes, scan size cap and CSP

## [0.4.1] - 2026-12-04

### Added

- courses generate wired, course page section, Open and Delete off when server down

### Fixed

- default confirm cancel label from INLINE_PENDING_COPY
- local empty-length error keeps max_tokens advice, with test
- image pin browser test accepts the menu already open on Firefox
- image pin sits at the image top-right and is not stretched by the card CSS
- image pin is not hidden by the base card CSS rule
- match the image pin by its kata-image-pin class in card CSS
- derive home rows from mounted pages, map local-model save errors
- browser course page test uses the section and h2 markup
- scan failure copy goes through userMessage
- sign-in maps core-offline rejections and releases origin on rejection
- panel buttons always carry the btn class
- drop unused socket import after merge
- one request per idle poll, count-based retry test
- config rows match the example for exam_analyse, anthropic task_classes and model
- parse config once, missing worker secret exits 1 with one log line
- resolve TEXT_CONN_DETAIL duplicates, name error copy TEXT_ERRORS
- configurable max_tokens, cut-off reply is ProviderError, shared finish_reason
- load versions.env and exec -T in kata-cert caddy reload
- unreachable core on document GET is retried, not a failed job
- close the shared http client and cover the nits of the 401 retry

### Changed

- sign-in reuses userMessage offline and timeout checks
- exam_analyse local first, lane poll on lane passes only
- knip baseline names its file, browser worker cap not hard-coded
- drop openai_api_key create step from secrets README

## [0.4.0] - 2026-12-03

### Added

- systemd user timer and installer for local auto-deploy
- add local deploy-web.sh with CI gate, worktree ship and core check

### Fixed

- filter master CI gate on the CI workflow
- gate checks the CI run headSha equals the deployed commit
- remove VM config copy on signal exit
- host config key check returns 2 on undecodable template

### Changed

- describe local auto-deploy and extension zip install

## [0.3.0] - 2026-12-03

### Added

- presence skip, unreachable errors, presence client call
- opt-in flag, host permission check, any host
- local provider short connect timeout and ProviderUnreachable
- router circuit breaker and silent skip for unreachable providers
- task-10 typed host survives redraw
- allow any http(s) model host with scheme and useLocalModel settings
- add breaker, presence and connect settings, relay timeout 15, relay routing
- allow any http(s) model host with scheme and useLocalModel settings

### Fixed

- reuse loopback clear-text predicate for the local model warning
- keep the panel open until the chrome service worker is listed
- warning follows the typed host, host-refused reason test
- relay browser test opts in to local model
- keep presence note out of next_call docstring; share no_polls fixture
- refuse wildcard local model host

### Changed

- record plain-http risk and single-process presence
- remote model host, opt-in relay, breaker, presence and unverified list
- job/addon-model-host-task-6 into stage

## [0.2.0] - 2026-12-03

### Added

- list https origins as optional host permissions
- relay provider in the router chain
- core relay routes with worker and add-on token boundaries

### Fixed

- test failure reason codes, revert reflow churn, rename job fail model
- cap model answer read at core limit, share backend OIDC refresh in test
- reject-safe origin request in panel sign-in
- probe timeout covers body read; redirect test asserts errorText
- post_failure validates the reason code
- retry Chrome spike evaluate on CDP socket timeout

### Changed

- local model optional host permission is loopback only
- mark relay browser test browser-opt-in, backlog doc missing
- keep relay rows in routes table

## [Unreleased]

### Added

- core: knowledge model and API for the pipeline.
- worker: local worker that runs the pipeline tasks and reports status.
- extension: browser extension client for Firefox and Chrome.
- trainer: `dojo` trainer CLI runner, configured in the `[trainer]` section.
- deploy: deployment scripts and a container image for the web VM.
- licence: MIT licence in `LICENSE`, declared in `pyproject.toml` and `extension/package.json`.

## [0.1.30] - 2026-12-02

- fix(extension): polish sign-in, panel layout and worker machine routes

## [0.1.29] - 2026-12-01

- feat(extension): sign-in learns Pocket ID settings from core

## [0.1.28] - 2026-11-30

- fix(extension): add identity permission so browser sign-in works

## [0.1.27] - 2026-11-30

- feat(learn): Basic-auth token request, secret file and audience list for Pocket ID

## [0.1.26] - 2026-11-30

- fix(learn): align kata with the real learn-platform contract

## [0.1.25] - 2026-11-30

- feat(auth): Pocket ID OIDC auth, learn-platform topic-stats and course publish

## [0.1.24] - 2026-11-29

- chore(exam-mode): exam-mode/phases/03-finish

## [0.1.23] - 2026-11-28

- fix(dev): install browser deps in setup; test per-model vision config

## [0.1.22] - 2026-11-28

- feat(extension): mount the M25 overlays and screens, parallel test gates

## [0.1.21] - 2026-11-27

- fix(worker): per-model vision flag, token leak test, M26 docs

## [0.1.20] - 2026-11-27

- feat(worker): generic cloud/local model names and OpenAI-compatible provider

## [0.1.19] - 2026-11-27

- chore(m25): cleanup after M25 UI, docs, tests, gates

## [0.1.18] - 2026-11-26

- feat(extension): approved UI for panel, card and page overlays

## [0.1.17] - 2026-11-26

- feat(review): review tree API, search filters, persistent mark queue, OpenAPI doc

## [0.1.16] - 2026-11-25

- chore(m23-jobs): m23-jobs/phases/05-finish

## [0.1.15] - 2026-11-25

- feat(quiz): checked quiz source pool, mini quiz and exam result import

## [0.1.14] - 2026-11-25

- feat(learn): concept lists, track goals with velocity, course regenerate and start rung

## [0.1.13] - 2026-11-25

- feat(scan): classify pages, extract concepts with aliases, rescan by concept id

## [0.1.12] - 2026-11-24

- feat(core): concept model with aliases, definitions, marks and sort fields

## [0.1.11] - 2026-11-24

- docs: fix stale cites, land UI redesign decisions

## [0.1.10] - 2026-11-24

- fix(config): do not echo values in ConfigError messages

## [0.1.9] - 2026-11-24

- fix(security): close CodeQL alerts 5 and 6

## [0.1.8] - 2026-11-24

- chore(docs): cleanup after M18 (docs, tests, dead code, config)

## [0.1.7] - 2026-11-24

- feat(worker): control local models on the GPU PC through worker jobs

## [0.1.6] - 2026-11-24

- feat(routing): local-first routing, needs_cloud refusal and local capability audit

## [0.1.5] - 2026-11-24

- docs(extension): redo extension UI design with navigation, settings, auto-scan and block states

## [0.1.4] - 2026-11-24

- chore(repo): licence, security policy, CI hardening, docs scrub, README rewrite

## [0.1.3] - 2026-11-23

- docs(extension): UI design and static mockups

## [0.1.2] - 2026-11-23

- feat(extension): scan button in side panel and Firefox permission fix

## [0.1.1] - 2026-11-23

- feat(trainer): course limit, unique course names, delete course in panel

## [0.1.0] - 2026-11-23

- docs(release): prepare first release notes and install docs

