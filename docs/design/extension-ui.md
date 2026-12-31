# Extension UI design

This page is the contract for the extension UI tasks. It comes from the owner's decisions (decisions 1 to 59). Each journey lists its screens, its states and what is disabled when the server is down.

## Terms

- **Concept**: one thing to learn, identified by area, topic and name together (decision 54).
- **Mark**: the state of a concept: New, Learning or Known.
- **Block**: a piece of page text (a paragraph, a section or an image). Its state is derived from its concepts; mixed concepts show as mixed.
- **Alias**: another word for a concept, for example "SYN-ACK" for Three-way handshake. An alias highlights on the page and opens its concept; it is never marked alone (decision 53).
- **List**: a temporary named set of concepts for a future course. A list is not a course.
- **Course**: a generated study set built from concept marks.
- **Track**: a goal with progress, built from sources (later work, see Out of scope).

## Icon set

Every menu that sets a concept state uses the same three state buttons, in this order: New, Learning, Known. One button is pressed (the current state); the card and the panel draw them with the same component and colours. Each button has a tooltip and an accessible label. The order is New, Learning, Known everywhere (decision 56). Other icons: Add to list, Not this meaning (shown only when a definition is present), Ignore from now on. The concept menu has no Undo icon.

Shared controls, by symbol (the files are in the extension module doc, "Shared card and panel controls"):

- State buttons: `renderStateMenu`, order from `STATE_ORDER`.
- Sort: `SortControl` and `renderSortControl`, one key dropdown and one order dropdown.
- Tooltip: `ConceptTooltip`, the explanation and its references.
- Type and spacing: the `--type-*` and `--space-*` tokens in `TOKENS_CSS`; components read these, never a literal size.

## Layout rules

- Blocks, borders and menus never shift or cover page text (decision 55 c).
- Every action is local: a menu opens next to the clicked item, and a list picker opens beside its button (decision 55 f).
- Spacing of dropdowns and menus is the same everywhere, including Focus mode (decision 55 g).
- Concept rows in the panel take at most 2 lines and use icon buttons (decision 55 h).

## Connection state

A connection indicator is visible on every screen: panel header, floating pin and card. It shows "server down" and, when marks wait in the outbox, the count "server down, 3 not synced" (decisions 31, 43).

When the server is down, Scan, Quiz and Generate are disabled, each with a plain reason. Marking still works and stores the mark in the local outbox (decision 43).

## Scan status strings and styles

- Scan status strings live in `SCAN_STATUS_COPY` (English only, one table). Panels read these keys and hold no literal text. State words are one case, capital first letter. Placeholders such as `{done}` and `{total}` are filled by the caller.
- Scan status rules live in `SCAN_STATUS_CSS`. The rules use tokens only (theme colour, space, radius, font-size and touch-size tokens). No literal colour or size is allowed in them, so dark and light come from the token values.

## Journey 1: First run and connection

Screens: sign-in form, panel header with connection indicator, settings page.

- Sign-in asks for the Server URL only, then the browser signs in through OIDC. There is no enrolment code and no device label (decision 31 is superseded by the OIDC sign-in).
- States: signed out (only the sign-in form is shown), signed in, server down.
- Server down: Scan, Quiz and Generate are disabled with the reason "Server is down". Marks stay readable.

## Journey 2: Inline marking on the page

Screens: page highlights, concept hover menu, block menu, image pin menu, floating pin and card.

- Concept words are highlighted: green Known, yellow Learning, grey for New and others (decision 33).
- Hovering a word opens a mini menu with the four state icons and Add to list.
- A block shows its own border on hover. Its icons apply to all its concepts at once (decision 32).
- An image gets a small pin button. Its menu lists matched concepts. An unmatched image is one block with block buttons and a list of all its concepts (decision 33).
- An alias (for example "SYN-ACK") highlights on the page and opens its concept. It is never marked alone (decision 53).
- When the model cannot decide which concept a word means, the hover menu shows "Which one?" with the candidates. The pick is remembered for that page's topic (decision 54).
- "Not this meaning" in the hover menu reassigns the highlight to another concept and teaches the alias (decision 54).
- A concept that is not an exact word in the text appears only in the block menu (decision 33 risk note).
- Undo is not in the concept menu: one Undo button lives in the pin bar (decision 57 a).
- Pages are dynamic: the page is rescanned on change (mutation watch, debounced), and marks are kept by concept id (decision 55 d).
- Long blocks are split so that the menu fits the viewport.
- States: no concepts on the page, concepts found, mixed block, server down (marks are queued, shown with a "not synced" dot).
- Server down: marks show at once with a "not synced" dot and wait in the outbox. Scan is disabled.
- Focus mode: no page highlights, no inline mark buttons, no jokes, no inline quiz offers (decision 50).

## Journey 3: Lists and courses

Screens: Goals tab with the Courses section; Library tab with the Lists section; Generate course screen; list detail; scan result row with "Add to list".

- A person adds missing concepts from many pages to a named list (decision 7).
- Lists can be created, renamed and deleted. A concept can be removed from a list.
- Sort controls on lists and courses: name, added date, last viewed, relevance (decision 42). Each sort runs direct or inverse.
- A list stays after a course is generated from it. It is removed only when the owner removes it (decision 34).
- Lists live in the Library tab, not in Goals (owner answer 2026-12-28, replacing decision 10). The UI makes list and course unmistakable.
- Marker on a concept shows which lists contain it (decision 9).
- Generate course: one setting, "Learning concepts start at", with the default rung from the dojo ladder (decision 49). Known concepts are left out. New concepts are in the course.
- Regenerate replaces the old course (one row) and shows what carries over (concept states kept) and what is new (decisions 18, 35).
- States: empty list, list with concepts, course generated, server down.
- Server down: Generate is disabled with the reason "Server is down".

## Journey 4: Exam result

Screens: exam result form, scan confirm step.

- An exam the user takes elsewhere is not run in kata. Kata only records the result (decision 58).
- Per concept: concepts answered right become Known; concepts answered wrong stay Learning and show as "Needs practice" with a link to the course items for them. Nothing is lowered (decision 36).
- Kata asks for a confirm step before it marks anything Known (decision 58).
- Result fields: date, pass or fail, score (decision 51).
- States: result to confirm, result recorded, result with needs-practice concepts.
- Server down: recording is disabled with the reason "Server is down".

## Journey 5: Sources into tracks

Screens: track source add (pasted text, file, current page), upload confirm tree (later work, see Out of scope), track progress.

- A new source's concepts join the track at once. Progress may drop, and a banner says why (decision 37).
- A big upload first shows a confirmation tree: area, then topic, then concept. Each node can be removed before it joins. Tree levels are limited in size by configuration (decision 37).
- The tree is collapsed by default. Collapse all and Expand all are available.
- Progress shows progress and velocity. A warning shows when the pace is too slow for the deadline; when faster, an earlier finish date is shown (decision 15).
- States: no source, source processing, confirm tree, progress shown, banner after a source change.
- Server down: adding a source and Generate are disabled with the reason "Server is down".

## Journey 6: Review and quiz

Screens: Library concept tree, quiz card, end-of-quiz list.

- Review is self-rating. The three state buttons set the state directly. "Quiz me" gives up to 5 prefilled questions for one topic (decisions 39, 45).
- There is no "due" concept and no nagging. Progress and velocity are the signals (decision 39).
- Review tree: collapsed by default, with counts. The area and topic of the open page are open. Clicking a concept never expands the tree (decision 55 i).
- A correct quiz answer moves New up to Learning. A wrong answer moves a Known concept down to Learning and changes nothing else (decision 19, with the study rule of L19).
- At the end of a quiz each concept has a "Mark as Known" button (decision 40) and the four state icons (decision 56).
- Quiz questions never contain or imply the answer (decision 55 e). Quiz questions come from fetched reference text, and their source is labelled "general reference" for practice only (decisions 45, 46).
- Wrong items: "Delete" removes the concept from data; a later scan may bring it back as New. "Ignore from now on" hides it and it is never detected again. The block menu has no Undo button; the pin's Undo is the one undo (Journey 2). The ignore list is managed in Settings with restore (decision 55 j).
- Search box, state filter icons and "Only this page" filter for 1000 or more concepts (decision 55 k).
- Sort controls on the review tree: name, added date, last viewed, relevance, each direct or inverse. No pre-selection (decision 42).
- Open: which concepts Review lists when nothing is due (decision 39).
- States: nothing due, quiz running, quiz finished.
- Server down: Quiz is disabled with the reason "Server is down".

## Journey 7: Settings and trouble

Screens: settings page, floating card, panel header.

- Settings page: connection and sign-out; auto-scan site list with remove; jokes (on or off, interval, read-only source label); appearance; ignore list with restore (decisions 44, 50, 55 j).
- Jokes default ON, at most once per 2 hours. They never show during a quiz, while marking, or in Focus mode. A cross closes a joke at once (decisions 30, 50).
- Focus mode: one toggle on the floating card and the panel. While on, distractions are off and results show only in the panel. It ends automatically after a chosen time, default 3 hours (decision 50).
- Summary: the floating card has one Summary button. Its view holds the knowledge summary and the page text summary, each labelled (decision 52).
- Floating card: counts, top gaps, Scan page, Summary, Quiz this page, Open panel. Edits happen in the panel (decision 29).
- Signed out: only the sign-in form is shown.
- Server down: Scan, Quiz and Generate are disabled with a plain reason.

## Page overlay

- The pin is always visible and quiet. It animates and shows a count only when a sizeable group of New concepts is found (decision 20).
- Clicking the pin opens the compact card on the page. The card does not shift page content (decision 22).
- The pin is draggable. Its position is remembered per device, shared across sites, and clamped to the viewport on resize (decision 57 b).
- The cross collapses the card to the pin icon. It never removes the pin. Clicking the pin icon opens the card again (decision 57 c).
- The card has its own collapse cross (decision 57 d).
- A joke is a small text field that shows for a short time and closes by itself (decision 30).

## Navigation map

The panel has four tabs: Today (one suggestion, replaced by the daily session while it runs), This page (the scan results of the open page), Goals (tracks and courses) and Library (lists and the concept tree). Settings opens from the panel header. Focus mode is reached from the floating card and the panel.

- Panel screens: Today, This page, Goals (with courses), Library (with lists, concept tree), Course preview, Generate course, Track progress, Settings.
- Settings pages: connection and sign-out, auto-scan sites, jokes, appearance, ignore list.
- Floating card: Scan page, Summary, Quiz this page, Open panel, Focus mode toggle.
- From the floating card, Open panel opens the matching panel screen. Edits happen only in the panel.
- From a scan result row, Add to list opens the list picker beside the button.

## Shipped modules

The module that draws each part, by symbol (see the extension module doc for the files):

- Icon state buttons: `renderStateMenu`, order from `STATE_ORDER`.
- Sort controls: `SortControl`, `renderSortControl`.
- Settings pages: `MOUNTED_SETTINGS_PAGES`; settings values in `SETTINGS_DEFAULTS`.
- Pin bar Undo: `PinActions.onUndo`.
- Panel and card screens: the registry `SCREENS`.

## Out of scope

These items depend on the backend and are later work:

- Concept aliases in the backend (decision 53 backend note).
- Quiz source of knowledge: the reference source fetch and its checks (decisions 41, 45, 46).
- Exam mode: a silent observer that reads exam questions on a page (decision 59).
- Track confirmation tree for big uploads, with its size limits from configuration (decision 37).
- Exam results import beyond the record step (decision 51).
- Scan quality.
- Dependency bumps.
