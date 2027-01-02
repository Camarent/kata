# Decisions

## CI is the source of truth for the final gate, from one shared definition (2026-12-31)

Each CI gate job runs one `scripts/dev/check-all.sh --ci-*` mode, and the modes share their functions with `--merge`, `--final` and `full`, so a check is defined once. CI is the source of truth for the final gate: where a local run and CI differ, CI decides.

CI runs Firefox as well as Chrome. The browser tiers are the full engine tiers, a superset of the final core cases (`browser and <engine> and core`). The Firefox install is pinned: the geckodriver sha256 is hashed from the GitHub release asset (no publisher digest), and the Firefox sha256 comes from Mozilla's `SHA256SUMS`. An empty pin refuses the install, so CI fails closed.

## Legacy routes removed: syllabus import, plan triage, concept definition PUT, planning_budget (2026-12-20)

Owner ruling 2026-12-20: the syllabus import, plan triage (`GET /v1/plan`, budget routes, decision points' plan), and the concept definition PUT route are removed with their code, tests and generated exports. The `planning_budget` table is dropped by `0038_drop_planning_budget.sql`, with its down file.

Kept on purpose: the editor extension, the reader sandbox, the journal, the learn link, the study goal and report client functions. The syllabus tables (`syllabus*`) stay, because `tracks_store` module titles and `storage/concept_rank` still read them. `set_concept_definition` stays, because scan and resolve call it. Both are removed only after the marks rebuild.

Status note: the entries on server model calls (cost cap, provider chains and routing defaults, needs-cloud refusal, provider and model keys, the real-model smoke, the relay breaker) describe the code before client-cloud phase 2. The entry "Server stops calling models; the add-on makes every model call" supersedes them.

## Study scheduler: power forgetting curve, SM-2 rejected (L4, L5)

The personal scheduler keeps a stability S and a difficulty D (1 to 10) per user and point. Recall after t days
is R(t) = (1 + t / (9 S)) ** -1, and the next interval for a target retention r is 9 S (1 / r - 1). The curve is
the power curve with decay -1 and factor 9 (original FSRS form); the default weights follow FSRS-4.5. The weights
are named constants, so no dependency is added.
The verdict maps to a rating: correct is Good, partial is Hard, wrong is Again, and skipped changes nothing.

Option A, this model, was chosen. Option B, SM-2 with its ease factor, was rejected. It has no retention target, so it cannot aim at the 70 to 85 percent band
that the profile allows. Pure code takes `now` as an argument and reads no clock. The point state is a cache: a
pure replay of the attempts rebuilds it, and a test checks that incremental updates equal the replay.

## Study model calls: core builds prompts, replies are lines (L8)

Core builds every study prompt, one prompt version per purpose. It queues a `study.ask` job with the task class,
the purpose, the prompt and the ids the reply refers to. The worker handler accepts only the task classes in its
allow-list, `study_quick` and `tutor`, and posts the raw reply back. The output hook dispatches on the purpose and
parses the reply.

Every model reply is a line format, `KIND|field|field`, parsed by code. A reply is never model JSON. Unknown kinds
and wrong field counts are dropped. A request returns a pending ask id, and the client polls for the answer, the
same way the summary route works. Tests feed canned line replies, so no test calls a model.

## Study task classes: study_quick and tutor (L9)

Two task classes exist. `study_quick` (chain `kata-l`, then `low`) covers question rewrites and answer grading,
where one mistake is transient. `tutor` (chain `kata-m`, then `mid`) covers explain-back comparison, connections,
calibration follow-ups, transcript extraction and assistant replies, whose output is saved or shown as teaching.
The model names live in configuration only. Cloud-only setups work because local tiers drop when local models are
disabled. The `[study]` section holds the limits: target retention, caps, probe sizes and text caps.

## Study reports: a wrong fact drops to provisional trust (L11)

A user reports a concept or a point as wrong. The report keeps the trust it replaced, and the entity drops to
provisional trust through the graph store, with a version row. A point with an open or accepted report is left
out of every quiz, for every user, so a wrong public fact is not asked. Reject restores the saved trust and returns
the point to quizzes. Accept keeps it provisional. Nothing is deleted, and a report note stays private to the
reporter. The review list returns the caller's own reports. The shared `ReportWrong` component serves both the
card and the panel graph view.

## Study table: attempts

`study_attempts` is append-only. Each row is one scored attempt on a point or a concept, with a CHECK that names
exactly one of them. The mode, question type, verdict, wrong kind and grader are stored as columns, not as JSON.
There is no update or delete route. Every read filters by the user from the token.

## Study table: known concepts and history

`study_known` holds the state (new, learning or known) and the confidence (provisional, confirmed or built) of each
concept, per user. Each change also writes a `study_known_history` row in the same transaction, with the reason and
the attempt id. Old concept marks are neither read nor written. Merged concepts resolve through `merged_into` on
read. A state or confidence never goes down, except a wrong verdict on a study answer, choice question or cold test, which lowers Known to Learning (see "Cold tests: a wrong study answer lowers known (L19)" below; exams keep the never-lowered rule). Note: this lowering is replaced: a wrong verdict now opens a lower question and only the person lowers Known; see "One learning record: evidence raises, only the person lowers Known" above.

## One learning record: evidence raises, only the person lowers Known (0042, 0043)

One record holds each user's state of a concept: `study_known` (state, confidence, source, evidence), its evidence log `study_known_history`, the open lower questions `study_lower_questions`, and the view `concept_state`. Only `core/kata_core/storage/learning_record.py` writes them, under one per-user lock.

- **Evidence raises, never lowers Known.** Every answer and result (study answers, cold tests, calibration, transcripts, course results, exam results, exam mode) goes through `record_evidence`. It raises a state or a confidence and writes one history row. Evidence that does not raise a state writes only that row.
- **Only the person lowers Known.** When evidence says a Known concept is wrong, `record_evidence` with `asks_lower` opens the one open lower question of that concept and changes nothing. The person answers it (`settle_lower_question`): Learning, or Known kept. Both write one `lower_answer` row. The route is `POST /v1/learning-record/questions/{question_id}/answer`.
- **A person's mark sets the state exactly**, up or down (`record_mark`, source `user`). It settles an open question: kept when the mark is Known, else lowered. `clear_mark` removes the row and closes the question.
- **Trainer Learning can drop to New.** Only a trainer's Learning row lowers, to New, on a trainer result of New (`_lower_trainer_learning`). A user row never drops from evidence.
- **Conflict rule of migration 0043.** `concept_marks` is carried into the record and dropped. With a `study_known` row too, the higher state wins, so no Known is lowered. On a tie a user mark's source, basis and note take over; its time does not. Every carried mark keeps one history row (reason `carried_0043`), also when it lost. Past attempts, trainer evidence and confirmed exam answers become history rows that change no state.
- **Exam results keep no question text.** Confirmed results write Known (source user) and one exam row per concept; a wrong Known concept gets a lower question, never a lowered state. The question text stays transient (see "Exam mode: no question text stored").
- **Outside the record.** Topic marks (`marks`) stay as they are. LearnHouse statistics are the topic statistics the LearnHouse course site keeps, and they stay outside the record too.
- **Reads.** Every read goes through `concept_state`: a merged concept shows its canonical concept's state. `study/known.py` writes nothing.

Older entries on `study_known` and `concept_marks` (sections "Study table: known concepts and history", "Marks" in the scan decisions, and "Cold tests: a wrong study answer lowers known (L19)") are kept for their history. Where they say that a wrong verdict lowers Known or that `concept_marks` is a live table, this section is current.

## Owner decision 10: kata plans and tracks, the course site runs the lessons (F14)

Owner decision 10: kata plans and tracks; the course site shows lessons and runs exams. How it is met:

- **kata plans.** The outline of a path comes from the concepts of one goal and their states (`build_outline`, pure). The outline needs no model and queues no job. The person edits it, then starts the course, before any lesson exists.
- **kata tracks.** Each lesson check answer is evidence in the one learning record (see "One learning record: evidence raises, only the person lowers Known" above). A wrong answer on a Known concept opens the lower question with the failed answer shown; only the person lowers Known.
- **The course site shows the lesson.** A lesson's explanation, quotes, example and practice go into the course source that `course.publish` sends to the course site, and the site runs the exam. The site reports only counts to kata, so it cannot show a failed answer: the check stays in the side panel, where kata keeps each answer.
- **A lesson is written when the person opens it.** `open_lesson` queues one `course.lesson` job for a planned or failed lesson. No lesson is generated before that.

## Study table: point state and profile

`study_point_state` caches the stability, difficulty, counts and next review of each point and user. The pure replay
in the scheduler is the source of truth. `study_profile` holds one row per user with target retention, daily
limits, seconds per item, interval bias and the notify flag. Values are clamped on write and on read, so a stored
row cannot leave its range. A user without a row reads the defaults.

## Study table: reports

`study_reports` holds one row per report: the entity (concept or point), the note, the status (open, accepted or
rejected), the prior trust and the review time. Rows are never deleted. Only the reporter may read the note.

## Study table: question cache

`study_question_cache` holds the rewritten question text for a point and question type when the stored question is
not used. Public points use a cache row with no owner. Each row carries its prompt version, so a new prompt version
does not reuse old text.

## Study tables: quizzes and quiz items

`study_quizzes` and `study_quiz_items` hold one quiz per run. Each item is one point, with its question type, its
question text and the attempt it was answered with. A point is answered once per quiz. Points are chosen by the
session planner, which skips reported points.

## Study table: misconceptions

`study_misconceptions` opens a row when a wrong attempt names a confused concept or a wrong fact. The row is due
after a configured number of days, and the retest attempt closes it as fixed or again. Only the attempt writer
opens these rows.

## Study tables: conversations and turns

`study_conversations` holds one assistant conversation with its mode, state, page address and times. `study_turns`
holds each message, from the user or from kata, with the optional selection text and the ask id. Turns hold text
only. Study text never enters a graph row.

## Superseded owner decisions for point review (L25)

The owner decisions "no due, kata does no scheduling" (the UI redesign notes, decisions 39 and 48) are superseded
for point review by roadmap step 5, recorded on 2026-12-17. For scheduling and reminders, ruling 48 is replaced too: see "Scheduling and reminders: the roadmap replaces ruling 48" below. Course rungs still follow the dojo ladder. Decisions 19
and 36, "never lowered", stay in force for exams. For study answers the owner decided that a wrong verdict on any
study answer or choice question lowers Known to Learning, also on a detail point; this replaces the never lowered
rule of decisions 19 and 36 for these answers. A partial verdict and a calibration No lower nothing. Each lowering
writes a history row.

## Scheduling and reminders: the roadmap replaces ruling 48

Owner decision 8: the roadmap replaces ruling 48, which said kata does no scheduling. The roadmap is in [docs/roadmap.md](roadmap.md), section "Scheduling and reminders". Older notes that say "no due, kata does no scheduling" (decisions 39 and 48, the ladder section, and the section above) are superseded for goals and reminders by this one.

- A reminder is one per local day, at the time the person sets (`HH:MM`, off by default). It is a browser notification from the side panel's extension; the core gets no reminder route.
- Quieter when ignored: a reminder with no action after it counts as ignored. After 1 ignored the next reminder comes the next day; from 2 ignored, 2 days later; from 4 ignored, 7 days later. An action (starting the daily session, or clicking the notification) resets the count.
- The notifications permission is optional (`optional_permissions`). It is asked only when the person turns reminders on in Settings, and only where the browser allows it. The required host permissions do not change.
- No schema changed: the reminder settings and state live in extension local storage. The goal date is the existing goal `deadline` column, and the daily `next_step` is computed on read.

## Owner decision 9: a scanned page is a quiz source for practice

A scanned page is a quiz source for practice. Its questions come from its own points, with no model call, and carry the page's licence label as a tier 1 source: the tier that exams accept. Exam mode does not read page rows yet; they are served only by GET /quiz/mini, so no exam path serves them. This replaces rulings 41, 45 and 46 (the reference-source rulings cited in [docs/design/extension-ui.md](design/extension-ui.md)) on this point only. Tier 2 reference sources stay practice only, as the section "Allowlist tiers for reference sources" says.

- The page key is the page URL without its fragment. Points are filed under that key, and a page quiz finds no points under any other key.
- A page needs at least three distinct answers across its points; below that it gives no page questions.
- A stored page question is served only while its hash matches the page's current points. The hash covers the usable, unreported points (id, question and answer); the quote is not hashed. A rescan that changes the points stops the old rows.
- Page rows come before cached rows in the mini quiz. Page rows are served to page, track and unscoped mini quizzes with no host condition. Cached questions still need a trusted host: with a track or no scope, only rows of trusted hosts are served.

## Study goals and daily plan: a goal is a list of concepts (L18)

A study goal holds its text, an optional linked track and its concepts in `study_goals` and
`study_goal_concepts`. Archiving keeps the row. Importing a linked track matches each old concept label to a kg
concept by normalise. The unmatched labels are counted and returned, and no kg concept is ever created by an
import. The daily plan is pure: `plan_daily` takes the candidate points and `now`, and picks the 3 points with the
lowest R among those due or near due, plus 1 new core point toward an active goal whose prerequisites are met.
The floating card shows the plan. The optional notifications permission is requested only on the user's click in Settings. Reason: an import counts and returns unmatched labels instead of creating them, so a track import never adds kg rows the owner did not choose.

## Cold tests: a wrong study answer lowers known (L19)

Note: superseded. A wrong verdict now opens a lower question; nothing is lowered until the person answers it. See "One learning record: evidence raises, only the person lowers Known" above.

A cold test checks a concept that is known but has not been tested for 30 days. It is picked lazily, when
`daily_items` builds the day, and never by a timer. The pick is deterministic by user and year-month, and it
creates at most one row per 30 days in `study_cold_tests`. The item is shown as a normal item, with no label.
A pass keeps the state. A wrong verdict on a cold test, on a detail point too, moves known to learning and writes
a history row with reason `cold_test` and the attempt id. The same lowering applies to a wrong verdict on any
study answer or choice question. A partial verdict and a calibration No lower nothing. Reason: the owner decided
that a wrong answer must show, so the never lowered rule of decisions 19 and 36 no longer holds for study answers;
it stays in force for exams.

## Build it: project file and project.check event (L20)

The owner's project file is `.kata/project.json` in the workspace root. It lists named checks, each with an argv
command, the concept names it covers and a timeout. The editor runs a check only in a trusted workspace, starts it
with an argv list and no shell, enforces the timeout, and posts one `project.check` device event. The event
carries the check result and no output text. The core accepts the type in the envelope known-type check and
`parse_project_check` validates it. `record_project_check` resolves the names with `resolve_concept_names`
(normalise, alias, canonical), writes one build attempt per concept, and sets known with confidence `built`
when the check passed. A failed check writes its attempts and never changes known state. The project file
format awaits the owner's sign-off, listed in the report. The editor command that runs project checks is deferred: it is not yet in the editor package manifest (`editor/package.json`), so the editor cannot start a check from a command yet. Reason: a check runs by argv with no shell and under its timeout, and only a passed check sets known.

## Transcripts: body cleared after extraction (L21)

A transcript is pasted text, or a file the user picks in the panel; the browser reads only that file. The core
stores it in `study_transcripts` with a size cap from the `[study]` section, and `queue_transcript` refuses an
empty or too long text. Extraction is a tutor-class `study.ask`. Each reply line `OFFER|name|why` becomes one row
in `study_offers` with status open, accepted or dismissed. `apply_reply` clears the transcript body in the same
step it marks the transcript extracted, so the text is kept only until extraction. `accept_offer` and
`dismiss_offer` change one offer. The module never writes a kg row, and a test counts kg rows before and after.
Reason: the body is cleared once extraction marks the transcript extracted, so the offers are the only part kept, and an offer changes the kg only when accepted.
An editor command for transcripts by path is out of scope and listed in the report.

## Study assistant: mode buttons pick the mode, free text gets a tutor reply (L22)

The assistant is one conversation per mode, stored in `study_conversations` with its turns in `study_turns`
(migration 0034). A turn records the page url, the title and a capped selection. The mode buttons are fixed:
explain back, quiz, calibrate, today's five minutes and report wrong. They dispatch by name, so no model call
picks a mode. Free text gets a tutor reply with the L16 anchors. The assistant is text only, and its turns never
enter a kg row. The card screen opens from the floating card menu, and it uses the shared turn views. Reason: the mode buttons dispatch by name, so no model call picks a mode, and the assistant writes no kg row.

## Phase 2 study tables: goals, cold tests, transcripts and offers (migration 0035)

Migration 0035 adds the phase 2 tables: `study_goals` and `study_goal_concepts` for goals, `study_cold_tests` for
cold tests, and `study_transcripts` and `study_offers` for transcripts. Each table has a user id, every row is per
user, and no table references a kg row except through a concept id. A down migration for 0035 rolls the change back.
The migration is additive: it changes no phase 1 table. The schema test applies the migration, checks every CHECK,
rolls it back and applies it again. Reason: the migration is additive and changes no phase 1 table, so the phase 1 schema stays as it was and the down migration only removes these tables.

## Local model calls reach the worker through the add-on relay

The worker runs the local model, but a client (the browser add-on, or any client that asks for a
local answer) may sit behind a network the worker cannot reach. Nothing reaches a client inbound:
the core never opens a connection to a client and never sends it a URL. The add-on polls the core
for work instead, the same way the worker polls for jobs.

A relay call is a row of the jobs table with kind `relay.chat`, owned by the user who made it. The
worker enqueues the chat request, the add-on leases it, calls the model on loopback and posts the
answer back. Reusing the jobs table means no new table and no migration, and the existing lease
and fail paths apply. The worker's job poll never claims `relay.chat`, and users never enqueue it.

Each side has its own token kind and its own routes. The worker's machine token passes only the
worker routes; the add-on's user token passes only the add-on routes. Failures are fixed reason
codes stored on the job, so no host, URL or model output in an error reaches the panel. Size caps
and lease seconds come from configuration. The add-on keeps its model settings loopback-only.

## Local model relay: opt-in, remote host with consent, breaker

- The first design allowed loopback hosts only. That loopback rule is dropped: the model may run on another machine the user reaches. The user consents per host, and the add-on asks the browser for a runtime host permission for that one origin.
- The SSRF guard stays in another form: the server never sends a URL to the add-on, and the add-on calls only the host and port the user stored. Redirects are refused.
- Plain http: the host permission for an http:// host lets the user choose a plain-http host. Page text then travels in clear to that host. The panel warning is advisory; it does not block the choice. Redirects stay refused. The user accepts this risk by choosing the host.
- The relay is opt-in. Cloud is the default route.
- Presence: the core reports an add-on online when it polled `/relay/next` within `relay.presence_window_seconds`. An offline add-on is skipped, so the caller does not wait for the relay timeout. Poll times live in memory; after a core restart presence reads false until the next poll.
- Breaker: a provider that is unreachable is skipped for `provider_breaker.cooldown_seconds`; relay also keeps one breaker per user. The next provider in the chain answers at once.

## Initial review is by imported list file

The first review of a lesson set uses a list file that the user imports. The tool does not
fetch lesson lists from a site, so no page is crawled and no third-party service is needed.

## Guided screen is out of Milestone 0

A guided screen (step-by-step walk through a lesson) is not built in Milestone 0. Milestone 0
covers the core, config, worker and the card view. A guided screen adds UI work that does not
test the foundation, so it waits for a later milestone.

## Stack

- Core: Python with FastAPI; HTTP plus server-sent events; an MCP server so assistants can
  read the knowledge model. A hot path may move to C++ later if measurements justify it.
- Clients: TypeScript. WebExtension Manifest V3 (Firefox and Chrome), an editor extension, a
  web app for phones.
- Not Go for the core: the document, ML and learning ecosystem is in Python. Go may be used
  later for a narrow service.
- Storage: Postgres with pgvector behind a repository interface; every personal-data table
  carries a user id.
- Embeddings: a small CPU model with hybrid keyword retrieval; re-evaluate multilingual models
  on real data.
- License MIT. The repository is named `kata`; the PyPI name `kata` is taken, so the package
  name would be e.g. `kata-companion`. The repository is public under MIT and holds
  nothing personal.

## Providers and routing

- Adapters: (a) any OpenAI-compatible endpoint (local runtimes and hosted providers that offer
  that API); (b) a first-party API key; (c) optionally a vendor CLI as a subprocess, only for
  the large task class because start-up takes seconds.
- Cloud is on by token alone: a cloud call needs the API key env var named by `api_key_env`
  to be set, and the class listed in the provider's `task_classes` (see "Routing defaults are
  local first, cloud by token"). The API key is read from that env var, never from the config file.
- A cost cap is built into the core and spend is tracked per call, per user.
- Chat subscriptions and APIs are billed separately; subscription tokens must not be used in
  application code. The application uses API keys through its adapters.
- The cloud provider is chosen with tests on the real tasks and the provider research; the adapters keep this a configuration change.

## Secret scanner

Two layers behind a scanner interface. Client masking in the terminal session tool uses a
small dependency-free pattern list. The core scans every outgoing text before any cloud call
with [core/kata_core/egress/scanner.py](../core/kata_core/egress/scanner.py), no subprocess.
TruffleHog is rejected (AGPL licence does not fit an MIT repository).

## Local model selection

Choose models per task, not globally:

- Resident small model for page scan and topic tagging, judged on tag accuracy and latency.
- The new/known label is computed in code. Models are judged only on topic and concept
  extraction.
- A larger model loaded on demand for explanation and summary, unloaded when idle.
- Batch work (whole decks, project-wide analysis) goes to a larger model or the cloud; time is
  not a target.
- Concurrency: one foreground request has priority and background scans yield; at most two
  parallel slots.
- Retrieval for lesson checks passes the top entries, not the whole base.
## Resolved design decisions

- **Cost cap behaviour.** Cap and warning threshold per user and per period, checked before
  each cloud call (an estimate is reserved, corrected afterwards). At the cap the user falls
  back to model-free hints and is told; the administrator can raise the cap.
- **Taxonomy.** The shared tree is read-only for users and curated by the administrator; a
  rename migrates users' states. Each user's private overlay never changes the shared tree.
- **Thresholds.** Intervention thresholds are tuned per user from that user's own journal.
  Global defaults change only by the administrator, from content-free counts.
- **Pre-commit secret check.** Runs the core scanner locally, so it does not depend on the core: the scanner is [core/kata_core/egress/scanner.py](../core/kata_core/egress/scanner.py), no subprocess.
- **Automatic scan on page open.** Only on sites the user added, each a URL mask (a pattern
  with wildcards, so one entry can cover a whole platform); elsewhere a scan starts on a
  click. Background prefetch for a user without a worker is a setting, off by default.
- **Scan target.** 30 seconds counts the card (all blocks tagged, counts and top gaps); the
  summary appears when ready, with no deadline.
- **Marks.** Topic marks (`marks`) stay as they are. Concept marks (`concept_marks`): each user marks a concept `known`, `learning` or `new`, with optional evidence. Concept marks are private to their user. Note: `concept_marks` was dropped by migration 0043; the state now lives in the one learning record (see "One learning record" above).
- **Chunk sharing.** Chunks are shared by content hash; the user-to-chunk link is kept private so
  the store does not reveal who studies what.
- **Language.** The vector table is built for a multilingual embedding model from the start.
- **Code to the cloud.** For a user without a worker, code and diffs go to a cloud model only
  after an opt-in per repository; otherwise code checks use model-free rules.
- **Secrets.** A chunk or file with a detected secret stays local (marks, search) and is shown
  as "not sent to cloud", not rejected.
- **Worker link.** Pull-based over plain outbound HTTP; the core never needs the worker's
  address.
- **Terminal tracking.** Opt-in per session through an explicit command, not an always-on shell
  hook. A spike must confirm that capture inside an SSH session works.

## Python dependencies stay pinned with ==, no lock file

Runtime and dev dependencies are pinned with `==` in [pyproject.toml](../pyproject.toml). [scripts/dev/check-all.sh](../scripts/dev/check-all.sh)
and [.github/workflows/ci.yml](../.github/workflows/ci.yml) both install from that file, so the pins are the one source. No
`uv lock` file and no new tool are added: a lock file would be a second list to keep in step
with the pins. Revisit only if a transitive dependency must be pinned for reproducible installs.

## Embeddings are real[] with cosine in Python, no pgvector yet (past decision, superseded)

Superseded for concept vectors by "concept-matching: pgvector with hnsw". Retrieval entries still use `real[]` and cosine in Python.

Embeddings are stored in a plain `real[]` column ([core/migrations/0003_retrieval.sql](../core/migrations/0003_retrieval.sql)).
The vector side loads the candidate rows and ranks them by cosine in Python
([core/kata_core/retrieval/retriever.py](../core/kata_core/retrieval/retriever.py)). pgvector is not added yet: a few entries scan
fast enough. Revisit when an entry count makes the scan slow, and then move the ranking into
Postgres behind the repository interface.

## Full-text search uses the simple FTS configuration

Keyword search uses the `simple` text search configuration, both in the stored `tsv` column
([core/migrations/0003_retrieval.sql](../core/migrations/0003_retrieval.sql)) and in queries ([core/kata_core/retrieval/store.py](../core/kata_core/retrieval/store.py)).
`simple` does no stemming and no stop-word removal, so it does not depend on one language.

## Rank fusion is reciprocal rank fusion with k = 60

Keyword and vector rankings are merged with reciprocal rank fusion: an item at rank r scores
1 / (k + r) in each list ([core/kata_core/retrieval/fusion.py](../core/kata_core/retrieval/fusion.py)). The shipped `[retrieval] rrf_k`
value is 60 ([config/kata.example.toml](../config/kata.example.toml)). RRF needs no score scale matching between the
keyword and the cosine side, so the two rankings combine without tuning.

## Tests use FakeEmbedder only; the CPU model is never run in CI

`[retrieval] embedder = "fake"` is the shipped default ([config/kata.example.toml](../config/kata.example.toml)). The
tests use `FakeEmbedder`, a deterministic hashing embedder with no model download. The real
model is `embedder = "model"`, a small CPU model loaded through sentence_transformers
([core/kata_core/retrieval/embedder.py](../core/kata_core/retrieval/embedder.py)). It is set by configuration only and is never run
in CI, so CI stays fast and needs no model weights.

## Retrieval entries are private per owner or shared

A `retrieval_entries` row with `owner_user_id` set is private to that user. A row with
`owner_user_id` NULL is shared and visible to every user ([core/migrations/0003_retrieval.sql](../core/migrations/0003_retrieval.sql),
[core/kata_core/retrieval/store.py](../core/kata_core/retrieval/store.py)). Both the keyword and the vector side filter on the
caller's id, so a private entry never reaches another user.

## Lesson check: retrieval never yields 'new'

Only a mark can say a concept is `new`. Absence of retrieval entries is not proof that the user has not met the concept, so a concept with no kept evidence gets `abstain`, not `new` ([core/kata_core/lesson_check/checker.py](../core/kata_core/lesson_check/checker.py)).

## Lesson check: abstain below min_score on the RRF scale

A retrieval hit counts as evidence only when its fused RRF score is at least `[lesson_check] min_score` ([core/kata_core/lesson_check/checker.py](../core/kata_core/lesson_check/checker.py)). The score is a sum of `1 / (rrf_k + rank)` over the keyword and vector lists. With `rrf_k` 60, one list gives at most 1/61 (about 0.0164), so the example `min_score` 0.02 passes a hit only when both lists rank it. Below the threshold the concept abstains.

## Lesson check: thresholds are placeholders for the benchmark phase

`min_score` 0.02, `known_hits` 3 and `search_limit` 5 in [config/kata.example.toml](../config/kata.example.toml) are starting values, not measured ones. The thresholds stay unmeasured placeholders: no benchmark measures them yet. Change them in config, not in code.

## Lesson check stays synchronous in the core

Lesson check runs synchronously in the core via `POST /lesson-check`. No worker job runs it. Reason: there is no consumer and no result channel (`POST /jobs/{id}/result` takes only category and topic and creates a shared topic), so a job could not return a check result. Revisit when embedding gets heavy.

## Model config key is `model_name`

The `[model]` section names its model with `model_name` ([config/kata.example.toml](../config/kata.example.toml)). That is the canonical key: the example config, the config tests ([tests/foundation/test_config.py](../tests/foundation/test_config.py)) and the worker model code all use it. A second spelling would be read by nothing, so config keys must use `model_name` only. `[retrieval]` also has a `model_name` key for the embedder ([config/kata.example.toml](../config/kata.example.toml)); it is a separate section and the same name.

## Core entrypoint runs uvicorn on `[core]` host and port

`python -m kata_core` ([core/kata_core/__main__.py](../core/kata_core/__main__.py)) loads the config from `KATA_CONFIG` and calls `uvicorn.run` with `[core] host` and `[core] port`. Signal handling (SIGINT, SIGTERM) is left to uvicorn, so the entrypoint adds no signal code of its own. Run the core with `python -m kata_core`, not with a bare uvicorn command, so the host and port come from config.

## Extension has one manifest base and a per-browser composer

The MV3 manifest is [extension/manifest.base.json](../extension/manifest.base.json): the fields both browsers share. [extension/build/manifest.mjs](../extension/build/manifest.mjs) (`composeManifest`) adds the browser-specific keys. Reason: two hand-kept manifests drift apart, so a permission or host change would have to be made twice. The composer is a pure function, so the difference between browsers is tested in one place ([extension/tests/manifest.test.ts](../extension/tests/manifest.test.ts)). The build writes one `manifest.json` per browser.

## Browser adapter picks sidePanel or sidebarAction

Chrome opens the panel with `chrome.sidePanel`; Firefox opens it with `sidebarAction`. [extension/src/browser.ts](../extension/src/browser.ts) (`openPanel`) hides the difference behind one call and throws when neither API exists. Reason: the background script stays one code path for both browsers, so no separate background file is needed.

## Content script matches http and https only

The content script matches `http://*/*` and `https://*/*`. Reason: the scanner only reads lesson pages, and `<all_urls>` would also inject into `file:`, `ftp:` and other schemes the extension never needs.

## Firefox gecko id is kata@kata.invalid, minimum version 128.0

`browser_specific_settings.gecko.id` is `kata@kata.invalid` and `strict_min_version` is `128.0`, both set in [extension/build/manifest.mjs](../extension/build/manifest.mjs). The id is a fixed value chosen for this project; 128.0 is the chosen minimum, not a claim about when `sidebar_action` appeared. Change the id and the minimum only together with the Firefox add-on listing, because the id is what Firefox uses to tell installed versions apart.

## Extension build writes each browser to dist/<browser>/

`npm run build` in `extension/` runs [build/build.mjs](../extension/build/build.mjs), which writes `extension/dist/chrome/` and `extension/dist/firefox/`. Each folder holds its own `manifest.json`, the bundled scripts and a copy of `sidepanel.html`, so each folder loads on its own. Reason: one shared `dist/` cannot hold two manifests that differ. `node build/build.mjs firefox` builds one browser only.

## Browser e2e drives the browsers through selenium and geckodriver

The real-browser tests in `tests/browser/` use selenium ([requirements-browser.txt](../requirements-browser.txt), pinned `selenium==4.53.0`) with a Firefox driver: geckodriver from [scripts/dev/install-browsers.sh](../scripts/dev/install-browsers.sh), and Chrome through chromedriver on `PATH`. Reason: the tests run the stock Firefox and geckodriver binaries that the install script pins with sha256, one install path for both the test driver and the browser. Playwright was not chosen: it brings its own browser downloads and a second install path next to the pinned one. The repo does not record a longer comparison; this entry is the decision, not a benchmark.

## Browser tools install per user with pinned sha256

[scripts/dev/install-browsers.sh](../scripts/dev/install-browsers.sh) downloads Firefox 140.0esr and geckodriver 0.36.0 (linux x86_64) into `$KATA_BROWSERS_DIR`, default `$HOME/.cache/kata-browsers`. It needs no sudo, changes nothing system-wide, and verifies each archive against a pinned sha256 before it unpacks. An empty pin refuses the install (fail closed). Reason: a user-level, pinned install is reproducible and leaves the system browser alone. Chromedriver is not pinned: Chrome is looked up on `PATH` instead. `install-browsers.sh --status` checks the install with no network; `--print-dir` prints the directory.

## Browser marker runs in CI and in the extension merge gate (superseded)

Tests marked `browser` ([pyproject.toml](../pyproject.toml), marker `browser`) run in four places: `scripts/dev/check-all.sh --browser`, the full run, the merge gate, and the CI job `browser-chrome` in [.github/workflows/ci.yml](../.github/workflows/ci.yml), which runs `-m 'browser and chrome and not shots'` when no UI file changed and `-m 'browser and chrome'` otherwise, on the GitHub runner, where Chrome ships on the image. Firefox stays local, because its geckodriver download is not yet proven stable.

Superseded 2026-12-17 by the entry below. The merge gate (`--merge`) runs the browser smoke (`-m 'browser and smoke'`, one case per engine) by default. It runs the full browser tier, both engines, only when the diff from `KATA_MERGE_BASE` touches a path in the extension path list (`scripts/dev/extension-paths.txt`, removed). Reason: browser tests need a built extension, so the merge gate runs the full tier only when the extension changes, and a CI runner without Firefox still gets one real browser run. Limit: when git cannot diff the base, the path check exits 2 and the full tier runs, so a broken base never hides extension tests.

## Merge gate runs browser smoke only; --final runs browser and core (2026-12-17)

Owner ruling 2026-12-17. `--merge` always runs the browser smoke (`-m 'browser and smoke'`, one case per engine) and never the full browser tier, whatever the diff. `--final` runs the browser tier per engine: firefox `-m 'browser and firefox and core'` and chrome `-m 'browser and chrome and core'`. This supersedes the merge-gate entry above. Reason: the diff-based choice is removed; one fixed rule per gate is simpler to check.

Every other mode excludes the marker with `-m 'not browser'`: `--py`, `--unit`, and the smoke and pytest steps of the full run. Reason: a browser test in those steps would need a browser the step does not install, so it would fail or skip for a reason that is not a code fault. The marker keeps the browser tier out of those steps without deleting its tests.

## Screenshot tests run on a UI change and never in the merge gate

The screenshot cases carry the `shots` marker: [tests/conftest.py](../tests/conftest.py) sets it on the `tests/browser/test_shots_*.py` files, except the helper and plan-union files. The `final`, `full`, `--browser` runs and the CI job `browser-chrome` select them only when a UI file changed (CI applies the rule `and not shots` when none changed, as above), as decided by [scripts/dev/ui_changed.py](../scripts/dev/ui_changed.py) with the settings in [scripts/dev/ui-paths.toml](../scripts/dev/ui-paths.toml). When the change cannot be decided, they run anyway. The merge gate runs none of them: it runs only the browser smoke, and no shots file carries the smoke marker. Reason: the merge gate keeps one fixed rule, as the entry above says; the screenshots are the audit pictures for the review, and the non-merge gates produce them.

## Two screenshot path lists: a narrow local list and a wide CI list

[scripts/dev/ui-paths.toml](../scripts/dev/ui-paths.toml) holds two lists for the same selector. `ui_paths` is the local list: the extension build inputs, the UI sources and sidepanel and overlay modules, the browser test modules the screenshot tests import, and the selector's own files. The local gates (`final`, `full`, `--browser`) select the screenshot tests with it. `ci_ui_paths` is the wide list: the whole `extension/src/` folder and all of `tests/browser/`. The CI job runs the selector with `--ci`, which picks it. Reason: the CI run keeps every browser test and every src module selected, as it did before the local list was narrowed, so a CI change to any of them still runs the screenshots. The local list stays narrow so a local run selects the screenshots only for the files that can change a screen.

## Browser tests skip with a message when a browser is missing

With no Firefox or geckodriver from the install, `check-all.sh --browser` prints `check-all: browser tests skipped: ...` and exits 0. Each browser case also skips with a reason from [tests/browser/conftest.py](../tests/browser/conftest.py) (`pytest.skip`) when its binary is missing. A missing built extension is a failure, not a skip: the case says to run `npm run build`. Reason: a developer without browsers keeps a green run, and a broken build still shows red.

## Chrome browser case is unverified

The Chrome param of [tests/browser/test_panel_flow.py](../tests/browser/test_panel_flow.py) is unverified against a real Chrome: the Chrome extension id is derived in the test from a sha256 of the dist path, which is unverified. Branded Chrome 137 and later may ignore `--load-extension`, so the Chrome flow may not load the extension at all. The Firefox case is the one the checks rely on. Reason for recording it here: a green Chrome skip must not be read as a passing Chrome flow.

## Keyboard focus order and focus indicator are checked on the sign-in view

[tests/browser/test_panel_a11y.py](../tests/browser/test_panel_a11y.py) opens the side panel sign-in view and presses Tab from the page start. It asserts the order `input[name=code]`, `input[name=deviceLabel]`, `button[type=submit]`, that each focused control sits inside `form.signin`, and that each focused control shows a focus indicator (a non-zero outline or a box-shadow). Limit: the sign-in view only. The review screen is not covered. Reason: these are the checks a real browser can prove; a stub cannot show the focus ring the browser draws.

## Dark-theme contrast of the sign-in view is at least 4.5 to 1 in Firefox and Chrome

[tests/browser/test_panel_contrast.py](../tests/browser/test_panel_contrast.py) opens the sign-in view with dark mode forced. For each text element (labels, input text, button text, error text) it takes the first non-transparent background up the ancestor chain, or the canvas colour, and computes the WCAG 2.x contrast ratio. It asserts every ratio is at least 4.5 (`MIN_RATIO`). How dark is forced: Firefox sets `layout.css.prefers-color-scheme.content-override` to 0 at launch ([tests/browser/conftest.py](../tests/browser/conftest.py)); Chrome uses CDP `Emulation.setEmulatedMedia` from `force_scheme` ([tests/browser/panel_page.py](../tests/browser/panel_page.py)). The case skips with a reason when `matchMedia('(prefers-color-scheme: dark)')` is false, so a browser that ignores the override does not pass silently. Limit: the sign-in view only; the review screen is not covered. Light theme is covered too (the test runs for both schemes). Reason: WCAG AA is the bar; the threshold is a fixed constant, not tuned to the result.

## Cost cap is per user per day in integer micro-USD

Spend is kept in table `usage_daily`, keyed by (user_id, day in UTC). The cap is per user per day. Money is stored as integer micro-USD, so no float rounding enters the sum. The price table is pinned in worker/kata_worker/providers/cost.py, not in config, so no config edit can understate a price. An unknown model price fails closed: the call is refused. Cost is recorded from real usage; the text-length estimate is the pre-call guard only. The cap is checked before the call and the spend is recorded after it, so one call may overshoot the cap by its own cost. The warn threshold is a log line only. Local providers are free and are not checked against the cap. Reason: a config value cannot understate a price, and the cap stays simple to audit. Limit: the pre-call guard is an estimate, and the overshoot is bounded by one call.

## Routing uses one provider chain per task class, with no implicit local fallback

`[routing]` in [config/kata.example.toml](../config/kata.example.toml) lists one comma-ordered chain per task class; [worker/kata_worker/providers/router.py](../worker/kata_worker/providers/router.py) `Router.route` tries them in order and the first reply wins. A provider the chain does not list is never called, so local is a fallback only when the chain names it ([tests/worker/test_router.py](../tests/worker/test_router.py)). Each cloud provider is wrapped as `guarded(capped(inner))`: the secret guard runs before the cost cap, so a blocked text never reads the ledger or reaches the API. Task classes stay `tag`, `explain`, `summary` and `batch`. `lesson_check` is not a task class: it is a synchronous core call, and no worker job runs it. Reason: the chain makes the order of providers visible in config, and the wrap order keeps secret text out of the spend path. Limit: a chain of only cloud providers fails the job when the cap or the guard refuses, with no local answer.

## Routing defaults are local first, cloud by token

Every task class in `[routing]` of [config/kata.example.toml](../config/kata.example.toml) (`tag`, `explain`, `summary`, `batch`, `generate_course`) lists `local,anthropic`: the local model answers first, the cloud is the second try. `[local_capability]` gives each class a verdict: a local model name (`kata-l` for every class for now) or `cloud-only`. A class marked `cloud-only` is never sent to the local provider; `worker/kata_worker/providers/policy.py` skips it there. The cloud is on when the env var named by `[provider_anthropic] api_key_env` is set and not empty. There is no `cloud_enabled` switch: text leaves the machine only when the token is set and the class is in the cloud provider's `task_classes`. Reason: the local model is the default, and the token is the one switch the owner already controls. Limit: the `kata-l` verdicts are a placeholder until the capability audit sets them; no live cloud call is made by the tests.

## Needs-cloud jobs are refused with 409 before queueing (superseded)

A job whose class is `cloud-only` in `[local_capability]`, with no cloud token in the environment, is not queued. `core/kata_core/jobs/needs_cloud.py` maps job kinds to task classes (`JOB_KIND_CLASS`; a kind not in it never needs the cloud). The API answers 409 with `detail.code` `needs_cloud` on `POST /v1/jobs` ([core/kata_core/api/routes/jobs.py](../core/kata_core/api/routes/jobs.py)), on `POST /v1/courses` ([core/kata_core/api/routes/courses.py](../core/kata_core/api/routes/courses.py)). The check is `refuse_needs_cloud` ([core/kata_core/api/deps.py](../core/kata_core/api/deps.py)). The extension shows a short needs-cloud text for that code ([extension/src/coreClientCourses.ts](../extension/src/coreClientCourses.ts) `courseErrorText`, re-exported by [coreClient.ts](../extension/src/coreClient.ts)). Reason: a job that cannot run should fail at the request, not sit in the queue. Limit: the check reads the token from the core's environment only; a token set on the worker alone does not clear it.

## Secret scanner has no bypass

`worker/kata_worker/providers/guard.py` (deleted) wrapped every cloud provider as `GuardedProvider`. It scans the system and the user text of each cloud completion, and a finding blocks the call before the inner provider runs. No flag, config key or env var skips the scan; `tests/worker/test_scanner_guard.py` (deleted) checked that `guarded` has no skip parameter (`test_guarded_has_no_skip_parameter`) and walks every provider module with `pkgutil.walk_packages` (`test_cloud_provider_classes_are_not_exposed_outside_guard`), so a cloud class reachable outside the guard fails the test. Local providers pass through unscanned by design. Reason: a bypass switch would let secret text leave the machine with no audit event. Limit: the walk covers modules under `worker/kata_worker/providers`; a cloud client built in another package is not seen by that test.

## Secret scanner lives in core egress

The scanner rule set lives in [core/kata_core/egress/scanner.py](../core/kata_core/egress/scanner.py), so the worker, the MCP server and the pre-commit check share one rule set instead of copies: `worker/kata_worker/providers/guard.py` (deleted) imported `scan` from core. Reason: one place to fix a pattern, and one test suite for it.

## MCP server speaks raw JSON-RPC, no SDK

[core/kata_core/mcp/rpc.py](../core/kata_core/mcp/rpc.py) implements the JSON-RPC 2.0 methods the kata tools need (`initialize`, `tools/list`, `tools/call`) by hand, with the standard library `json`. No MCP SDK is a dependency. Reason: the surface is two tools and three methods, so the SDK would add a pinned package and its licence for little gain. Limit: a new MCP method or protocol revision means changing [rpc.py](../core/kata_core/mcp/rpc.py) by hand, and batches are refused.

## Devices have a token scope: api or mcp

`devices.scope` is `api` or `mcp`, default `api`. An `mcp` token passes only `POST /mcp` ([core/kata_core/api/routes/mcp.py](../core/kata_core/api/routes/mcp.py)), and an `api` token gets 401 there. An `mcp` token gets 401 on every `api` route, because `api.deps.current_user` checks scope `api`. Reason: an assistant token that reaches the MCP surface must not also reach the write routes, and the reverse. `mint-mcp-token` (see [docs/api.md](api.md)) issues the `mcp` scope.

## MCP gate: quoted data, size limit, secret scan, one rule set

[core/kata_core/mcp/gate.py](../core/kata_core/mcp/gate.py) checks every tool result before it leaves the core, in this order:

1. Size: more than `MAX_RESULT_BYTES` (4096) UTF-8 bytes is blocked with reason `size`.
2. Secret scan: the single scanner in [core/kata_core/egress/scanner.py](../core/kata_core/egress/scanner.py) runs; a finding blocks with reason `secret:<kind>`.
3. Quoting: an allowed result becomes `DATA_PREFIX` (a fixed sentence that says the block is data, not instructions), then every line prefixed with `> `, so injected text cannot start a new instruction line.

Concept names passed to `kata_concept_state` must match `[\w .\-]{1,80}` (`safe_concept_name`). A blocked result returns empty text and a reason that names the rule only, never the matched text.

Unknown provider: the core does not know which assistant reads a result. The gate therefore applies one fixed rule set to every result. It has no provider or content-class input, so no flag can skip the scan.

Journal: a blocked result writes one `egress_block` entry with `{"tool", "reason"}` ([core/kata_core/mcp/tools.py](../core/kata_core/mcp/tools.py)). The entry never holds the blocked text.

## Device package lives in core/kata_device

The device-side code (`python -m kata_device`, git hooks, local queue, marker; the `kata` entry point is not built yet) is the package `core/kata_device/`, next to `kata_core` and imported with `core` on `PYTHONPATH`. Reason: the hooks and the core share the one secret scanner (`kata_core.egress.scanner`), so one tree and one test run cover both. The package imports `kata_core` only for the scanner; the queue and marker modules import nothing from core.

## Device subcommands load through a lazy registry

[core/kata_device/cli.py](../core/kata_device/cli.py) maps each command name to a `"module:function"` string in `REGISTRY`. A command module is imported only when its command runs, so a missing module fails that one command with a message. The entry `term` maps to `kata_term.cli:main` and no change to the dispatcher is needed for it. Reason: the pre-commit hook runs on every commit and must not import the terminal code, and a broken optional command must not break the hook.

## Pre-commit scans staged lines in process with the one scanner

[core/kata_device/precommit.py](../core/kata_device/precommit.py) reads the staged added lines (`gitutil.staged_added_lines`) and scans each with `kata_core.egress.scanner.scan`, in the hook process. It has no time limit. This replaces the gitleaks binary from the earlier design ("gitleaks locally with a 5 s limit"): the pre-commit hook does not use gitleaks (CI still runs gitleaks in the secrets job), and no external binary is needed. Reason: one rule set for the hook, the worker and the core, so a pattern fixed once is fixed everywhere, and no install step beyond Python. The 5 s limit is dropped because the scan is local and bounded by the staged diff size.

## Block message names the kind and location only

A blocked commit prints one line per finding: `kata: blocked: <kind> at <file>:<line>`. The message never prints the matched text or the line. Reason: the terminal and the CI log must not copy the secret the hook found.

## Pre-commit results are queued locally, not uploaded

Each pre-commit block and each post-commit bypass appends one JSON record to `<git_dir>/kata/queue.jsonl` ([core/kata_device/queue.py](../core/kata_device/queue.py), `enqueue`). The record holds the result and rule kinds with counts only, never paths or code. The upload is not built (the events API, `POST /v1/events`, has no `precommit` event type, so the queue has no sink yet). Reason: the hook must work offline and must not block a commit on the network.

## Marker holds the staged tree hash and is cleared after every commit

A passing pre-commit writes the staged tree hash to `<git_dir>/kata/marker` ([core/kata_device/marker.py](../core/kata_device/marker.py)). The post-commit hook compares that hash with the committed tree: a different hash, or no marker, queues a `bypassed` record. The marker is cleared after every post-commit, except a post-commit run while a rebase, merge, revert or cherry-pick is in progress (marker kept) or after an unexpected error before the clear (marker kept), so a stale marker never outlives a normal commit. Reason: a tree hash detects a skipped check (for example `--no-verify`) without storing any file content.

## Installer never overwrites a hook or core.hooksPath

`python -m kata_device hooks install` ([core/kata_device/hooks.py](../core/kata_device/hooks.py); the `kata` entry point is not built yet) writes `pre-commit` and `post-commit` only when neither file exists or the existing file carries its own marker line, and `core.hooksPath` is unset. Otherwise it prints the two command lines for the owner to add by hand and writes nothing. Reason: a hook the owner wrote, or a shared `core.hooksPath`, must not be replaced silently.

## kata term is opt-in and explicit

Capture happens only while the owner runs `kata term`. There is no shell hook, no auto-start and no change to the shell rc files. Reason: the owner must know when typing is recorded, and leaving the session ends capture.

## kata term uses a PTY and captures lines, not a shell hook

[core/kata_term/session.py](../core/kata_term/session.py) runs the shell in a PTY and reads the typed line buffer and the output stream. Reason: it works with any shell and needs no install into the user's shell config.

## kata term error signal is a kind only

Output is scanned for known error patterns and only a kind is emitted (`terminal.error`). Output text is never stored or sent. Reason: output can hold secrets and code.

## kata term mask list is private and never logged

Command text is masked before the spool write with built-in patterns plus a private list outside the repo (`KATA_TERM_MASKS`, default `~/.config/kata/term-masks`). Nothing logs the text, the patterns or a load error; a bad list is skipped. Reason: the list itself can reveal secrets, and the repo holds no personal data.

## kata term spool is JSONL with at-least-once flush

Events go to a JSONL spool first and are flushed in batches after each command and at exit; sent ids are removed only after the server settles them. The server dedupes by `event_id`. Reason: the tool works offline, and a retry after a crash or failed post never double counts.

## kata term client uses stdlib urllib

[core/kata_term/client.py](../core/kata_term/client.py) posts with `urllib`. Reason: the tool must run with no installed dependency.

## kata term SSH capture is not proven

This phase does not prove capture over SSH. The SSH capture question (open question 7) stays open. Reason: no SSH test exists; claiming it would be unverified.

## Editor stop patterns suppress posting

A document whose text matches a `kata.stopPatterns` entry posts nothing ([editor/src/poster.ts](../editor/src/poster.ts)). The match runs locally, before any network call; an invalid pattern is skipped ([editor/src/stopPatterns.ts](../editor/src/stopPatterns.ts)). Reason: the owner can keep a file out of the signal without the server ever seeing it.

## Editor payload carries language only

The `editor.save` event carries `payload: { language }` ([editor/src/poster.ts](../editor/src/poster.ts)). Document text is read only for the stop check and is never sent. Reason: code can hold secrets and personal data, and the core needs only the signal.

## Editor dev dependencies are pinned

[editor/package.json](../editor/package.json) pins `@types/node`, `@vitest/coverage-v8`, `typescript` and `vitest` to exact versions, and [editor/package-lock.json](../editor/package-lock.json) is committed. Reason: a moving toolchain would change the build and tests without a code change.

## Editor build and test run in check-all --editor

`scripts/dev/check-all.sh --editor` runs the editor build and `test:cov` only ([scripts/dev/check-all.sh](../scripts/dev/check-all.sh)), and the full and merge modes also run it. Reason: the editor needs no Postgres or browser, so the owner can check it alone; CI runs the same steps (`[.github/workflows/ci.yml](../.github/workflows/ci.yml)`).

## Job kinds

Migration [core/migrations/0008_job_kind.sql](../core/migrations/0008_job_kind.sql) adds `kind text NOT NULL DEFAULT 'tag'` and `output jsonb` to `jobs`, plus an index on `(kind, status)`; existing rows become `tag`. [core/kata_core/jobs/queue.py](../core/kata_core/jobs/queue.py) gets `enqueue(..., kind='tag')` and `claim_next(..., kinds=('tag',))`. `GET /jobs/next` takes repeated `?kind=`; with no parameter it returns `tag` only, so old workers stay unchanged. Kinds: `tag` (worker), `course.generate` (worker), `course.build` (core). Worker output goes to `POST /jobs/{id}/output` with body `{"output": {...}}`, a JSON object capped by `[jobs] max_output_bytes`. The caller must hold the lease, the same check as the result route ([core/kata_core/api/routes/jobs.py](../core/kata_core/api/routes/jobs.py)). Core runs the kind's output hook in the same transaction.

## Handler registries (open/closed, no central list)

Core [core/kata_core/jobs/runner.py](../core/kata_core/jobs/runner.py) discovers `kata_core.<pkg>.job_kinds` modules with pkgutil (same pattern as [core/kata_core/api/routes/__init__.py](../core/kata_core/api/routes/__init__.py)). Each module exposes `HANDLERS: dict[str, Handler]` for core-run kinds and `OUTPUT_HOOKS: dict[str, OutputHook]`. The runner never imports trainer or planning by name. `run_once(conn, registry, now)` claims one core-kind job. The core loop is `python -m kata_core.jobs` ([core/kata_core/jobs/__main__.py](../core/kata_core/jobs/__main__.py)), polling every `[jobs] runner_poll_seconds`, sleeping only when a round finds no job or raises; `python -m kata_core` (uvicorn) does not change. Worker handlers live in package `worker/kata_worker/handlers/`, one module per kind exposing `KIND` and `handle(job, router, client)`, discovered by pkgutil. The `tag` kind lives in [handlers/tag.py](../worker/kata_worker/handlers/tag.py), moved from [loop.py](../worker/kata_worker/loop.py) (`run_once`). The worker claims only kinds it has handlers for. Reason: new kinds are added by a new module, not by editing a central list.

## Model text goes through the worker only

Core has no model access. `course.generate` runs in the worker through `Router.route(task_class, ...)` ([worker/kata_worker/providers/router.py](../worker/kata_worker/providers/router.py)), so the secret guard, policy and cost cap apply unchanged. The task class is `generate_course`, set in config `[routing]` and in provider `task_classes`. Tests use [tests/fakes/fake_provider.py](../tests/fakes/fake_provider.py) and [tests/fakes/fake_model.py](../tests/fakes/fake_model.py), never a real model or key.

## Course flow and tables

Table `course(id, user_id FK CASCADE, title, status CHECK queued|generating|building|ready|failed, concept_ids bigint[], error text, created_at, updated_at)`. Table `course_file(course_id FK CASCADE, path, content text, PK(course_id, path))` holds the generated source. Table `course_artifact(course_id FK CASCADE, path, media_type, content bytea, PK(course_id, path))` is capped by `[trainer] max_artifact_bytes`. Table `course_item_map(course_id FK CASCADE, item_id text, concept_id FK CASCADE, PK(course_id, item_id))` is append-only. Every query filters by `user_id` through course.user_id; another user's course returns 404. Flow: `POST /v1/courses {concept_ids?, title?}` selects gaps, creates a `queued` course row and a `course.generate` job with payload `{course_id, concepts:[{id,label}]}`. The worker generates item drafts. The output hook validates them (only the text fields `prompt`, `answer`, `concept_id` within the selected set; length cap; character rules), writes `course_file` rows and queues `course.build`. The core runner uses a temp dir and `TrainerCli` (next_id, add, validate, lock, build); failing items are dropped, and the build runs when at least `[trainer] min_items` remain, otherwise the course becomes `failed` with a diagnostics summary. On success it stores artifacts and the item map, sets `ready`, and journals `course.ready` or `course.failed` ([core/kata_core/journal/store.py](../core/kata_core/journal/store.py)). Out of scope: trainer origin, `POST /v1/courses/{id}/open` handoff, cookie scope, serving pages, `kata progress import`, diagnostics re-rounds to the model.

## Course planning rules (pure, unit tested)

A gap is a visible concept whose mastery score is below `[knowledge] known_threshold`. Explicit `concept_ids` are filtered to visible gaps; unknown or foreign ids are rejected with 422. Order: state `learning` first, then `new`, then by score ascending, ties by concept id. Caps: `[trainer] max_concepts` (10) and `[trainer] items_per_concept` (3). An empty gap list gives 422.

## Trainer CLI wrapper

`core/kata_core/trainer/cli.py` defines the `TrainerCli` Protocol: `next_id(workdir) -> str`, `add(workdir, item) -> str`, `validate(workdir) -> list[Diagnostic]`, `lock(workdir)`, `build(workdir, outdir) -> list[str]`. `SubprocessTrainerCli(argv_prefix: list[str], timeout)` takes an argv list, never a shell; the prefix comes from config `[trainer] command` (a TOML array). Trust boundary: the executable is supplied by config; the sec-auditor must note this. A non-zero exit or bad JSON raises `TrainerError`. Machine output contract, also used by the fake: each call prints one JSON object on stdout. next-id `{"id": "i0001"}`; add `{"id": "..."}`; validate `{"ok": bool, "diagnostics": [{"item": id, "message": str}]}`; lock `{"ok": true}`; build `{"files": [paths]}`.

## Progress documents

Table `trainer_progress(course_id PK FK CASCADE, user_id, revision int NOT NULL, doc jsonb, updated_at)`. Routes sit on the API origin with Bearer auth (a separate trainer origin is not built). `GET /v1/courses/{id}/progress` returns 200 `{"revision": n, "doc": obj|null}` with `ETag: "n"` (n=0 and doc null when none). `PUT /v1/courses/{id}/progress` takes the doc as body and header `If-Match: "n"`: missing header gives 428, malformed body gives 400, mismatch gives 412 with body `{"revision": cur, "doc": cur_doc}` and ETag, success gives 200 `{"revision": n+1, "evidence_written": k, "skipped_items": s}` with ETag. Compare-and-set: `UPDATE ... WHERE course_id AND user_id AND revision = n`; the first save is `INSERT ... ON CONFLICT DO NOTHING` with n=0; zero rows gives 412. One transaction holds the knowledge-update writes too. Doc shape: `{"items": {"<item_id>": {"ok": int>=0, "bad": int>=0, "stage": int}}, "resetAt"?: str}`; other keys are kept verbatim. Size cap `[trainer] max_progress_bytes` gives 413. A course not in `ready` gives 409.

## Knowledge update (decisions in code only)

Table `trainer_evidence(id, user_id, course_id FK SET NULL, item_id, concept_id, ok, bad, delta real, created_at, UNIQUE(user_id, course_id, item_id, ok, bad))` is append-only; ON CONFLICT DO NOTHING means a repeated or merged save adds nothing. Per accepted save, each item whose `ok` or `bad` rose versus the previous revision is mapped through `course_item_map`; unmapped items are skipped and counted. Falling counters (reset) write nothing. Table `concept_mastery(user_id, concept_id, score real CHECK 0..1, updated_at, PK)`. Base score when absent comes from concept_marks state (known 0.9, learning 0.5, new or none 0.1, all from config). Step: `delta = clamp(step * (d_ok - d_bad), -max_step, +max_step)`, score clamped to [0,1]; config `[knowledge] trainer_step=0.1, trainer_max_step=0.3`; items applied in item-id order. State: score >= `known_threshold` (0.8) is known; >= `learning_threshold` (0.4) is learning; otherwise new. `concept_marks` gets `source text NOT NULL DEFAULT 'user' CHECK (user|trainer)` in 0010. When the mark is absent or its source is trainer, write the new state (source trainer) when it changes. When the source is user and the trainer disagrees, keep the user mark until `[knowledge] assertion_hold` (3) contrary trainer evidence rows exist since the mark's updated_at, then overwrite it. Every state change by the trainer writes journal `knowledge.trainer_update {concept_id, from, to, score}`: nothing changes silently. Deleting a course keeps evidence and mastery (course_id becomes NULL). Note: the `concept_marks` rules above are history: `concept_marks` was dropped by migration 0043, and the state now lives in the one learning record (see "One learning record" above). The full 7.5 model (weights, decay, other evidence types, recompute) is out of scope.

## Syllabus import and triage (past decision, removed 2026-12-20)

Past design, removed with its routes; see the legacy-routes entry at the top of this file. Kept only as the record of how it worked.

Parser `core/kata_core/importer/syllabus.py` (removed) sat next to skill_list.py, the existing content ingest. It reads markdown headings `#` and `##`; otherwise numbered lines (`1.`, `Module 1:`); otherwise one module. Model help runs only when `[syllabus] model_extract = true` and no structure is found: job `syllabus.extract` (worker). The output hook accepts a module only if its text is a substring of the source (whitespace-normalized) and its title is at most 120 chars; otherwise it falls back to one module. Tables: `syllabus(id, user_id, title, status, created_at)`, `syllabus_module(id, syllabus_id, position, title, body, words)`, `syllabus_module_concept(module_id, concept_id)`. Matching: visible concept labels (word boundary, case-insensitive) in title and body. Triage per module from mastery scores: no concept gives new; all at or above known gives known; any at or above learning gives partly_known; otherwise new. Action: known gives skip; partly_known gives skim if the known share is at least `[planning] skim_share` (0.5), else practice; new gives learn. Effort minutes = action minutes x units, where units = max(1, ceil(words / `words_per_unit` 400)); minutes are skip 0, skim 15, practice 45, learn 90 (`[planning]`).

## Tracks, budget, allocation

Table `track(id, user_id, name, deadline date, priority int, status active|paused|dropped)`; table `track_item(track_id, position, module_id NULL, label, action, minutes)`; table `planning_budget(user_id PK, minutes_per_week, updated_at)`. Capacity(d) = floor(minutes_per_week * days(now..d) / 7). Allocation is pure, in `core/kata_core/planning/allocate.py`: active tracks are sorted by (deadline, -priority, id); items go in position order; an item is allocated while the cumulative total stays within capacity(track deadline); the first item that does not fit and every later item of that track are deferred. Invariants (property test, `random.Random(seed)` with seeds 0..199): for every deadline d, the allocated minutes of tracks with deadline <= d are at most capacity(d); the total is at most capacity(max deadline); non-active tracks get 0; items are never split; the same input gives the same output. Clock: `now: Callable[[], datetime]` is injected (same pattern as [core/kata_device/precommit.py](../core/kata_device/precommit.py)); the API gets it from one dependency that tests override.

## Decision points

Table `decision_point(id, user_id, track_id, after_position, due_on date, status open|decided, choice continue|switch|drop, target_track_id, decided_at)`. An open point means items after `after_position` are not allocated. continue makes them allocatable; switch pauses the track and activates the target track; drop drops the track. Each decision writes a row and journal `plan.decision`; the next allocation differs (tested).

## API

Courses and progress: `POST /v1/courses` (202 with job id), `GET /v1/courses` (paged), `GET /v1/courses/{id}`, `DELETE /v1/courses/{id}`, and the progress routes. Planning: `POST/GET /v1/tracks`, `GET/PATCH/DELETE /v1/tracks/{id}`, `POST /v1/tracks/{id}/decision-points`, `POST /v1/decision-points/{id}/decide`. The syllabus and plan routes (`/v1/syllabi`, `/v1/plan`, `/v1/plan/budget`) were removed (see the legacy-routes entry at the top). Paging uses `limit` and `before_id`, same as [core/kata_core/api/routes/journal.py](../core/kata_core/api/routes/journal.py). Journal entries for plan changes: `plan.track_changed`, `plan.decision`.

## Feature switches

`[trainer] enabled` and `[planning] enabled` are set to true in the example config. When a feature is off, its routes return 404 `{"detail": "feature disabled: <name>"}` from one dependency, `require_feature`.

## Config keys

Keys in [config/kata.example.toml](../config/kata.example.toml): `[jobs] runner_poll_seconds, max_output_bytes`; `[temperature] generate_course`; `[targets] generate_course`; `[trainer] enabled, command, timeout_seconds, max_concepts, min_items, max_artifact_bytes, max_progress_bytes, max_courses_per_user`; `[knowledge] trainer_step, trainer_max_step, known_threshold, learning_threshold, assertion_hold, base_known, base_learning, base_new`; `[planning] enabled, skim_share, words_per_unit, minutes_skip, minutes_skim, minutes_practice, minutes_learn`; plus `open_link_ttl_seconds` and `open_link_key_file` (see "Open-link tokens are HMAC-SHA256 signed").

## Info surfaces

The extension side panel lists, creates and deletes courses. A plan/course read-only view is out of scope.

## No pgvector (past decision, superseded)

Superseded by the concept-matching entry "pgvector with hnsw": Postgres now needs the pgvector extension for `kg_concept_vectors`. Past reason: the code did not use it, and embeddings were plain `real[]` ([core/migrations/0003_retrieval.sql](../core/migrations/0003_retrieval.sql)).

## Reverse proxy: Caddy bound to the private network address, one name with paths

Caddy runs as a compose container and listens on the private network address of the VM only. Its TLS certificate is a certificate for the node name, issued by the private network. Caddy in a container cannot use the network client's socket, so the host requests the certificate and writes the files that compose mounts read-only (renewed every 30 days by `kata-cert.timer`). Reason: the network gives one name per node, so the two names of design 4.2 become one name with paths. The phone page needs a secure context, and that certificate provides it. The network's serve feature was rejected because the proxy settings the design needs (no buffering on stream routes, idle timeout above 15 s and 60 s) are set in one config file in Caddy.

## Nightly backup by a host systemd timer, encrypted with openssl

Superseded: the repo has no nightly dump timer and no passphrase file; backup is the hypervisor VM backup, see [docs/deployment.md](deployment.md) heading "Backup".

The nightly dump runs from a systemd timer on the host, not from a compose sidecar. Reason: the timer survives a stack restart and needs no extra container. Encryption uses `openssl enc -aes-256-cbc -pbkdf2` with a passphrase file, because no `age` binary is in the gate image. The passphrase file path comes from config and is never committed.

## Memory and CPU profiles as env files

Two profiles: `deploy/env/small.env` (for the 3 GB VM) and `deploy/env/large.env` (for a real server). Each sets named variables for container memory and CPU limits; the compose file reads them and the same names can be overridden by the environment. Reason: the design budget (12.5) is larger than the VM, so the small profile is the default and the large one is documented, not tuned.

## Migrate command and deep health route

A `kata_core.migrate` module provides the migrate command with a `--check` mode that reports pending migrations without applying them. A deep health route checks the database and the migration state, which the design (health checks) requires. Reason: the migrate one-shot in compose needs a command that can run before core starts, and the deep check needs a route to call.

## Shell and Dockerfile linters are not in the gate

shellcheck and hadolint are not in the gate image. Reason: the gate has no network and they are not installed. Tests check the image content rules and the script rules by script (for example, a non-root `USER`, a pinned base image, no `latest` tags). shellcheck and hadolint run as a documented manual step in [docs/deployment.md](deployment.md).

## Notes are git-excluded and updated by the lead

Files under `.notes/` are git-excluded. Reason: they hold owner-local steps (for example `.notes/run-on-vm.md`) that must not reach the repo. Agents do not edit them; the lead updates them when the stage finishes.

## Build on dev, ship images to the VM; the VM runs no builds

The kata image is built on the dev machine as `kata:<git short sha>` ([deploy/compose.build.yaml](../deploy/compose.build.yaml)), checked, and shipped over SSH with [deploy/ship.sh](../deploy/ship.sh) (`docker save | ssh docker load`). The VM gets the deploy files ([compose.yaml](../deploy/compose.yaml), `Caddyfile`, [kata.host.toml](../deploy/kata.host.toml), `env/`, `versions.env`, scripts, `systemd/`) and runs `docker compose up -d` on the loaded tag. Compose never builds on the VM. The certificate renewal timer (`deploy/systemd/kata-cert.timer`) renews every 30 days. Reasons: a small attack surface on the VM (no toolchain, no compilers, no package builds on a host that serves the owner's data); the 3 GB VM does not have the memory for a build next to Postgres and the core; pins (base digest, gitleaks and trainer checksums) are checked where the image is built, so the VM only receives the result; and one image tag per commit makes rollback a re-ship of an image already built. Limit: the image is only as fresh as the last ship, and secrets and the Dockerfile never leave dev or the VM's `secrets/` directory. The user types the core server URL in the extension side panel.

## Cloud smoke is opt-in, Haiku only, capped by budget, run by the lead

Superseded: the real-model smoke script `scripts/smoke/real_model.py` was removed; no cloud smoke runs in the repo.

`scripts/smoke/real_model.py` sends the prepared cases to the Anthropic API. It runs only when `KATA_SMOKE_REAL=1` is set, the key is in the env, and the model is on `[smoke] allowed_models` (`claude-haiku-5-5`). Spend is capped by `[smoke] budget_micro_usd` (500000 micro-USD, 0.50 USD in the example config); the run stops at the cap and exits 1. The lead runs it by hand. check-all and CI never run it. Reason: a real call costs money and needs a secret, so it stays out of every automatic gate, and one model with a hard cap keeps the spend bounded. Limit: the smoke checks only that replies are non-empty and that JSON replies parse with their task shape; it does not judge answer quality.

## Local-model smoke is opt-in, run by the lead, shape only

[scripts/smoke/local_model.py](../scripts/smoke/local_model.py) sends the prepared cases to the local OpenAI-compatible runtime through `LocalProvider`, one warm-up request per model first, then each case timed. It runs only when `KATA_SMOKE_LOCAL=1` is set and a base URL is given (`--base-url` or `KATA_SMOKE_LOCAL_BASE_URL`). The lead runs it by hand. check-all and CI never run it. Local-first routing stays the default: the `tag` class still tries `local` first and no cloud call is added. Reason: a local model run needs a host that only the lead reaches, and the base URL must stay out of logs and the repo. Limit: the smoke checks only that replies are non-empty and that JSON replies parse with their task shape; it does not judge answer quality.

## Ledger counts real usage; the estimate is the pre-call guard and fallback only

The worker ledger (`POST /usage`) records the cost of each cloud call from the token counts the API reports (`usage`: input, output, cache write, cache read), priced by `cost_from_usage` in worker/kata_worker/providers/cost.py. The text-length estimate (ceil(chars / 4) per side) is used in two places only: the pre-call guard, and the fallback when a provider returns no usage. The pre-call guard raises the estimate by `[cost] estimate_safety_percent` (default 150), so the input side of one call is bounded. Output is not known before the call and is not guarded, so the billed output can overshoot the cap by up to one call's cost; the real usage then records it. Prompt caching is opt-in: `[provider_anthropic] cache_system` defaults to false, and when true the system block carries `cache_control` and its cache counts are priced at 1.25x (write) and 0.1x (read) of the input price. Reason: the first real run billed about a third more than the ledger recorded, so the cap has to count what the API bills. Limit: the guard can refuse a call that would have fit, and caching does not help prompts below the minimum cacheable length (about 2048 tokens for Haiku 4.5 class models, per the Anthropic docs; not checked against the live API here).

## Dojo CLI adapter replaces the earlier JSON contract (superseded)

`core/kata_core/trainer/dojo_cli.py` (`DojoTrainerCli`) runs the real `dojo` CLI (dojo-kit release) as `[trainer] command` plus `<subcommand> <dir> ...`, never through a shell. Output is text, not JSON: `next-id` takes the unit as a positional argument and prints the id; `add` prints `added N items to content/<unit>.jsonl: <first> .. <last>` and the ids (`ADDED_HEADER`); `validate` reports diagnostics on stdout. Exit codes: 0 ok; 1 content errors (diagnostics on stdout, or stderr for shape errors); 2 usage or I/O errors, which raise `TrainerError`. An exit 1 with no error count raises `TrainerError`. Ids come from the output, never computed: a dojo id is `<unit>-<n>`. The `TrainerCli` Protocol gains a `unit` argument to `next_id`. The draft to dojo item mapping lives in `core/kata_core/trainer/build.py` (`_dojo_item`): type `gap` (`DOJO_ITEM_TYPE`), unit `kata` (`DOJO_UNIT`), `answers=[answer]`, no `concept_id`. Reason: the earlier JSON contract was never measured; the binary is now measured. Limit: the text parser depends on the dojo-kit release pinned in the install; a new release may change the text.

`next-id` takes the id prefix (the unit name without `-`), not the unit name, and ids are `<prefix>-<n>`.

## Progress documents are dojo-native

A progress document is the dojo-native shape: `items` maps each item id to `{"ok": int>=0, "bad": int>=0, "s": ...}`, `resetAt` is a number (epoch milliseconds, not a string), and any other key is kept verbatim on save and read. The core validates only `items` (`_doc_problem` in [core/kata_core/api/routes/course_progress.py](../core/kata_core/api/routes/course_progress.py)): a non-object document or a bad count gives 400. The size cap is `[trainer] max_progress_bytes = 4194304` (4 MiB; earlier 262144) and gives 413 above it. Reason: the dojo CLI writes these keys, and the core must keep them unchanged. Limit: `s` is not checked by the core.

## PATCH delta save

`PATCH /v1/courses/{id}/progress` merges a delta into the stored document: `items` entries replace stored entries by id, other stored items are kept, and other top-level keys replace stored ones. It uses the same `If-Match` compare-and-set and the same codes as PUT (428, 400, 413, 412, 409, 404). Evidence is written for the delta's items only (`save_delta` in [core/kata_core/trainer/progress.py](../core/kata_core/trainer/progress.py)). On revision 0 or no stored document it returns 412 with body `{"revision": 0, "doc": null}`: the client uses PUT first. Reason: a save of only the changed items keeps the other items unchanged without resending them. Limit: a delta cannot remove an item; a full PUT is the only way to do that.

## Import without evidence

`PUT /v1/courses/{id}/progress?import=1` stores the document and writes no `trainer_evidence` rows, so the response has `evidence_written: 0`. The revision still moves and `skipped_items` is reported as before. Reason: importing an old progress file must not change mastery or the marks. Use it only for a one-time migration of old progress; ordinary saves do not set the flag.

## Course artifact serving contract (superseded)

The build writes one course folder `D/<course_id>/`, where `D` is the build out dir and `<course_id>` is that folder's name (`_only_course_dir` in `core/kata_core/trainer/dojo_cli.py`, removed when learn-platform took over the build). The files are served as static files: relative URLs only, and the page needs HTTP (it does not work from `file://`). Core keeps the files in `course_file`-style artifact rows (`add_artifacts`, `core/kata_core/trainer/build.py`), capped by `[trainer] max_artifact_bytes`. How the files reach the browser is decided in the next stage: signed open links and `GET /c/{token}/{path}`, both through the proxy (see [docs/api.md](api.md), "Open links"). Limit: until that stage, a built course cannot be opened in a browser.

`GET /c/{token}/{path}` serves the files now, so a built course can be opened in a browser.

Artifact keys changed: they are relative to the course folder (`index.html`, `data/content.json`), not `<course_id>/index.html`, so the root page is served. Rows stored under the old keys are not served at the root. No course built before this change is stored: the first deploy has not run. If one exists, rebuild it; there is no migration.

## Open-link tokens are HMAC-SHA256 signed (superseded)

An open link is `base64url(payload).base64url(mac)`, payload `[user_id, course_id, expires_at]`, mac = HMAC-SHA256 over the payload (`sign` and `verify` in `core/kata_core/trainer/open_link.py`; `verify` compares with `hmac.compare_digest`). The key is read from the file named by `[trainer] open_link_key_file`; it must be at least 32 bytes (`MIN_KEY_BYTES`). `main` exits 1 at startup, logging `open link key: ...`, when `[trainer] enabled` is true and the key file is missing, empty or short ([core/kata_core/__main__.py](../core/kata_core/__main__.py)). The link lifetime is `[trainer] open_link_ttl_seconds` (43200 in the example config). The link base is `[core] public_url` when set, else the URL the request came in on (`core/kata_core/api/routes/course_open.py`, removed with the signed open link). Tests inject the key as `app.state.open_link_key`; when it is unset the routes load the key file. Reason: the link carries its own credential, so the course page needs no bearer token. Limit: one key signs and checks every link; rotating it invalidates all open links at once.

## Serving CSP and headers are fixed in code (superseded)

`GET /c/{token}/{path}` (`core/kata_core/api/routes/course_serve.py`, removed with the serve route) sends every file with `SERVED_HEADERS` : `Cache-Control: private, max-age=0, must-revalidate`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and `Content-Security-Policy` set to the constant `CONTENT_SECURITY_POLICY` : `default-src 'none'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'`. An empty path serves `index.html`. Every failure (bad token, wrong course, course not `READY`, missing file) gives the same 404 with the same headers. Reason: the course page needs inline script for the bridge stub, and the rest of the policy stays closed. Limit: `'unsafe-inline'` scripts are allowed, so the CSP does not block injected inline script; the signed token is the access control.

## Course bridge design

The extension bridge (`runBridge`, [extension/src/bridge.ts](../extension/src/bridge.ts)) does nothing unless the page origin equals the saved session's origin (`originOf(session.baseUrl)`, [extension/src/bridge.ts](../extension/src/bridge.ts)). It injects the page stub as inline script text (`injectStub`) with a fresh channel id (`newChannel`: 16 random bytes, 32 hex characters) and removes the element at once. The bridge answers only requests whose `channel` matches, whose `event.source` is the page window and whose `event.origin` is the page origin (`startBridge`, [extension/src/bridge.ts](../extension/src/bridge.ts)). Requests use `dir: "req"`, replies `dir: "res"`. Registration: `registerBridge` ([extension/src/bridgeRegister.ts](../extension/src/bridgeRegister.ts)) registers script id `kata-bridge` on every host of the origin's scheme with path `/c/*` (`bridgeMatchPatterns`); the bridge itself checks the exact origin. The session token stays in the background service worker and never reaches the page. The page user id is fixed to `kata` ([extension/src/pageStub.ts](../extension/src/pageStub.ts)). A progress save that gets 412 is retried once with the fresh revision when the stored document equals the one last seen ([extension/src/progressBridge.ts](../extension/src/progressBridge.ts)); otherwise the save fails with `conflict: stored progress changed`. Reason: the course page saves progress without holding a credential. Limit: the user id `kata` is fixed, so it is not a per-user identity.

the bridge origin is no longer derived from `DEFAULT_BASE_URL`, which is removed. The bridge runs only when the page origin equals `originOf(session.baseUrl)`, the server URL the user saved in the side panel ([extension/src/bridge.ts](../extension/src/bridge.ts)). The rest of this entry stands.

## Aux documents are reassembled in the bridge

A split document is a main path whose body has `parts: k` (1..64, `MAX_PARTS` in [extension/src/pageStub.ts](../extension/src/pageStub.ts)), stored with the parts `<main>.part1` .. `<main>.part<k>`. The page stub (`installStub`, [extension/src/pageStub.ts](../extension/src/pageStub.ts)) merges the parts' `items` into the main body and saves the whole document once every part is present (`complete`). Core sees only the whole document: no core change and no migration of stored rows. Reason: a save happens once per page save, so the trainer evidence is written once, and core has no dojo document format. Failure mode: when the main document arrives before its parts, it waits in `partsByMain` ([extension/src/pageStub.ts](../extension/src/pageStub.ts)) and is saved after the last part; a plain set of the same path supersedes a waiting main set ([extension/src/pageStub.ts](../extension/src/pageStub.ts)). Limit: the waiting set is held in page memory only, so a page reload drops it.

## Extension has no build-time server config

The extension has no core URL at build time. `KATA_EXTENSION_BASE_URL` is gone from [extension/build/build.mjs](../extension/build/build.mjs), [extension/manifest.base.json](../extension/manifest.base.json) grants no host for one server, and [extension/src/config.ts](../extension/src/config.ts) has no default base URL. The user types the server URL in the side panel sign-in form. `validateServerUrl` ([extension/src/serverUrl.ts](../extension/src/serverUrl.ts)) accepts http and https only, with no credentials, query or fragment; it drops trailing slashes and keeps a base path. Reason: one build serves every core (a laptop, the VM over the private network, a port other than 8080). A build-time URL would need one zip per server, and the owner would have to rebuild to move a core.

Runtime permission flow: Connect first asks the browser for the origin pattern `<origin>/*` ([extension/src/sidepanelBoot.ts](../extension/src/sidepanelBoot.ts), `onSignIn`). The request is the first awaited call, so it stays inside the click. A declined request saves nothing. Then the background `signIn` ([extension/src/backgroundBackendSignIn.ts](../extension/src/backgroundBackendSignIn.ts)) probes `GET /v1/health/deep` (the kata health document, or the error text), runs the browser OIDC sign-in (tokens to the token store) and saves `{baseUrl}`; no enrolment code. A failure after the grant removes the new origin, unless it is the current session's origin. Change server grants the new origin first and removes the old one after the new session is saved. Disconnect removes the origin and clears the session. Removing the origin in the browser UI drops the panel back to first run (`permissions.onRemoved`).

No default server: a fresh install has no saved session and no granted origin. The panel shows the sign-in form only, with no URL filled in.

Bridge lifecycle: the bridge script `bridge.js` is registered with id `kata-bridge` for `<scheme>://*/c/*` of the saved origin ([extension/src/bridgeRegister.ts](../extension/src/bridgeRegister.ts), `bridgeMatchPatterns`, `registerBridge`). It is re-synced on install and browser start (`wireBridgeRegistration`) and after sign-in and disconnect (`syncBridge`). It is unregistered when no session is saved or when the origin permission is removed. The exact origin is still checked at runtime in `runBridge`.

Gecko id: `kata@kata.invalid` (a reserved domain, so it never collides with a real add-on), set in [extension/build/manifest.mjs](../extension/build/manifest.mjs). The minimum stays 128.0. Change the id only together with the Firefox add-on listing.

Version source: `KATA_EXTENSION_VERSION` when set (it must be `x.y.z`, else the build fails); otherwise the `version` of [extension/package.json](../extension/package.json) ([extension/build/build.mjs](../extension/build/build.mjs)). The manifest version is stamped by the build, never read from the base file.

Health route: the first-run probe calls `GET /v1/health/deep` ([extension/src/coreClient.ts](../extension/src/coreClient.ts), the unauthenticated deep check). A network failure or timeout and an answer that is not the kata health document are separate errors, so the panel shows which one happened.

Release assets: a `v*` tag runs [.github/workflows/release-extension.yml](../.github/workflows/release-extension.yml). It runs the extension tests, builds both browsers, writes `kata-extension-<version>-firefox.zip`, `kata-extension-<version>-chrome.zip` and `SHA256SUMS`, and attaches them to the GitHub release for the tag. The workflow does not create the release; the pipeline does. The actions are pinned by major tag (`@v7`), the same as [.github/workflows/ci.yml](../.github/workflows/ci.yml). Reason: one unbranded build per browser serves every server, so the owner installs the zip and types the server URL.

Limit: none of these flows is tested in a real browser. Not covered: the origin permission prompt, the `kata-bridge` registration and the course-page bridge. Vitest checks them with fake browser APIs (`extension/tests/`); the browser tests load the built extension but do not drive a real core through these steps.

## Course limit default lives in the example config

`trainer.max_courses_per_user` defaults to 10 only in [config/kata.example.toml](../config/kata.example.toml) (and its copy [deploy/kata.host.toml](../deploy/kata.host.toml)). [core/kata_core/config.py](../core/kata_core/config.py) holds no default. `MAX_COURSES_UNLIMITED = 0` is the single named constant for the unlimited value; the negative check and the later API route use it. Deviation from the brief, which asked for a named constant for the default: the config file is the one default home, as the other `[trainer]` keys are. Values must be integers; a negative value, a string, a bool or a float raises `ConfigError` at startup, from file or env override.

Reason: one default home keeps the example and the host config in sync (the host file copies the example by hand, its header says so). A second default in code would drift from both.

Limit: the course limit is only validated here; no route enforces it yet (later task).

`POST /v1/courses` enforces the limit now.

## Course limit and unique names

A user holds at most `[trainer] max_courses_per_user` courses. The default, 10, is set in [config/kata.example.toml](../config/kata.example.toml) (and [deploy/kata.host.toml](../deploy/kata.host.toml)); 0 means unlimited. Deviation from the brief, which asked for a named constant: the default lives in the config file, as recorded in "Course limit default lives in the example config". The only named constant is `MAX_COURSES_UNLIMITED = 0` ([core/kata_core/config.py](../core/kata_core/config.py)).
- Limit: `POST /v1/courses` answers 409 `course_limit` when the user already holds the limit ([core/kata_core/api/routes/courses.py](../core/kata_core/api/routes/courses.py)). The count includes every status, so a failed course keeps its slot until it is deleted.
- Unique names: a title is unique per user after normalisation (lower case, trimmed, runs of whitespace as one space). A duplicate answers 409 `course_name_taken`. The check is `title_taken` ([core/kata_core/trainer/store.py](../core/kata_core/trainer/store.py)); the unique index `course_user_id_title_norm_uidx` ([core/migrations/0014_course_unique_title.sql](../core/migrations/0014_course_unique_title.sql)) backs it, and a race that the check misses maps to the same 409 (`DuplicateCourseTitle`, [core/kata_core/trainer/store.py](../core/kata_core/trainer/store.py)).
- Empty titles: an empty or whitespace-only title answers 422 `course_title_empty` (`_check_title` [core/kata_core/api/routes/courses.py](../core/kata_core/api/routes/courses.py)) before any write. The new 409 and 422 bodies are `{"code", "message"}` in `detail`; the 404 `course not found` keeps its plain text.
- Course titles are unique per user after normalisation, enforced by the index in migration 0014.
- Race: the count and the insert run under a row lock on the user (`lock_user` [core/kata_core/trainer/store.py](../core/kata_core/trainer/store.py)), so two creates of one user cannot both pass the limit.
- Delete: `DELETE /v1/courses/{course_id}` (204) frees the slot and the title. The side panel asks for a second click ("Confirm delete") first; the server does not ask.
- No rename route: a title is set at create and kept. A rename would need the same unique check; it is not built.
- Panel: the side panel shows "n of limit" when the limit is above 0, and a create form. A failed create shows the text from `courseErrorText` ([extension/src/coreClientCourses.ts](../extension/src/coreClientCourses.ts)).

Reason: each course runs a generate job and a build job, so the limit caps that work per user; unique titles let the list tell courses apart.

Limit: the limit and the title rule are checked by the API tests and the Vitest panel tests with fake browser APIs; no real browser run drives them.

## Local models through a worker on the user's GPU machine

- The worker is user-side. It pulls jobs from core over plain outbound HTTP, and core never needs its address (see "Worker link"). For local models, one worker runs on the GPU machine next to Ollama and talks to `127.0.0.1`. The Ollama port and the model-host info service port both come from settings. The web server never reaches the GPU machine, so it needs no network grant to it.
- It is the same worker program as on the web server, with its own device token for the user. The web server's worker stays for cloud jobs.
- The extension is the single entry point, meaning whichever client the user runs (browser extension or VS Code extension). Both use the same core control jobs. A browser cannot run `modelctl`, and core is remote, so control goes client, core, job queue, GPU-machine worker, `modelctl`. Control jobs: `modelhost.up`, `modelhost.use`, `modelhost.measure`, `modelhost.status`.
- Permissions: the worker runs as the normal user that owns the model-host folder and its `data/` (this avoids root-owned `data/` errors) and is in the docker group; it never runs as root. It accepts a fixed allow-list of subcommands with validated arguments, never a shell string. A control job runs only for the user whose device token the worker holds.
- kata never calculates what fits. It asks `GET /capabilities` and reads `schema` 2: `fits_alone` is the measured answer and `fits_together` the measured pairs. `null` means unknown, never "fits". `kata-l` and `kata-m` never fit together, so the scheduler swaps them.
- Cloud turns on when its token is configured (see the routing entry). The per-repository code opt-in stays for now.
- No machine-specific numbers (sizes, headroom) appear in code, docs or tests.

Reason: the GPU machine sits behind the user's own network, so it must reach out; keeping one worker program and one job queue avoids a second control path.

## Review is self-rating, with "Quiz me"

No "due" concept and no "you missed this" nagging: progress and velocity are the signals. Review is self-rating: the three buttons (Known, Learning, New) set the state directly (today `setConcept` in [extension/src/background.ts](../extension/src/background.ts)). "Quiz me" gives up to 5 prefilled questions for one topic. A correct quiz answer moves New up to Learning. Open: which concepts Review lists when nothing is due.

## Mark known after a quiz

The result screen of a choice quiz (page, track and Library) offers a "Mark as Known" button for each concept the answers named, so the owner can confirm and the system holds that state with source `user`. Quiz me on the card has no such button. A right answer alone moves only New to Learning.

## Quiz questions belong to the user who asked for them

A quiz question belongs to the user whose request made it (`owner_user_id`). The mini quiz serves only the caller's questions from the caller's trusted sources. An old question without a known owner is kept but never served. A page or track quiz with no matching material says so and never falls back to other questions. Reason: a question made for one user must not show for another, and a quiz that finds no page material must not pass off other material as the page's.

## Knowledge sources for quizzes 

the owner's own materials are not enough for quiz questions, so kata needs a source of general knowledge. The first option was the model's own knowledge or fetched reference sources, to decide with a research pass. Untrusted-text rules apply to anything fetched. Owner decision 9 (section "Owner decision 9: a scanned page is a quiz source for practice") adds the scanned page as a source for practice; exam mode does not read page rows yet; the page is not fetched.

## Sorting in lists

Lists in the UI (concepts, topics, lists, courses, tracks, sources) offer sort by name, added date, last viewed, and relevance (kata decides from the tracks), each in direct or inverse order. Backend: added date and last viewed fields, and a relevance score from tracks. Review lists concepts as a tree the owner picks from, with these sorts; nothing is pre-selected.

## Offline marking with a persistent queue

Marks made while the server is down show at once with a "not synced" dot. They are stored in the extension's `storage.local`, so they survive browser close, restart and page switch, and are sent in order when the server answers. The connection indicator shows the count ("server down, 3 not synced"). A queued user mark wins over a trainer update.

## Settings page

The settings page holds the connection and sign-out, the auto-scan site list with remove, jokes (on/off, frequency, source), and appearance. Server down disables Scan, Quiz and Generate. Signed out shows only the sign-in form.

## Quiz question sources

Reference sources give better quality than the model's own knowledge; the model only writes questions from fetched text. Pipeline: core fetches (not the model); allowlisted domains only; plain text kept; size cap; no link following; private and internal IP addresses blocked (SSRF). The model gets the text as marked data, with no tools, no keys and no access to marks. Its output is strict JSON (question, 3-4 choices, answer index, source quote); core rejects other shapes, URLs and over-long text. Grounding check: the quote must appear verbatim in the fetched text. The extension renders with `textContent` only. Model choice reuses the existing routing (a job type plus a setting). Questions are cached per source. Open: the owner's sign-off wording on the model setting. Owner decision 9 (section "Owner decision 9: a scanned page is a quiz source for practice") adds the scanned page as a source; it needs no fetch and no model call.

## Allowlist tiers for reference sources

Tier 1, authoritative (RFCs and standards, official product docs, the owner's own materials): practice and exams. Tier 2, general reference (Wikipedia and similar, pinned revision, cached): practice only, labelled "general reference", never exams. Defaults are seeded as data, removable in Settings. The owner adds domains per area in Settings; they land in Tier 2 with a warning and can be promoted by hand. Only free sources that read without an account; no paid or paywalled sources. Each default source's licence is checked before it is listed. Wikipedia (CC BY-SA) needs attribution and a link. Quotes are short, with a link; full text is never stored or republished.

Owner answer 2026-12-12: the allowlist is seeded with official documentation sites (tier 1, for example MDN and docs.python.org). The seeded defaults are kept as data, not only in code, and the owner can remove any of them in Settings. Any other source is untrusted until the owner trusts it. Owner decision 9 (section "Owner decision 9: a scanned page is a quiz source for practice") makes a scanned page a tier 1 source for practice; exam mode does not read page rows yet (tier 1 is the tier exams accept); the tier 2 rule here is unchanged.

Scope decision for the quiz sources stage: no web search backend is built. A source request for an unknown host becomes a pending request. The owner trusts or removes it in Settings, Allowed sources; nothing is fetched before the owner trusts it. The allowlist is seeded data, removable in Settings (owner answer 2026-12-12).

## Isolation of fetch and document reading

Fetch and HTML run with no container: a separate low-privilege process, no secrets, SSRF block, caps. The PDF and image reader runs in a sandboxed container (no network, read-only filesystem, no keys, file in and text out), built with that reader.

## Ladder belongs to dojo

The review ladder belongs to dojo. Kata has no due concept and does no scheduling for the ladder; ruling 48 ("does no scheduling") is replaced for goals and reminders, see "Scheduling and reminders: the roadmap replaces ruling 48". At course generation a concept's mark picks its starting rung: new gives the first rung, known is left out, learning gives the default rung, which the owner can choose per course. Verified in dojo-kit (see the dojo-kit facts entry below): the starting rung is a dojo stage number, not "3 to 7 days".

## Starting rung for learning concepts

One setting on the Generate course screen, "Learning concepts start at" (default: the 3-7 day rung in the first draft; to be a dojo stage number per the facts entry below). It applies to the whole course. A single concept can be changed afterwards in the course preview.

## Jokes and focus mode

Jokes default ON, at most once per 2 hours, never during a quiz, while marking, or in focus mode. Settings: off switch, interval, and source. Focus / Exam mode is one manual toggle button (floating card and panel). While on there are no jokes, no pin nudges, no inline quiz offers, no page highlights and no inline mark buttons (marking is off). Scanning still works and its results show only in the panel. The connection indicator stays. Focus mode ends by itself after a chosen time (default 3 hours) so it is not forgotten. Exam mode is not auto-detected. The "This is exam results" button records an exam result on the track goal. Open: option A (record only) or B (record plus per-domain proposals). Advice: build A first.

## Exam results

The owner wants option B: record the result (date, pass/fail, score) plus optional per-domain scores. Kata proposes moving concepts of weak domains from Known to Learning, and the owner confirms each one. Build order: record first, then per-domain proposals. This needs a mapping from exam domains to areas, topics or concepts. Where no mapping exists, the owner picks topics by hand. Open: where the domain list comes from.

## One Summary button

The floating card has ONE "Summary" button. Its view holds both the knowledge summary and the page text summary, each labelled. The glossary ban on a bare "Summary" applies to text that does not say which view it means.

## Concepts and aliases (past decision, superseded)

Superseded in part by "concept-matching: name merging moves to the match job": the scan's resolve step still adds a private alias for a label-variant word; name merging by match runs in the `scan.match` job.

A segment-level term that only combines two concepts is not a concept of its own. SYN and ACK stay separate concepts, because each is one flag and ACK recurs in every later segment. "SYN-ACK" and "Three-way handshake" are one concept, Three-way handshake. "SYN-ACK" is an alias: it highlights on the page and opens that concept. Consequence: SYN-ACK cannot be marked Known alone. Concept extraction merges aliases into one concept. This applies to the prototype sample, the glossary (term Alias) and the backend concept extraction.

Backend: topics have aliases (`topic_aliases`, [core/kata_core/storage/taxonomy.py](../core/kata_core/storage/taxonomy.py)); concepts get the same: a per-concept alias list (case-insensitive lookup, shared or private like topics). Extraction returns the canonical name plus alias words and merges them into the existing concept. The scan output carries the written word plus the concept id.

## Concept identity is area, topic and name

A concept is identified by area, topic and name together. The same word under a different area or topic is a different concept with its own mark. Scan first classifies the page into area and topic (candidates: the user's existing taxonomy, then new ones), then extracts concepts and resolves aliases within that area and topic. When the model cannot decide, the hover menu shows "Which one?" with the candidates, and the pick is remembered for that page's topic. The menu item "Not this meaning" reassigns a highlight to another concept and teaches the alias. Backend: unique key (area, topic, name); alias unique per (area, topic); page classification cached per page; classification is the first model step of a scan and needs an evaluation set. This supersedes "topic only groups" where identity is concerned: a topic still does not decide block state.

## Concept aliases are unique per topic and owner

Table `concept_aliases` (migration [core/migrations/0015_concept_model.sql](../core/migrations/0015_concept_model.sql)) holds alternative names of a concept, with the concept's `topic_id`. Lookup is case-insensitive. An alias is unique per topic and owner; a shared alias has no owner. `resolve_concept` ([core/kata_core/storage/concept_aliases.py](../core/kata_core/storage/concept_aliases.py)) maps a word to one concept of a topic: the caller's own match beats a shared one, and a label beats an alias. Reason: concept identity merges an alias into one concept, so a word must resolve to one id within its topic.

## Concept identity is area, topic and name on the concept row

The `concepts` table keeps the identity of a concept: the name is `label`, the topic is `topic_id`, the area is the category of that topic, and the owner is `owner_user_id`. No migration moves the identity. Reason: a second identity table would hold the same three values twice.

## Concept definition, last view and ignore

Migration 0015 adds `concepts.definition` (empty by default), `concepts.added_at` and `concepts.last_viewed_at`. The definition and the last-viewed time sit on the concept row, so every user who sees the concept sees the same values. Ignore is per user: table `concept_ignored` hides a concept from that user's lists and keeps its marks. Hard delete removes a concept the caller owns, with its marks, aliases and ignore rows; a shared concept gives 403. Reason: ignoring separates "Ignore from now on", which keeps data, from "Delete", which removes it.

## Sort fields and derived block state

The sort fields of list sorting are name, added date, last viewed and relevance, each `asc` or `desc`. A concept never viewed sorts as the oldest time. Relevance is the sum of `priority + 1` over the caller's active tracks whose modules cover the concept; paused and dropped tracks add nothing ([core/kata_core/storage/concept_rank.py](../core/kata_core/storage/concept_rank.py)). The state of a block comes from its concepts' marks: all new or unmarked gives `new`, all learning gives `learning`, all known gives `known`, anything else gives `mixed`. A topic never decides a block state. Reason: the block state must follow the concepts a user marked, not the grouping.

## Topic data becomes concepts

Migration [core/migrations/0016_topic_to_concept.sql](../core/migrations/0016_topic_to_concept.sql) copies data only. Each topic with a known mark or an alias gets one concept with the topic's name, known topic marks become known concept marks, and topic aliases become concept aliases. The visibility rule of the topic code applies: a private row moves only for its owner. Every insert has an `ON CONFLICT` guard, so a rerun adds no rows. Topic tables and the topic routes stay. Reason: the copy lets the concept routes read the existing marks while the old routes keep working.

## dojo-kit facts

Verified in the dojo-kit docs. The default review ladder is 0, 1, 5, 10 and 30 days (5 stages; `DEFAULT_LADDER` in dojo-kit's `srs/mod.rs`, not in this repo; per-unit override via `srs.ladder`). Stages are numbered, not named. A unit counts as learned at stage 4 (dojo-kit's `docs/AUTHORING.md`, not in this repo). The known signal is the placement answer known or again (dojo-kit's ARCHITECTURE.md, `applyPlacement`) and the session setting `knownDistinct`; there is no other known status. No separate exam question pool is documented: `examOnly` units and `poolAspects` topics are different features. Effect on ladder and starting rung: the starting rung at course generation is a dojo stage number, not "3 to 7 days". exam support needs a dojo change or a kata-side exam flow.

## Scan merges aliases into one concept (past decision, superseded)

Superseded by "concept-matching: name merging moves to the match job": merging by match replaces this step.

A word that the page uses for a concept already known under another name is an alias, not a second concept. The extraction step returns the canonical name and the alias words, and merges them into the existing concept of that area and topic. The scan output carries the written word and the concept id. Reason: one concept has one mark, so "SYN-ACK" and "Three-way handshake" cannot disagree about whether the user knows them.

## Scan identity is area, topic and name, classified first

The scan classifies each page into area and topic before it extracts concepts. The candidates are the user's existing taxonomy first, then new names. The classification is cached per page, so a page is classified once and a rescan of the same page reuses the result. Aliases are resolved only inside the area and topic found by the classification. Reason: the same word in another area is another concept with its own mark, so resolution must not cross areas.

## Scan quality: evaluation set and pass bar

The classification step has a fixed evaluation set of labelled pages and a pass bar that the run must meet before the classification is used for a page. The set and the bar live in the repository next to the scan tests, so a change to the classifier is checked against the same pages every time. Reason: a classifier that drifts without a test shows up first as wrong marks for the user.

## Rescan keeps marks by concept id

When the page changes, the extension runs a concept scan again and keeps every mark by concept id. A concept that disappears from the page keeps its mark; a concept that is new on the page starts as New. Reason: the mark belongs to the concept, not to the position of the word on the page.

## Teachable-content check before a concept is kept

The extraction step drops a candidate that is not teachable content, such as a menu label, a navigation word or a line of page chrome, before the concept is stored. The check runs on the extraction output in core, not in the extension. Reason: a concept the user cannot learn from the page only fills the review list.

## "Which one?" and "Not this meaning" behaviour

When the model cannot pick one concept for a highlight, the hover menu shows "Which one?" with the candidates. The user's pick is remembered for that page's topic, so the same page does not ask again. The menu item "Not this meaning" moves the highlight to another concept and records the alias, so the next scan of the same word picks the right concept. "Not this meaning" shows only when a definition is present. Reason: the choice is taught once and used by every later scan.

## Named lists hold concepts for a future course

A named list is temporary storage of concepts that a person gathers from many pages before making a course. One page is not enough for a course. Each user has many lists, each with a unique name; a list can be renamed and deleted, and a concept can be removed from it. Adding a whole topic adds all its concepts at once. A list is separate from a course and from a track: it works without any track. Generating a course from a list keeps the list. Deleting a list keeps the courses made from it. Tables `concept_list` and `concept_list_item` (migration 0019) hold the lists and their concepts; the routes are under `/v1/lists`. Reason: the scan result offers "Add to list", so the list is the place where concepts gather before a course exists.

## Track goals, sources and velocity

A track holds several goals; each goal has its own progress. Progress is the known concepts divided by the concepts of the goal, read from the concept marks. A goal takes several sources (pasted text, file, current page), and a source links concept ids to the goal; more sources can be added later. Velocity is the concepts gained per day over the window `planning.velocity_window_days`. Pace is `slow`, `ok` or `fast` against the deadline, with a projected finish date; a goal without a deadline gives no warning. Reason: the owner reads progress and velocity as the only signals. Image content of a PDF needs a vision model and a cost check, so it is not read yet.

## Regenerate replaces the course in place

Regenerating a course keeps its id and adds one to its `version` (migration 0021, first version 1). It does not add a course row, so the course limit is not used up. The preview shows what carries over (concepts not yet known, with their marks), what is added (new gap concepts) and what is dropped (concepts now known or no longer visible). Regenerate is refused with 409 `course_busy` while the course is queued, generating or building. Reason: the owner does not want many courses for one subject.

## Start rung is a dojo ladder stage

(owner). The ladder belongs to dojo: stages 0, 1, 2 and 3 are the review stages at 0, 1, 5, 10 and 30 days. Stage 4 means learned and is never a start rung. Kata keeps no schedule. At course generation a new concept starts at stage 0, a learning concept at the course's `learning_rung` (default `trainer.learning_start_rung`, a stage from 0 to 3), and a known concept is left out. The `learning_rung` is chosen per course at create or from-list time. Reason: dojo stages are numbered, not named, so kata passes the stage number and not a duration.

## Quiz pool sources and allowlist tiers. Reference sources give better quality than the model's own knowledge, so the model writes questions only from fetched text. Pipeline: core fetches the source, not the model. Only allowlisted hosts, matched exactly over https on the default port; plain text kept; size cap; no link following; private and internal addresses blocked (SSRF). The model gets the text as marked data, with no tools, no keys and no access to marks. Its output is strict JSON (question, 3 or 4 choices, answer index, source quote); core rejects other shapes, URLs and over-long text. Grounding check: the quote must appear verbatim in the fetched text. The extension renders with `textContent` only. Questions are cached per source.

Tiers:

- Tier 1, authoritative (RFCs and standards, official product docs, the owner's own materials): may back practice and exams.
- Tier 2, general reference (encyclopaedic pages, pinned revision, cached): practice only, labelled "general reference", never exams.
- Defaults are seeded as data, removable in Settings (seed list: `DEFAULT_SOURCES`). A domain the owner adds is always tier 2, with a warning. Nothing in the input promotes it to tier 1; promotion is by hand only.
- Only free sources that read without an account. No paid or paywalled sources.
- Quotes are short, with a link and the licence. Full text is never stored or republished.

Default sources and licences (for owner confirmation; each licence page is the reference for its row):

| Host | Tier | Licence | Licence page | Attribution |
|---|---|---|---|---|
| datatracker.ietf.org | 1 | IETF Trust Legal Provisions | https://trustee.ietf.org/license-info | not required |
| docs.python.org | 1 | Python Software Foundation License | https://docs.python.org/3/license.html | not required |
| developer.mozilla.org | 1 | CC BY-SA 2.5 | https://creativecommons.org/licenses/by-sa/2.5/ | required, with a link |
| en.wikipedia.org | 2 | CC BY-SA 4.0 | https://creativecommons.org/licenses/by-sa/4.0/ | required, with a link |

Every source row records its licence; a source without one is refused. A user domain has no published licence and records "not recorded: user domain, no published licence".

## Quiz answers stay out of the stem. Quiz questions must not contain or imply the answer. Generator rule: answer words and obvious derivations must not appear in the question stem. The check runs after the grounding check. The answer index is stored in core only; the client never sends it, and `GET /quiz/mini` returns no answer index. A mini quiz gives at most 5 prefilled questions.

## Quiz model setting uses routing task class quiz_generate. The model step for questions reuses the existing routing: the job kind `quiz.generate` runs in the task class `quiz_generate`, and its provider chain comes from the routing setting. No new setting key. The worker handler for `quiz.generate` and its output hook exist. The cloud gate: `quiz.generate` is in `JOB_KIND_CLASS` (`core/kata_core/jobs/needs_cloud.py`), so the job-kind refusal applies to it. Open: the owner's sign-off wording for the model setting in Settings.

## Fetch runs in the job runner process. `quiz.fetch` is a job handler, found by the job runner through the job registry. The handler checks the URL against the allowlist, fetches the source with the size cap and the SSRF block, stores it, and queues `quiz.generate`. The model call runs later as its own job. The separate sandbox for document reading is a separate step; the PDF and image reader runs there.

## Exam results are imported with a confirm step

Dojo course exams run in dojo. Kata only imports results, from dojo and from page exams, and each import waits for a confirm step before any concept is marked Known. Kata does not author exams. No dojo-kit change is needed. The exam rule holds: exams use tier 1 sources only.

Dojo placement experiment (code removed as unused). A confirmed result writes the placement answer "known" for the confirmed concepts' course items into the progress document, through the progress store. When the course has no stored progress document, the write is skipped. Not yet run against a live dojo; the code and its tests were removed.

## Exam domain mapping is not built. Kata does not map exam domains. An import matches each result to concepts per concept, using the course item ids. Reason: the import needs no domain list, so a second taxonomy waits until the owner needs one.

## Document reading runs in a sandbox, text only to core. The reader parses PDFs and images inside the sandbox (no network, read-only filesystem, no keys; file in, text out). The vision model runs outside the sandbox. Core gets text only: the result stores the text, the page count or a failure code, and the uploaded bytes are removed once the job is done. `[reader] enabled` is false until the owner turns it on; the upload route answers 409 `reader_disabled` before it reads the body.

## Jokes are a core-only job with server-side sources. The source list is server-side (`JOKE_SOURCES`); a client names a source id, never a URL. The `jokes.fetch` job runs in core only, through the hardened fetch (size and time caps, SSRF block, joke content types). The sanitiser makes plain text and cuts it to the joke cap. Served jokes come from the cache through `GET /jokes/next`. Joke text never reaches a job payload or a prompt. The cache refills at most once per refill interval per user.

## Page summary cache per url and text hash. A summary is cached per `(url, text_sha256)` and shared by all users. A changed page text is summarised again. The page text is hashed and never logged.

## Review API and offline mark queue. The review screens are separate.

The review routes are read-only: `GET /v1/review/tree` (areas > topics with new, learning and known counts) and `GET /v1/review/concepts`. Both filter by `q`, repeated `state` and `ids` ([core/kata_core/api/routes/review.py](../core/kata_core/api/routes/review.py)). The concept list sorts by `name`, `added`, `viewed` or `relevance` ([core/kata_core/storage/concept_rank.py](../core/kata_core/storage/concept_rank.py)), the same sort as `GET /concepts/sorted`. A concept with no mark counts as `new` ([core/kata_core/storage/concept_rank.py](../core/kata_core/storage/concept_rank.py)). The extension client has `reviewTree` and `reviewConcepts` ([extension/src/coreClient.ts](../extension/src/coreClient.ts)).

The extension offline queue was a list of pending topic ids under `kata.pending`. It is now an ordered queue of marks, topic or concept, under `kata.markQueue` ([extension/src/offlineQueue.ts](../extension/src/offlineQueue.ts)). The legacy list is read once and converted, then removed ([extension/src/offlineQueue.ts](../extension/src/offlineQueue.ts)). A bad entry is skipped, and a mark made during a flush stays queued.

Before OIDC, the sign-in code the extension asked for was an enrolment code. The admin CLI `enrol` command printed it once ([core/kata_core/auth/admin.py](../core/kata_core/auth/admin.py); enrolment is removed, sign-in is Pocket ID OIDC).

Focus mode auto-end default is 3 hours. Design only.

The OpenAPI schema is committed to [docs/openapi.json](openapi.json). It is exported by [core/kata_core/api/openapi_export.py](../core/kata_core/api/openapi_export.py) (`schema_text`), and a test fails when the file drifts from the app.

## Extension UI is plain DOM TypeScript built to the approved design

The extension UI (48 screens) is built as plain DOM TypeScript under `extension/src/ui/`, with no framework. Every user-facing string comes from [extension/src/ui/strings.ts](../extension/src/ui/strings.ts), pinned to the screen inventory. Panel screens are drawn only through the registry `SCREENS` in [extension/src/ui/panel/screens.ts](../extension/src/ui/panel/screens.ts). The old static mockups, their CSS tokens and their checker tests were removed. Module map: [modules/extension.md](modules/extension.md).

## Generic model names, OpenAI-compatible provider and vision flag. Three decisions:

- **Address safety.** `[provider_openai] base_url` is set in the host config only and is trusted; no private-address check is made on it. The private-address block stays on page and quiz fetches. Code: worker/kata_worker/providers/openai.py.
- **Vision flag.** `vision` is a key of each provider section (`[provider_local]`, `[provider_anthropic]`, `[provider_openai]`), not of each model. Default `false`. No auto-detection. The reader refuses a non-vision model and says so.
- **Literal model name scope.** A `[routing]` chain entry resolves in order: literal `model_name` of a provider section, then the generic names `cloud` and `local` through `[models]`, then a provider name. The literal check covers only the configured `model_name` of each provider; no other string counts as a model name. Code: `resolve_entry` in `worker/kata_worker/providers/models.py`.

Config: [configuration.md](configuration.md), section Models: generic names, provider sections and vision.

## Exam mode: no question text stored

. The recorder reads the question, the choices and the owner's pick, and sends them to the analysis. The question text is transient: it is never saved in a table, a log or a response. Only derived data is kept: concept ids, topic ids, proposed concept names (capped and sanitised) and an outcome per question. Design: [docs/modules/core.md](modules/core.md).

## Exam mode: routing and cloud policy follow today's flags

. The analysis uses the model routing and the cloud policy flags that exist today: the local model first, and a cloud call only when the policy for the task class allows it. The analysis is silent: nothing is shown, hinted or marked while the mode is on. This amends the rule that no model call runs while the mode is on.

## Exam mode: no site rule

. The owner decides where to turn the mode on and carries that responsibility. Kata does not detect, mark or block exam sites.

## Exam mode: ends by button or idle timeout

. The mode ends by the end button, or by an idle timeout (proposed: 3 hours) so a forgotten mode ends itself.

## Exam mode: pin dot is the only marker

. A small dot on the floating pin shows that recording runs. Nothing else appears on the page.

## Exam mode: owner picks topics by hand

(open domain mapping, fallback chosen). No exam domain list is imported. The owner picks the topics of an exam by hand.

## Exam mode: weak points are proposed, then confirmed

. A concept kata already knows gets "Needs practice" (item 36 of the extension UI spec). A concept kata does not know yet is only proposed after the mode ends. The owner confirms each proposal; no concept is created on its own.

## Exam mode: analysis lane

Core has no model access, so every model call runs in the worker through the router. The question payload is not written to the jobs table, because a payload row, its WAL and its backups are storage. Analysis requests go through a process-local in-memory lane in core: [core/kata_core/exam_mode/lane.py](../core/kata_core/exam_mode/lane.py), guarded by a lock, with an injected clock. Items are leased to the worker; a failed or expired item is re-queued once. A restart of core drops queued items; their signal rows stay `pending` and count as not analysed. Worker handler: [worker/kata_worker/handlers/exam_mode_analyse.py](../worker/kata_worker/handlers/exam_mode_analyse.py).

## Exam mode: task class exam_analyse is local first, cloud last

`exam_analyse` is a new task class. Routing runs local first; the cloud is the last fallback and is active only when a cloud key is set. The class is listed for the local provider and, as the last fallback only, for the cloud provider. The owner enables the cloud fallback by setting its key and editing the policy flags; code never does. A signal that the cloud policy refuses gets status `skipped` and no lane item. Config: [config/kata.example.toml](../config/kata.example.toml), [docs/configuration.md](configuration.md).

## Exam mode: settings in section exam_mode

A new section `[exam_mode]` holds `idle_timeout_seconds`, `analysis_lease_seconds`, `lane_max_items`, `max_question_chars` and `max_name_chars`. Each key has a row in [docs/configuration.md](configuration.md). The extension never hard-codes the timeout: session replies carry `idle_timeout_seconds`.

## Exam mode: tables

Migration [core/migrations/0025_exam_mode.sql](../core/migrations/0025_exam_mode.sql) adds three tables and changes no other table: `exam_mode_session` (one open session per user), `exam_mode_signal` (one row per captured question, with status, topic, concept ids, proposed names and outcome, and no text column) and `exam_mode_proposal_decision` (one confirm or dismiss per proposal key). The table names carry the `exam_mode_` prefix, so they never mix with the course exam tables.

## Exam mode: outcome without answer key

The model judges the owner's pick against the question: `likely_right`, `likely_wrong` or `unsure`. `unknown` means not analysed. A weak point is a concept with at least one `likely_wrong` or `unsure` signal. The result screen labels these as suggestions. Kata has no answer key and gives no score of its own.

## Exam mode: lazy idle end

Idle means no signal for `idle_timeout_seconds` since the last activity. Core ends an expired session lazily: on every session read, signal post and start. The end time is the last activity plus the timeout, and the end reason is `idle`. A signal to an ended session gets 409. A repeated signal position returns 200 and changes nothing. The extension clears its flag when it reads the session as expired.

## Exam mode: mode flag and gate

One flag in the extension's local storage holds the session id, the start time, the last activity and the idle timeout. No text is stored in it. A gate wraps the background backend once at the entry point, and every method that starts a scan, hint, quiz, summary or model job returns an empty or no-op answer while the flag is on. The content side reads the same flag for highlights, overlays and the quiz pin. A gate test asserts no core call and no page highlight while the flag is on.

## Exam mode: capture and extension queue

A generic reader turns the page into a question, choices and pick, or reports `unreadable`. It runs only while the flag is on. The content script sends the reading to the background and never waits for the analysis. The background keeps an in-memory queue: one post per reading, one retry on a network error or a 5xx other than 503, then drop. The queue never writes to storage and never logs the text.

## Exam mode: proposals

Proposals are shown only after the mode ends. They group analysed signals with a weak outcome by key: a concept id, or a proposed name with its topic. Topic matching during analysis is read-only. Confirm sets the concept to learning with source `user`, and creates a proposed concept only when it is still missing. Each confirm or dismiss stores one decision row, so a second call returns the stored decision and creates nothing.

## Exam mode: strings owner step

New UI strings are added to the screen inventory and the string table only after the owner approves them.

## Learn platform: one sign-in method (Pocket ID OIDC)

Pocket ID OIDC is the only auth method for kata: browser sign-in in the extension, and client-credentials tokens for machine callers (worker, term, learn calls). Device tokens, enrolment codes, `POST /auth/enrol` and the admin `enrol` command are removed. Reason: kata and learn-platform share one identity provider, so a user has one login. Limit: the first interactive sign-in of an unknown subject creates its user row.

## Learn platform: learner id is the OIDC sub

A kata user is identified by the OIDC `sub` claim, stored in `users.oidc_sub` ([core/migrations/0026_oidc_publish.sql](../core/migrations/0026_oidc_publish.sql), unique). Calls to learn-platform send that `sub` as the learner id (`user`); kata never invents a learner id. A user with no `oidc_sub` gets 404 on topic stats. Reason: learn-platform keys progress by the same subject as Pocket ID.

## Learn platform: machine routes list

A machine (client-credentials) token has the `sub` prefix `[oidc] machine_sub_prefix` (default `client-`) and may call only the routes in `[oidc] machine_routes` (default `jobs.pull`, `jobs.result`, `jobs.output`, `jobs.fail`, `events.ingest`). Every other route answers 403 to a machine token. An empty `machine_sub_prefix` refuses every bearer. Reason: only these routes are open to machine callers; every other route stays user-only. Limit: a new machine route is a config change plus a code review, not automatic.

## Learn platform: publish seam (course.publish)

Kata no longer builds courses. The `course.generate` output hook stores the drafts and queues `course.publish` ([core/kata_core/trainer/publish.py](../core/kata_core/trainer/publish.py), `KIND`). That job PUTs the course source to learn-platform, then polls the platform build and mirrors `publish_state` (`queued`, `building`, `ready`, `failed`). The dojo build (`course.build`, the dojo CLI adapter, signed open links and `GET /c/{token}/{path}`) is removed. With `[learn_api] base_url` empty nothing is queued. Reason: learn-platform builds and serves courses; kata keeps only the link to them. Limit: a course shows as published only after the platform reports `ready`.

## Learn platform: open_url is set only when ready

A course response carries `open_url` (from `[learn_api] open_url_template`, with `{learn_course_id}` replaced) only when `publish_state` is `ready`; before that it is null. The learn course id is `[learn_api] course_prefix` plus the kata course name. Reason: the link must not point at a course the platform has not built. Limit: the template is a config value; kata does not check that the URL resolves.

## Exam mode: leak tests

Core: a signal with a sentinel question goes through the lane, and every text, varchar and jsonb column of every table, plus the captured logs, must hold no sentinel. Worker: the handler's logs and posted output must hold no sentinel. Extension: the queue and reader never write or log the sentinel.

## Server stops calling models; the add-on makes every model call

The core makes no model call and holds no model key. The worker's `[targets]` table sends each task class to `local` or `cloud`, and both targets are answered by the owner's add-on over the relay ([worker/kata_worker/providers/client.py](../worker/kata_worker/providers/client.py), [worker/kata_worker/providers/router.py](../worker/kata_worker/providers/router.py)). The add-on holds the cloud key and picks the model; the request names no model, provider or URL. Reason: a key on the server would sit where the server and its logs can read it. The relay still passes the request text through the core, so the core holds the text while the add-on answers, never the key. Compat window: the core still accepts the legacy raw `answer` field of a relay result, so an add-on on an older build keeps working; phase 4 removes that field. Limit: a user without an add-on gets `relay_offline` at once, and no job runs on the server instead.

## Course concept start select is shown disabled

The per-concept start select of the course detail is drawn disabled. Reason: the course preview the panel reads has no `start_rung` field, so the choice would have nothing to save. The field is in the core course job payload; it is listed as needs backend and waits for the core to expose it in the preview.

## Start exam opens the course page

The Start exam button of the course detail opens the course page, and the exam runs there. Reason: the course preview has no `exam` flag, and the core has no route that starts an exam run from the panel. The button stays a link to the page until the core exposes the flag; the field is listed as needs backend.

## Track goal sources have no Last viewed field

The track goal sources show no Last viewed field. Reason: the core goal sources route in the track goals code does not return `last_viewed`. The field is listed as needs backend and waits for the core route to return it.

## Exam mode switch sits in the panel header

The exam mode switch is in the panel header, next to the Focus mode button and the Settings button, so that the flag is always one click away. Reason: exam mode is a session state of the whole panel, not of one screen. The switch reads and writes the one stored flag (`ExamModeFlag`).

## Needs-backend field names are reported, not faked

A UI row that needs a core field the API does not return stays recorded as needs backend, with the field name. Current names: `start_rung` (course concept start), `exam` (course flag), `last_viewed` (goal sources), `kind` (ignored concept type tag), `jokeSource` (jokes source choice). Reason: a faked field would show data the core does not hold. The closing report lists each name.

## Exam mode rules are data, served by core

The answer-detection rules (which page elements are the question, its choices and the picked choice) are a JSON list in a file. Core reads that file on each `GET /exam-mode/rules` call. The shipped file is `core/kata_core/exam_mode/default_rules.json`; the owner points `[exam_mode] rules_path` at another file. The extension fetches the list at exam start, stores it under `examModeRules`, and reads with it. It keeps a bundled copy of the defaults for when the fetch fails. Reason: the owner can fix a rule when a site changes its markup, without a new extension release. Core checks the list on load (at most `max_rules` rules, selectors at most `max_selector_chars` characters, no markup or statement separators). A bad file answers 503, and the body does not name the file.

Limit: the bundled copy in the extension changes only in a release, not when the core file changes.

## Exam mode model fallback passes page text through the memory lane

Page text that no rule read goes to the model through `POST /exam-mode/sessions/{session_id}/pages`. The route queues it in the in-memory analysis lane and writes no row; the worker reads it as an analysis item. Reason: a table row for page text would store exam content. The text is never logged and never returned. When `[targets] exam_analyse` is "cloud", the route answers `queued` false and nothing enters the lane. A core restart drops the queued text.

Limit: page text is capped by `max_page_chars`; a longer page answers 413.

## Exam file import: preview in RAM, saved only on confirm

The owner imports an exam file as text. `POST /exam-mode/import` queues the text in the analysis lane and returns a ticket. The worker turns the text into questions, and core holds that preview in the RAM `PreviewStore`. `GET /exam-mode/import/{ticket}` returns the preview until its TTL (`preview_ttl_seconds`) runs out. Only `POST /exam-mode/import/{ticket}/confirm` writes, with the positions the owner kept, as a finished session. Reason: nothing is stored before the owner has read the preview, and the preview leaves RAM when it expires. A repeat confirm returns the same `session_id`.

Limit: an open exam session blocks confirm (409), so the owner ends the running session first.

## One sort control serves every list

`SortControl` ([extension/src/ui/sortControl.tsx](../extension/src/ui/sortControl.tsx)) is two dropdowns: the key (Name, Topic, Added, Viewed or Relevance, shown per list) and the order (A to Z or Z to A). The same control serves the Scan graph, tracks and courses. Reason: one control with one code path is the only way the card and the panel sort the same way. Courses hide Added, Viewed and Relevance (`COURSE_HIDDEN_KEYS`), because their rows carry no date, view or relevance data; Topic stays on courses.

## Sort row: Scan page leftmost, sort rightmost

The Scan page button sits at the left of the row and the sort dropdowns at the right, on every tab that sorts. Reason: the owner's layout ruling of 2026-12-17.

## Settings buttons wrap at phone width

The Start, Measure and Status buttons of the local model share one `modelhost-actions` row that wraps (`sidepanelLocalModel.ts`, `panelCss.ts`). When the row is narrower than the three buttons, they wrap inside the viewport. Reason: the buttons crowded the right edge; a wrap keeps every label whole at any font size.

## Sign-in keeps the Server URL field and adds a help link

The sign-in screen has the Server URL field only. There is no Code field and no Device label. A help link points to the deployment doc, where the server address is explained. The OIDC sign-in path is unchanged. Reason: the one-field form already passes its test (`test_signin_form_has_one_field`), so the Code and Device fields are not added.

## Course preview removes a course; generate picks a list

The course preview has a Remove button behind a confirm step. It uses the existing delete handler, so it has no new backend call. The course-generate screen has a List select; a course generated with a list is created through the list route. Reason: the owner asked for both; the remove path reuses the list-delete pattern.

## Ignored list shows no kind tag

The graph model (`IgnoredConceptOut`) carries a concept id and a label only, so the kind tag and its code are removed. Reason: a tag with no data behind it is a bug; the `needs backend: kind` marker is gone with it.

## Exam run screen is deleted

`examRun.tsx` is deleted, with its knip baseline line. Exams run in the dojo (decision 58), so no code imports the screen. Reason: the screen had no caller.

## Panel tabs: Today, This page, Goals, Library

Owner answer 2026-12-28 replaces rulings 10, 11 and 14 of the UI redesign, which had separate Courses and Tracks tabs with Lists inside Courses. The panel has four tabs: Today, This page, Goals and Library. The tab ids stay `today`, `scan`, `tracks` and `review`; only the labels change (`TABS` in [extension/src/ui/panel/TabBar.tsx](../extension/src/ui/panel/TabBar.tsx)). The panel opens on This page. Goals holds the tracks and the courses. Library holds the lists and the concept tree, so Lists sit inside Library, not inside Courses.

## Today shows one suggestion

The Today tab shows one suggestion, from the first rule that applies: daily items due (its Start button starts the daily session in the tab), new concepts on the open page (its button opens This page), no goal yet (its button opens Goals), else rest. Exam mode on, a failed daily read, or a daily read not yet landed shows no suggestion. Limit: exam mode hides only the suggestion; the tab itself stays. ([todaySuggestion](../extension/src/ui/panel/todayTab.tsx))

## This page: one-line results, Learn the N new and Quiz me

Each scan result is one line; its toggle expands the points of that concept. "Learn the N new" adds the page's new concepts to a list through the list picker, and it is unset in exam mode. "Quiz me" is scoped to the open page. ([graphView](../extension/src/ui/panel/graphView.ts), [sidepanelHandlers](../extension/src/sidepanelHandlers.ts))

## Exam controls show on This page and track detail only

The exam mode switch, its helper line and the import button show on the This page tab (tab id `scan`) and on the track detail screen in Goals only. The Focus button is unchanged. The exam error line stays on every tab. Reason: about 90 px of exam controls above every tab pushed the content down.

## Floating card stays fixed in the viewport and opens from pin and float

The floating card uses `position: fixed`, so it does not scroll with the page. A click on the pin and a click on the expanded float both open the card or the panel. Reason: the owner reported that the card did not open and did not stay in place. Open: a real pin click in Firefox is still intercepted by the card host (see docs/research/ui-batch-findings.md).

## Quiz me on the card opens a quiz on the page

Quiz me opens a floating quiz on the page, not the extension panel. The quiz shows up to five questions. An answer that matches the stored answer exactly is graded without a model (`grade_recall`); any other free answer goes to the model. The card waits a bounded time for a pending grade (up to 30 reads, one second apart) and then shows the verdict, says that the grade failed, or keeps the wait state. The quiz ends with a result list. Reason: the owner asked for the quiz to stay on the page; a free answer that is not an exact match needs the model.

## Stop scan holds the stopped strip

Stop sets the scan to not running and stopped in one step. A late progress or waiting event does not restart a strip over a stopped scan. A float-started scan does not open a new strip while a stopped strip is held; the panel Scan button starts a scan. Reason: a half-finished stop state must not persist across menu changes.

## A late scan event keeps Stop

A scan event that arrives before the cancel reply still reconciles to stopped when it names the strip's scan id: the strip turns not running and stopped, and a late progress event does not start it again. Reason: a late event that beat the cancel reply turned a stopped scan back to running.

## Merge concept ids are remembered per server, newest 50

The concepts whose merges still have an undo row are stored in the local area with the server they belong to, so the merge rows load again when the side panel reopens. At most 50 ids are kept: a concept seen again in a load moves to the end, so the cap drops the oldest unseen ids first. A record for another server, or a malformed one, gives no ids. Limit: a concept past the cap loses its rows after a reopen, and a failed write loses only this memory. Reason: the undo rows vanished when the scan tab was reopened.

## State buttons are one shared set

New, Learning and Known are three buttons with one pressed, drawn by `renderStateMenu` in the card and the panel alike. The "I know this" button is removed. Reason: one component and one colour scheme for both surfaces.

## One type scale and one spacing scale

Type sizes, weights and line heights are design tokens (`--type-title-*`, `--type-item-*`, `--type-small-*`, `--type-caption-*`); a title is never smaller than the item under it. Margins and paddings use the `--space-*` tokens. Reason: the owner asked for one scale per kind, not per surface.

## Summary text says what it counts

The card and panel summary label what the number means (`conceptCountLabel`, `TOPIC_LIST_HEADING`): a bare count such as "19" is never shown. Reason: "Video Game Console Emulators 19" had no meaning to the owner.

## concept-matching: embedder model and dimensions (provisional pending owner measurement)

Retrieval embedder is `retrieval.embedder`, default `fake` (hashed token buckets, offline, no model). The `model` choice loads `retrieval.model_name` (`intfloat/multilingual-e5-small`) through sentence_transformers, only when chosen. Width is set by `retrieval.dimensions`. The model choice and its width stay provisional until the owner measures them on the real model. Reason: CI and dev runs need no model download.

## concept-matching: pgvector with hnsw

Concept vectors live in `kg_concept_vectors` (`0036_concept_vectors.sql`): one row per concept and embedder, a fixed-width `vector` column, with an hnsw index using cosine ops. Vectors from different embedders are never compared (the embedder name is part of the key). Reason: nearest-candidate search for `scan.match` runs in the database, not in Python.

## concept-matching: name table reuses kg_aliases

Names that match resolve through `kg_aliases` (`0037_concept_matching.sql`), which gains `source_id` and `kind` (`scan` or `match`). No new name table. Reason: one lookup for every name, with its source kept.

Note (later): migration `0041_one_concept_store.sql` drops `kg_aliases`. Names now live in `concept_aliases`; `lookup_name` and `add_name` in core/kata_core/graph/identity.py read and write them. The decision above is kept as written.

## concept-matching: same is a merge with undo, other answers are edges

A `same` answer at confidence `HIGH_CONFIDENCE` or more merges the two concepts; the merge keeps its quote, model and prompt version and can be undone from the merge list. Any other answer at that confidence becomes an edge in `kg_edges` (status `auto` until the owner confirms). Reason: a merge is hard to see, so it must be reversible; an edge is cheap to keep.

## concept-matching: confidence rule and unsure queue

Confidence at or above `HIGH_CONFIDENCE` applies the answer. A lower-confidence answer waits in `kg_match_questions` until the owner accepts or rejects it. Applying the same answer twice changes nothing. The scan merge threshold is `scan.alias_merge_threshold`, and when unsure the scan does not merge. Reason: the owner decides the doubtful cases, never the model alone.

## concept-matching: task class scan_match

The judge call runs under the routed task class `scan_match`, configured in the provider routing. Reason: its model and budget can be set apart from the scan's classify calls.

## concept-matching: name merging moves to the match job

The scan's resolve step still adds a private alias when a word matches a label spelled another way. Name merging by match moves to the `scan.match` job, which judges the nearest candidates per scanned concept. Reason: a scan that merges names on its own cannot be undone per answer.

## concept-matching: precision and recall pending owner measurement

Precision and recall of the match judge and the embedder are not measured yet. The labelled set and the scoring runner come from task-13 (`core/kata_core/graph/match_eval.py`, run by `scripts/match_eval.py`). No numbers are recorded here until the owner runs them. Owner items: run the real-model check (the embedder with `retrieval.embedder = "model"`), and download the embedder model (`intfloat/multilingual-e5-small`) on the machine that runs it.

## concept-matching: VM rollout order

Lead ops step, not run by this stage. Order: (1) backup with `deploy/ship.sh`; (2) install the pgvector image on the VM (docker mode takes the image; the local dev Postgres 19 already has pgvector); (3) run `0036_concept_vectors.sql`, which creates the `vector` extension and `kg_concept_vectors`; then `0037_concept_matching.sql`. Rollback of `0036_concept_vectors.sql` leaves the extension in place.

## concept-matching: single-user assumption

The product serves one user per database. The match routes (list, accept, reject, undo) are therefore not scoped per user. A multi-user change needs a user column in `0037_concept_matching.sql` and route scoping on every match route.

Open items for the maintainer:

- Flip the retrieval embedder setting from `fake` to `model` (host config model name and pinned revision) after the match_eval script has run.
- The vector width is fixed by `0036_concept_vectors.sql`.
- The model loads from the Hugging Face hub at first use, unless it is prefetched into the image with `HF_HUB_OFFLINE=1`.
