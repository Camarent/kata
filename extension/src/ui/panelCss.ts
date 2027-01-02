/**
 * Panel styles (tokens come from tokens.ts). Ported from the approved prototype stylesheet: the dev bar,
 * the sample page and the demo stage are left out. Every interactive control is at least
 * 36px tall and wide (touch target); hover rules change no size, margin or border width.
 */
import { SHARED_RULES_CSS } from "./sharedCss";
import { TOKENS_CSS } from "./tokens";
import { COURSE_CSS } from "./panel/courseCss";
import { EM_CSS } from "./panel/emCss";
import { GRAPH_VIEW_CSS } from "./panel/graphCss";
import { PATH_CSS } from "./panel/pathCss";
import { HEADER_CSS } from "./panel/headerCss";
import { SCAN_FRAME_CSS } from "./panel/scanFrameCss";
import { SCAN_STATUS_CSS } from "./panel/scanStatusCss";
import { SCAN_ROWS_CSS } from "./panel/scanRowsCss";
import { STUDY_TURN_CSS } from "./studyTurns";
import { REVIEW_CSS } from "./panel/reviewCss";
import { SETTINGS_CSS } from "./panel/settingsCss";
import { TRACKS_CSS } from "./panel/tracksCss";

/**
 * The daily session in the Today tab: the CardDaily screen (its classes come from the card screen, not the floating card).
 * Its items, status lines, result line and Check again / Next controls keep the panel's touch sizes.
 */
const TODAY_SESSION_CSS = `
.card-daily { display: flex; flex-direction: column; gap: var(--space-2); }
.lower-question { display: flex; flex-direction: column; gap: var(--space-2); }
.lower-question-label, .lower-question-rest { color: var(--color-text-muted); }
.lower-question-error { margin: 0; color: var(--color-error); }
.lower-question-actions { display: flex; flex-wrap: wrap; gap: var(--space-2); }
.card-daily .card-head { display: flex; justify-content: flex-start; }
.daily-line { width: 100%; text-align: left; }
.daily-status, .daily-rest, .daily-done { margin: 0; color: var(--color-text-muted); }
.daily-error { margin: 0; color: var(--color-error); }
.daily-finished, .daily-session, .daily-limit { display: flex; flex-direction: column; gap: var(--space-2); }
.daily-results { margin: 0; color: var(--color-text-muted); }
.daily-limit .daily-check, .daily-limit .daily-next { align-self: flex-start; min-height: 36px; min-width: 36px; }
`;

/** Panel shell, fields, tree, rows, review bars and banners; the shared base comes from sharedCss. */
export const PANEL_RULES_CSS = `
body { margin: 0; background: var(--color-surface); color: var(--color-text); font-family: var(--font-body); font-size: var(--font-size); line-height: 1.45; }
#panel { padding: var(--gutter); }
h1, h2, h3, h4 { margin: 0 0 var(--space-2); line-height: 1.25; }
h2 { font-size: var(--type-title-size); }
h3 { font-size: var(--type-item-size); }
h4 { font-size: var(--type-small-size); color: var(--color-text-muted); }
p { margin: 0 0 var(--space-2); }
a { color: var(--color-accent); }
:focus-visible { outline: var(--focus-width) solid var(--color-focus); outline-offset: var(--focus-offset); }
/* The focus lands on the inner input of a wa-input: the host carries the ring for it. */
wa-input:focus-within { outline: var(--focus-width) solid var(--color-focus); outline-offset: var(--focus-offset); }
/* Chrome puts the focus in the inner fields of the time input, so :focus-visible does not match it. */
input[type=time]:focus-within { outline: var(--focus-width) solid var(--color-focus); outline-offset: var(--focus-offset); }
.stack > * + * { margin-top: var(--space-2); }
.course-card > span, .track-row .name, .track-row .progress { display: block; margin: 0 0 var(--space-1); }
.course-card > .btn, .track-row .btn { margin-top: var(--space-1); }
.track-create input { max-width: 20rem; }
.course-list, .lists-list { list-style: none; margin: 0 0 var(--space-2); padding: 0; }

label { display: block; font-size: var(--font-size-small); color: var(--color-text-muted); margin: 0 0 var(--space-1); }
input[type=text], input[type=number], input[type=date], input[type=password], textarea, select {
  font: inherit; color: var(--color-text); background: var(--color-bg); border: 1px solid var(--color-border);
  border-radius: var(--radius); padding: var(--space-1-5) var(--space-2); min-height: 36px; min-width: 36px; width: 100%; max-width: 100%;
}
select { width: auto; max-width: 100%; min-height: 36px; min-width: 36px; }
.selwrap { display: inline-flex; align-items: center; gap: var(--gap); margin: 0; color: var(--color-text); font-size: var(--font-size-small); }
.selwrap select { margin: 0; min-height: 36px; min-width: 36px; }
.check { min-height: 36px; margin: 0; display: flex; align-items: center; gap: var(--space-2); color: var(--color-text); font-size: var(--font-size); }
.check input { width: 18px; height: 18px; min-height: 36px; min-width: 36px; }
.field { margin: 0 0 var(--gap-lg); }

/* State chip: text is --color-text on the state tint (contrast 4.5:1 or more in both schemes); the state
   shows as tint and border. The state tints and borders come from sharedCss; Web Awesome reads them from the --wa-color-*-loud vars. */
.sg { display: inline-flex; vertical-align: middle; color: var(--color-text); --wa-color-on-loud: var(--color-text); }
.sg .ico { width: 16px; height: 16px; }
/* Course page: the known-of-total bar, and the primary Open course page button of the course detail. */
.course-bar { display: block; width: 100%; height: 8px; margin: 0 0 var(--gap); }
.course-concept { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--gap); }
.course-concept .start-select { min-width: 0; max-width: 100%; }
.course-detail .btn.primary { font-weight: 600; border-color: var(--color-accent); }
.def { margin: 0; font-size: var(--font-size-small); color: var(--color-text-muted); }
.path { color: var(--color-text-muted); font-size: var(--font-size-small); }
.tag { font-size: var(--font-size-xs); border: 1px solid var(--color-border); border-radius: 4px; padding: 0 var(--space-1-5); background: var(--color-surface); }

.panel-head { display: flex; align-items: center; gap: var(--space-2); padding: var(--space-1) var(--space-3); border-bottom: 1px solid var(--color-border); background: var(--color-surface); flex-wrap: wrap; }
.panel-head .title { flex: 1; font-weight: 600; display: flex; align-items: center; gap: var(--space-1-5); }
.panel-head .app-name { flex: 1; font-size: var(--font-size-md); font-weight: 600; }
.panel-head .logo { display: inline-flex; width: 22px; height: 22px; }
.panel-head .logo svg { width: 100%; height: 100%; }
/* wa-button draws its own box: the shared .btn box on the host would show as a second border and padding. */
wa-button.btn { border: 0; padding: 0; background: none; }
.settings-connection wa-button.change-server, .settings-connection wa-button.disconnect, .settings-row wa-button { margin: 0 var(--space-2) var(--space-2) 0; }
/* Primary action: the accent fills the wa-button's own base box, the one visible box. */
wa-button.btn.primary::part(base) { background: var(--color-accent); color: var(--color-accent-text); border-color: var(--color-accent); }
/* Settings rows: full-width navigation rows, label left aligned, at least 36px tall. */
.settings-row wa-button { display: block; width: 100%; margin-right: 0; }
.settings-row wa-button::part(base) { justify-content: flex-start; width: 100%; min-height: 36px; text-align: left; color: var(--color-text); }
/* Header Settings button: its 36 px target, so the header stays one 48 px row. */
.panel-head wa-button.open-settings::part(base) { min-height: 36px; font-size: var(--font-size-xs); }
/* Header exam switch: one compact control in the header row, its label at the header text size. */
.panel-head wa-switch.exam-mode-switch { font-size: var(--font-size-xs); }
/* Sign-in and signed-out screens: one box only (the wa-button draws its own), no border on the form or the block. */
.signin, .signed-out { display: flex; flex-direction: column; align-items: flex-start; gap: var(--space-2); padding: var(--space-3); border: 0; }
/* The label must take the form width: with align-items:flex-start it shrink-wraps to the wa-input's intrinsic width. */
.signin label { width: 100%; }
/* The sign-in help link is a touch target too: 36px tall, its text centred in the box. */
.signin-help { display: inline-flex; align-items: center; min-height: 36px; }
.connind { font: inherit; font-size: var(--font-size-xs); background: var(--color-bg); border: 1px solid var(--color-border); border-radius: 12px; padding: var(--space-0-5) var(--space-2); min-height: 36px; min-width: 36px; cursor: pointer; color: var(--color-text); display: inline-flex; align-items: center; gap: var(--space-1); }
.tabs { display: flex; border-bottom: 1px solid var(--color-border); margin-bottom: var(--space-2); }
.tabs wa-tab-group { flex: 1; min-width: 0; max-width: 100%; }
.tabs wa-tab { flex: 1 1 0; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tabs wa-tab + wa-tab, .tabs .tab + .tab { border-left: 1px solid var(--color-border); }
.tabs wa-tab::part(base) { padding: var(--space-2) var(--space-2); font-size: var(--font-size-xs); width: 100%; justify-content: center; white-space: nowrap; text-align: center; }
.tabs .tab { flex: 1; border: 0; border-radius: 0; border-bottom: 3px solid transparent; background: none; padding: var(--space-2) 0; font-size: var(--type-small-size); }
.tabs .tab[aria-pressed="true"], .tabs .tab[aria-selected="true"] { background: none; color: var(--color-text); border-bottom-color: var(--color-accent); font-weight: 600; }
/* The banner family (.banner, .banner.warn, .banner.err) lives in sharedCss.ts: the overlay's error banner reads it too. */
.tree { display: flex; flex-direction: column; gap: var(--space-1); }
.tnode { margin: 0; }
.thead { display: flex; align-items: center; gap: var(--gap); width: 100%; text-align: left; min-height: 36px; min-width: 36px; padding: 0 var(--gap); background: var(--color-surface); border-color: transparent; font-weight: 600; }
.thead.topic { font-weight: 500; background: transparent; border-color: var(--color-surface); }
.thead .tn { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.thead .cnt { font-weight: 400; color: var(--color-text-muted); font-size: var(--font-size-small); }
.thead .chev { display: inline-flex; transition: transform var(--duration); }
.thead[aria-expanded="true"] .chev { transform: rotate(90deg); }
.thead[aria-expanded] { color: var(--color-text); }
.tree .indent { padding-left: var(--gap-lg); display: flex; flex-direction: column; gap: var(--space-1); }
.mcs { display: inline-flex; gap: var(--gap); font-weight: 400; font-size: var(--font-size-xs); }
.mc { display: inline-flex; align-items: center; gap: var(--space-0-5); }
.mc .ico { width: 14px; height: 14px; }
.rows { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
.settings-home ul { list-style: none; margin: 0; padding: 0; }
.modelhost-actions { display: flex; flex-wrap: wrap; gap: var(--gap); }
.modelhost-actions > .btn { overflow-wrap: anywhere; }
.modelhost-engine-row { display: flex; flex-wrap: nowrap; align-items: center; gap: var(--gap); }
.rrow { display: flex; flex-wrap: wrap; align-items: center; gap: var(--gap); }
.rrow > .nm { flex: 1 1 auto; min-width: 0; }
.rrow .rname { flex: 1; display: flex; align-items: center; gap: var(--gap); text-align: left; border-color: transparent; background: transparent; min-height: 36px; min-width: 36px; padding: 0 var(--gap); }
.rrow .rname .nm { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rrow.sel .rname { background: var(--color-surface); border-color: var(--color-border); }
.rrow .rname[aria-pressed="true"] { color: var(--color-text); background: var(--color-surface); border-color: var(--color-border); }
.seg { display: inline-flex; gap: var(--space-0-5); }
.clamp2 { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }
.card-item { border: 1px solid var(--color-border); border-radius: var(--radius); padding: var(--space-2) var(--space-3); margin-bottom: var(--space-2); }
.card-item.flash { border-color: var(--color-accent); box-shadow: 0 0 0 var(--flash-ring) var(--color-accent); }
.bar { height: 8px; border-radius: 4px; background: var(--color-surface); border: 1px solid var(--color-border); overflow: hidden; min-width: 80px; }
.bar > i { display: block; height: 100%; background: var(--color-known); }
.sort-row { display: flex; justify-content: flex-end; }
.scan-toolbar { display: flex; align-items: flex-start; justify-content: space-between; gap: var(--space-2); }
.sort-control { display: flex; gap: var(--space-1); align-items: center; flex-wrap: wrap; margin-bottom: var(--space-2); }
.sort-label { color: var(--color-text-muted); margin-right: var(--space-1); }
.sort-key, .sort-order { min-height: 36px; min-width: 36px; padding: 0 var(--space-2); border: 1px solid var(--color-border); border-radius: var(--radius); background: var(--color-surface); color: var(--color-text); cursor: pointer; }
.choice { display: block; width: 100%; min-height: 36px; min-width: 36px; text-align: left; margin-bottom: var(--space-1-5); }
.choice.wrong { border-color: var(--color-error); background: var(--color-error-bg); }
.confirm { display: flex; align-items: center; flex-wrap: wrap; gap: var(--gap); padding: var(--gap); border: 1px solid var(--color-error); border-radius: var(--radius); background: var(--color-error-bg); }
.rvsearch { position: relative; }
.rvsearch input { padding-left: var(--space-icon-inset); }
.rvsearch .sico { position: absolute; left: var(--space-2); top: 50%; transform: translateY(-50%); pointer-events: none; color: var(--color-text-muted); }
table { border-collapse: collapse; width: 100%; font-size: var(--font-size-mid); }
th, td { text-align: left; padding: var(--space-1) var(--space-1-5); border-bottom: 1px solid var(--color-surface); vertical-align: middle; overflow-wrap: anywhere; }
.label { overflow-wrap: anywhere; }
.back { min-height: 36px; min-width: 36px; }
.review-row { display: flex; flex-wrap: wrap; align-items: center; gap: var(--gap); min-height: 36px; }
`;

/** Status and banner-style text rules: error, notice, status line, loading line and empty state. Card and overlay use these too. */
export const STATUS_RULES_CSS = `
.error { border-radius: var(--radius); padding: var(--space-2) var(--space-2-5); font-size: var(--font-size-small); border: 1px solid var(--color-error); background: var(--color-error-bg); color: var(--color-error); }
.error:empty { display: none; }
.notice { border-radius: var(--radius); padding: var(--space-2) var(--space-2-5); font-size: var(--font-size-small); border: 1px solid var(--color-warning); background: var(--color-warning-bg); color: var(--color-warning); }
.status, .loading { color: var(--color-text-muted); font-size: var(--font-size-small); }
.local-model-status.err { color: var(--color-error); }
.empty { color: var(--color-text-muted); text-align: center; padding: var(--space-3) 0; }
`;

/** Panel styles: tokens, the shared base, the status rules, the panel rules, then the per-screen rules. */
export const PANEL_CSS =
  TOKENS_CSS +
  SHARED_RULES_CSS +
  STATUS_RULES_CSS +
  PANEL_RULES_CSS +
  HEADER_CSS +
  SCAN_FRAME_CSS +
  SCAN_STATUS_CSS +
  SCAN_ROWS_CSS +
  STUDY_TURN_CSS +
  REVIEW_CSS +
  SETTINGS_CSS +
  TRACKS_CSS +
  COURSE_CSS +
  EM_CSS +
  GRAPH_VIEW_CSS +
  PATH_CSS +
  TODAY_SESSION_CSS;
