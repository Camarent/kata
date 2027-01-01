/**
 * Floating card, pin, menus, popovers and page overlay styles. Ported from the approved
 * prototype stylesheet; the dev bar and the sample page shell are left out. Every interactive
 * control is at least 36px tall and wide; hover rules change no size, margin or border width.
 * The shared base and the colour tokens come from sharedCss.ts and tokens.ts; overlayCss.ts
 * joins them.
 */

export const CARD_RULES_CSS = `
:host { color: var(--color-text); }
.kata-float { position: fixed; z-index: var(--z-float); right: 20px; bottom: 20px; display: flex; flex-direction: column; align-items: flex-end; gap: var(--space-2); font-family: var(--font-body); font-size: var(--font-size); line-height: 1.4; }
.pinwrap { display: flex; align-items: center; gap: var(--space-2); color: var(--color-text); background: var(--color-bg); border: 1px solid var(--color-border); border-radius: 28px; padding: var(--space-1) var(--space-2-5) var(--space-1) var(--space-1); box-shadow: var(--shadow); }
.pinbtn { min-height: 36px; min-width: 36px; background: none; border: 0; padding: var(--space-0-5); border-radius: 50%; cursor: pointer; color: var(--color-text); display: flex; }
.pinbtn svg { width: 36px; height: 36px; }
.pinbtn.alert svg { animation: wiggle 1.6s ease-in-out infinite; }
@media (prefers-reduced-motion: reduce) { .pinbtn.alert svg { animation: none; } }
/* The pin's display:flex rules would override the hidden attribute: hidden screen parts must stay hidden. */
.kata-float [hidden] { display: none !important; }
.pin-undo { min-height: 36px; min-width: 36px; padding: 0 var(--space-1-5); background: none; border: 0; color: var(--color-text); cursor: pointer; font-size: var(--font-size-md); }
.pin-undo:disabled { color: var(--color-text-muted); cursor: default; }
.pin-conn { flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--color-accent); }
.pin-conn.down { background: var(--color-error); }
.scan-model { color: var(--color-text-muted); }
@keyframes wiggle { 0%,100% { transform: rotate(0); } 20% { transform: rotate(-12deg); } 40% { transform: rotate(10deg); } 60% { transform: rotate(-6deg); } }
.drag { box-sizing: border-box; display: flex; align-items: center; justify-content: center; width: 36px; height: 36px; min-width: 36px; min-height: 36px; cursor: grab; touch-action: none; color: var(--color-text-muted); background: none; border: 0; padding: 0; font-size: var(--font-size-mid); }
.pinhandle { display: flex; align-items: center; gap: var(--space-2); background: var(--color-bg); border: 1px solid var(--color-border); border-radius: 28px; box-shadow: var(--shadow); }
.pincount { font-size: var(--font-size-small); font-weight: 600; }
.card { width: min(300px, calc(100vw - 40px)); color: var(--color-text); background: var(--color-bg); border: 1px solid var(--color-border); border-radius: 10px; box-shadow: var(--shadow); padding: var(--space-3); }
.card header { display: flex; align-items: center; gap: var(--space-2); margin-bottom: var(--space-2); }
.card header h2 { flex: 1; margin: 0; font-size: var(--font-size-md); }
.x { min-height: 36px; min-width: 36px; padding: 0 var(--space-2); background: none; border: 0; color: var(--color-text-muted); cursor: pointer; font: inherit; }
.counts { display: flex; gap: var(--space-2); margin: var(--space-2) 0; }
.card-head { display: flex; align-items: center; gap: var(--space-2); margin-bottom: var(--space-2); }
.card-head svg { width: 20px; height: 20px; flex: none; }
.card-title { flex: 1; font-size: var(--type-title-size); font-weight: 600; }
.top-gaps { margin: 0 0 var(--space-2); padding-left: 18px; }
.btn-row { display: flex; flex-wrap: wrap; gap: var(--space-2); }
.card-assistant { display: flex; flex-direction: column; gap: var(--space-2); }
.btn-row .mode { flex: 1 1 auto; }
.assistant-free-text { display: flex; align-items: center; gap: var(--space-2); }
.assistant-free-text input { flex: 1; min-width: 36px; min-height: 36px; font: inherit; color: var(--color-text); background: var(--color-bg); border: 1px solid var(--color-border); border-radius: var(--radius); padding: var(--space-1) var(--space-2); }
.assistant-free-text .send { flex: none; }
.tutor-check { display: grid; gap: var(--space-2); grid-template-columns: minmax(0, 1fr); }
.tutor-check .tutor-check-send { flex: none; }
.assistant-turns { display: flex; flex-direction: column; gap: var(--space-2); margin: 0; padding: 0; list-style: none; }
.assistant-turn-role { font-size: var(--font-size-small); color: var(--color-text-muted); }
.assistant-turn-text { margin: 0; }
.assistant-error { margin: 0; }
.assistant-reason { margin: 0; font-size: var(--font-size-small); color: var(--color-text-muted); }
.card-assistant .err { color: var(--color-error); }
.card-daily { display: flex; flex-direction: column; gap: var(--space-2); }
.daily-line { width: 100%; text-align: left; }
.daily-status, .daily-rest, .daily-done { margin: 0; color: var(--color-text-muted); }
.daily-error { margin: 0; color: var(--color-error); }
.daily-finished, .daily-session, .daily-limit { display: flex; flex-direction: column; gap: var(--space-2); }
.daily-results { margin: 0; color: var(--color-text-muted); }
.daily-limit .daily-check, .daily-limit .daily-next { align-self: flex-start; }
.card-calibrate { display: flex; flex-direction: column; gap: var(--space-2); }
.calibrate-probe { display: flex; flex-direction: column; gap: var(--space-2); }
.calibrate-asked, .calibrate-status { font-size: var(--font-size-small); color: var(--color-text-muted); margin: 0; }
.calibrate-question, .calibrate-finish { margin: 0; }
.calibrate-concept { margin: 0; font-weight: 600; }
.calibrate-error { margin: 0; color: var(--color-error); }
.count { flex: 1; text-align: center; border-radius: var(--radius); padding: var(--space-1-5) var(--space-0-5); border: 1px solid var(--color-border); font-size: var(--font-size-xs); }
.count b { display: block; font-size: var(--font-size-xl); }
.cloud { position: relative; max-width: 260px; background: var(--color-bg); border: 1px solid var(--color-border); border-radius: 14px; padding: var(--space-2-5) var(--space-icon-inset) var(--space-2-5) var(--space-3); box-shadow: var(--shadow); font-size: var(--font-size-mid); }
.cloud::after { content: ""; position: absolute; bottom: -8px; right: 30px; width: 14px; height: 14px; background: var(--color-bg); border-right: 1px solid var(--color-border); border-bottom: 1px solid var(--color-border); transform: rotate(45deg); }
.cloud .x { position: absolute; top: var(--space-1); right: var(--space-1); min-height: 36px; min-width: 36px; padding: 0 var(--space-1-5); }

.kata-popover { position: fixed; z-index: var(--z-menu); display: flex; flex-direction: column; gap: var(--gap); width: min(260px, calc(100% - 16px)); color: var(--color-text); background: var(--color-bg); border: 1px solid var(--color-border); border-radius: 8px; box-shadow: var(--shadow); padding: var(--gap-lg); font-size: var(--font-size-mid); }
.kata-popover[hidden] { display: none; }
.kata-block-menu, .kata-image-pin-menu { z-index: var(--z-menu); display: flex; flex-direction: column; gap: var(--gap); width: min(260px, calc(100vw - 16px)); max-height: min(70vh, 480px); overflow-y: auto; color: var(--color-text); background: var(--color-bg); border: 1px solid var(--color-border); border-radius: 8px; box-shadow: var(--shadow); padding: var(--gap-lg); font-size: var(--font-size-mid); }
/* The float menu opens above its pill: the float sits at the bottom edge, so a fixed popover below it falls off screen. */
/* Viewport-edge flips of the cards are set by the card host's anchorTo: below the pin when no room above, left-aligned when no room left. */
.kata-popover > *, .kata-popover .row, .kata-popover p { margin: 0; }
.kata-popover h2 { font-size: var(--font-size); margin: 0; }
.title { margin: 0; font-size: var(--type-title-size); font-weight: 600; }
.concept, .word { margin: 0; font-weight: 600; }
.definition { margin: 0; font-size: var(--font-size-small); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.hl-hover-menu { max-height: min(70vh, 480px); overflow-y: auto; }
.hl-hover-menu .definition, .hl-hover-menu .concept-tooltip-refs { white-space: normal; overflow: visible; text-overflow: clip; overflow-wrap: anywhere; }
.not-this-meaning-icon, .icon-button svg { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.icon-button { display: inline-flex; align-items: center; justify-content: center; min-width: 36px; min-height: 36px; padding: 0; }
.concept-add-list, .block-add-list { flex: none; }
.slot, .state-menu { display: contents; }
.concept-line, .review-row, .block-bulk { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-1); }
.review-row .concept-actions, .review-row .menu-list { flex-direction: row; flex-wrap: wrap; }
.state-chip, .mixed-chip { display: inline-block; border: 1px solid var(--color-border); border-radius: 10px; padding: 0 var(--space-2); font-size: var(--font-size-xs); font-weight: 600; white-space: nowrap; }
.mixed-chip { border-style: dashed; border-color: var(--color-accent); }
.status-dot { display: inline-block; width: 8px; height: 8px; margin-left: var(--space-1); border-radius: 50%; }
.all-in-image { font-size: var(--font-size-small); }
.list-row { display: flex; align-items: center; gap: var(--space-2); min-height: 36px; }
.list-picker-add, .list-name-save, .list-name-cancel { align-self: flex-start; }
.list-name { display: flex; flex-direction: column; gap: var(--space-1); }
.list-name-input { min-height: 36px; padding: 0 var(--space-2); }
.concept-row { display: flex; flex-direction: column; gap: var(--space-2); }
.no-scan, .server-down, .needs-scan, .queued, .offline, .no-meaning, .panel-note, .focus-note, .page-text, .ends-after, .duration, .ends-at, .joke, .menu-status, .menu-note { margin: 0; font-size: var(--font-size-small); color: var(--color-text-muted); }
.candidates, .topics, .menu-list { display: flex; flex-direction: column; gap: var(--space-1); margin: 0; padding: 0; list-style: none; }
.card-main, .card-scan, .card-summary, .card-quiz, .focus-confirm, .concept-actions, .hl-which-one, .hl-hover-menu, .list-picker, .joke-cloud { display: flex; flex-direction: column; gap: var(--space-2); }
.list-picker { color: var(--color-text); background: var(--color-bg); border: 1px solid var(--color-border); border-radius: 8px; box-shadow: var(--shadow); padding: var(--gap-lg); font-size: var(--font-size-mid); }
.quiz-run, .quiz-verdict, .quiz-result-screen { display: flex; flex-direction: column; gap: var(--space-2); }
.quiz-concepts { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: var(--space-1); }
.quiz-concept { display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); }
.quiz-quote { margin: 0; padding-left: var(--space-2); border-left: 2px solid var(--color-border); }
.quiz-source { margin: 0; font-size: var(--font-size-small); color: var(--color-text-muted); overflow-wrap: anywhere; }
.quiz-mark, .quiz-score { margin: 0; font-size: var(--font-size-small); font-weight: 600; }
.question { margin: 0 0 var(--space-1); font-weight: 600; }
.quiz-choices { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: var(--space-1); }
.quiz-choice { margin: 0; font-size: var(--font-size-small); color: var(--color-text-muted); display: flex; align-items: center; gap: var(--space-2); }
.quiz-status { margin: 0; font-size: var(--font-size-small); color: var(--color-text-muted); }
.kata-quiz-pin { color: var(--color-text); background: var(--color-bg); border: 1px solid var(--color-border); border-radius: var(--radius); padding: var(--space-2) var(--space-3); }
.quiz-pin-count { font-size: var(--font-size-small); font-weight: 600; color: var(--color-text); }
.quiz-view, .quiz-session, .quiz-finished, .quiz-limit { display: flex; flex-direction: column; gap: var(--space-2); }
.quiz-results { margin: 0; color: var(--color-text-muted); }
.quiz-limit .quiz-check, .quiz-limit .quiz-next { align-self: flex-start; }
.quiz-check, .quiz-done, .quiz-empty, .quiz-error, .quiz-next, .quiz-progress, .quiz-retry { margin: 0; font-size: var(--font-size-small); }
.not-this-meaning, .candidate, .page-changed-action { font: inherit; color: var(--color-text); background: var(--color-bg); border: 1px solid var(--color-border); border-radius: var(--radius); padding: var(--space-1-5) var(--space-3); min-height: 36px; min-width: 36px; cursor: pointer; }
.kata-image-pin { position: absolute; min-height: 36px; min-width: 36px; background: var(--color-bg); border: 1px solid var(--color-border); border-radius: 50%; }
.kata-float > .joke-cloud { margin-top: var(--space-4); }
.joke-head { display: flex; align-items: flex-start; gap: var(--space-2); margin: 0; }
.joke-cloud .joke { flex: 1; min-width: 0; margin: 0; font-size: var(--font-size); color: var(--color-text); }
.joke-cloud .x { flex: none; min-height: 36px; min-width: 36px; }
.kata-exam-unreadable { position: fixed; left: var(--space-3); right: var(--space-3); bottom: calc(var(--touch-min) + var(--space-icon-inset) + var(--space-4)); z-index: var(--z-menu); background: var(--color-bg); color: var(--color-text); border: 1px solid var(--color-border); border-radius: var(--radius); padding: var(--space-2) var(--space-3); font-size: var(--font-size-mid); box-shadow: var(--shadow); }
/* Transparent bridge over the gap between a word and its menu (HL_MENU_GAP_PX, 6px): the pointer stays on the popover. 7px because the pseudo-element box starts at the padding box, one border width inside the popover's top edge. */
.kata-popover[data-anchor="word"]::after { content: ""; position: absolute; left: 0; right: 0; bottom: 100%; height: 7px; }
.kata-popover[data-anchor="word"]::before { content: ""; position: absolute; left: var(--space-3); top: -6px; width: 10px; height: 10px; background: var(--color-bg); border-left: 1px solid var(--color-border); border-top: 1px solid var(--color-border); transform: rotate(45deg); }
`;

/**
 * Page-element rules: the extension marks host page content with these classes (word highlights,
 * block outlines, figure pins). They are not injected into the overlay root; they stay here as the
 * approved page-element styles.
 */
export const PAGE_RULES_CSS = `
.block { position: relative; border-radius: 6px; }
.block:hover, .block:focus-within { outline: 2px solid var(--color-border); outline-offset: -2px; }
.block[data-bstate="mixed"]:hover, .block[data-bstate="mixed"]:focus-within { outline-style: dashed; outline-color: var(--color-accent); }
.block .bicon { position: absolute; top: 4px; right: 4px; width: 36px; display: flex; justify-content: center; visibility: hidden; font-family: var(--font-body); }
.block:hover .bicon, .block:focus-within .bicon, .bicon.open { visibility: visible; }
.badge { display: inline-block; font-family: var(--font-body); font-size: var(--font-size-xs); border-radius: 10px; padding: 0 var(--space-2); border: 1px solid var(--color-border); background: var(--color-surface); color: var(--color-text); white-space: nowrap; }
.badge.mixed { border-style: dashed; border-color: var(--color-accent); }
.fig { position: relative; }
.fig:hover .kata-image-pin, .fig:focus-within .kata-image-pin { visibility: visible; }
.fig svg { display: block; width: 100%; max-width: 560px; height: auto; border: 1px solid var(--color-border); border-radius: 6px; background: var(--color-surface); }
.fig svg text { fill: var(--color-text); font-family: var(--font-body); paint-order: stroke; stroke: var(--color-surface); stroke-width: 4px; stroke-linejoin: round; }
.fig svg .ln { stroke: var(--color-text); }
.hl { border-radius: 3px; cursor: pointer; text-decoration: underline solid transparent 2px; }
.hl[data-state="ambiguous"] { text-decoration-color: var(--color-text-muted); text-decoration-style: dashed; }
.hl[data-state="ambiguous"]::after { content: "?"; font-size: 0.75em; vertical-align: super; color: var(--color-text-muted); }
.hl.sync { position: relative; }
.dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: var(--color-warning); vertical-align: middle; margin-left: 3px; }
.dot.up { background: var(--color-known); }
.dot.down { background: var(--color-error); }
`;
