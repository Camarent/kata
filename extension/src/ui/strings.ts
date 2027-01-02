import type { FailureAction } from "./failureMessages";
import type { ProviderReason } from "../providerReasons";

/** UI text of every inventory screen, verbatim from tests/fixtures/screen-inventory.json. One const per screen id: TEXT_<ID>, id upper-cased with - as _. */

export const TEXT_SIGNIN = [
  "Sign in to kata",
  "Server URL",
  "Sign in",
  "Signing in...",
  "Could not sign in. Check the Server URL.",
  "Server not reachable.",
] as const;

export const TEXT_SIGNED_OUT = [
  "You are signed out.",
  "Sign in",
  "Scan, Review, Courses and Tracks need a signed-in device.",
] as const;

export const TEXT_CONN_DETAIL = [
  "Connected",
  "Server down",
  "Retry now",
  "Show unsynced marks",
  "Scan, Quiz and Generate course are off until the server answers.",
] as const;

/** Header chip label while the link state is not known yet: neutral, never Connected. */
export const TEXT_CONN_CHECKING = "Checking server";

export const TEXT_OFFLINE_QUEUE = [
  "Not synced marks",
  "Nothing waiting to sync.",
  "Not synced",
  "Synced",
  "Marks are kept in this browser and sent in order when the server answers.",
  "Your mark wins over a trainer update.",
  "Retry now",
  "Back",
] as const;

export const TEXT_PIN = [
  "kata",
  "Open card",
  "Collapse pin",
  "12 new",
  "Server down",
  "Focus mode is on.",
  "Undo",
  "Nothing to undo",
  "Scan page",
  "Stop scan",
  "Not scanned",
  "Scanning",
  "part",
  "of",
  "Scan done",
  "Scan failed",
  "Provider",
  "Model",
  "Retry",
  "Scan stopped",
  "Drag",
  "Core connected",
] as const;

/** Named pin strings: read these by key, not by TEXT_PIN position. Each value is one TEXT_PIN entry. */
export const PIN_TEXT = {
  newCount: TEXT_PIN[3],
  offline: TEXT_PIN[4],
  focus: TEXT_PIN[5],
  undo: TEXT_PIN[6],
  scan: TEXT_PIN[8],
  stop: TEXT_PIN[9],
  idle: TEXT_PIN[10],
  scanning: TEXT_PIN[11],
  chunk: TEXT_PIN[12],
  of: TEXT_PIN[13],
  done: TEXT_PIN[14],
  failed: TEXT_PIN[15],
  provider: TEXT_PIN[16],
  model: TEXT_PIN[17],
  retry: TEXT_PIN[18],
  stopped: TEXT_PIN[19],
  drag: TEXT_PIN[20],
  connected: TEXT_PIN[21],
} as const;

export const TEXT_PIN_COLLAPSED = ["Open pin"] as const;

export const TEXT_CARD_MAIN = [
  "New",
  "Learning",
  "Known",
  "Top gaps",
  "No scan yet. Scan this page to see concepts.",
  "Scan page",
  "Summary",
  "Quiz this page",
  "Focus mode",
  "Open panel",
  "Collapse card",
  "Server down. Scan and Quiz are off.",
  "Edits are made in the panel.",
] as const;

/** The card header's title: the inventory's title of the main card screen. */
export const TEXT_CARD_TITLE = "kata card";

export const TEXT_CARD_SCAN = [
  "Scanning...",
  "Found 24 concepts: 12 New, 7 Learning, 5 Known.",
  "This page has no teaching content.",
  "Could not scan this page.",
  "Show in panel",
  "Scan again",
  "Back",
  "Focus mode is on. Results show only in the panel.",
  "Server down. Scan is off.",
  "Scan page",
  "Collapse card",
] as const;

export const TEXT_CARD_SUMMARY = [
  "Knowledge summary",
  "Page text summary",
  "Topics found on this page",
  "Scan the page first.",
  "Writing the page text summary...",
  "Could not write the page text summary.",
  "Open in panel",
  "Back",
] as const;

export const TEXT_FOCUS_CONFIRM = [
  "Focus mode",
  "Ends after",
  "3 hours",
  "While on: no jokes, no pin nudges, no inline quiz offers, no page highlights, no inline mark buttons. Scan still works; results show only in the panel.",
  "Turn on",
  "Turn off",
  "Cancel",
  "Focus mode ends at 14:30.",
] as const;

export const TEXT_JOKE_CLOUD = ["Close joke"] as const;

export const TEXT_HL_HOVER_MENU = [
  "New",
  "Known",
  "Learning",
  "Add to list",
  "Not this meaning",
  "No other meaning known",
  "Not synced",
  "In lists: Networking basics",
  "Also written: SYN-ACK",
  "Networking > TCP",
  "Delete",
  "Ignore from now on",
  "Also known as:",
  "Undo",
] as const;

/** Named hover-menu strings: read these by key, not by TEXT_HL_HOVER_MENU position. Each value is one TEXT_HL_HOVER_MENU entry. */
export const HL_HOVER_MENU_TEXT = {
  offline: TEXT_HL_HOVER_MENU[6],
  noMeaning: TEXT_HL_HOVER_MENU[5],
  notThisMeaning: TEXT_HL_HOVER_MENU[4],
  addToList: TEXT_HL_HOVER_MENU[3],
  alsoKnownAs: TEXT_HL_HOVER_MENU[12],
  undoMerge: TEXT_HL_HOVER_MENU[13],
} as const;

export const TEXT_HL_WHICH_ONE = [
  "Which one?",
  "Window",
  "Networking > TCP",
  "Software > UI",
  "Word on the page: window",
] as const;

/** Named which-one strings: read these by key, not by TEXT_HL_WHICH_ONE position. Each value is one TEXT_HL_WHICH_ONE entry. */
export const HL_WHICH_ONE_TEXT = {
  title: TEXT_HL_WHICH_ONE[0],
  wordTemplate: TEXT_HL_WHICH_ONE[4],
} as const;

export const TEXT_BLOCK_MENU = [
  "All New",
  "All Known",
  "All Learning",
  "Add all to list",
  "Mixed",
  "Concepts in this block",
  "Not shown as a word in the text",
] as const;

/** Named block-menu strings: read these by key, not by TEXT_BLOCK_MENU position. Each value is one TEXT_BLOCK_MENU entry. */
export const BLOCK_MENU_TEXT = {
  allNew: TEXT_BLOCK_MENU[0],
  allKnown: TEXT_BLOCK_MENU[1],
  allLearning: TEXT_BLOCK_MENU[2],
  addAll: TEXT_BLOCK_MENU[3],
  mixed: TEXT_BLOCK_MENU[4],
  title: TEXT_BLOCK_MENU[5],
  notInText: TEXT_BLOCK_MENU[6],
} as const;

export const TEXT_IMAGE_PIN_MENU = [
  "All New",
  "New",
  "This image is one block.",
  "Concepts in this image",
  "All Known",
  "All Learning",
  "Add all to list",
  "Known",
  "Learning",
  "Add to list",
  "Could not read this image.",
] as const;

/** Named image-pin-menu strings: read these by key, not by TEXT_IMAGE_PIN_MENU position. Each value is one TEXT_IMAGE_PIN_MENU entry. */
export const IMAGE_PIN_MENU_TEXT = {
  note: TEXT_IMAGE_PIN_MENU[2],
  header: TEXT_IMAGE_PIN_MENU[3],
  error: TEXT_IMAGE_PIN_MENU[10],
  addAll: TEXT_IMAGE_PIN_MENU[6],
} as const;

/**
 * Image-menu copy of the prototype that is not in the approved inventory yet (screen-inventory.json),
 * kept apart from TEXT_IMAGE_PIN_MENU so the inventory guards stay exact.
 */
export const IMAGE_PIN_PENDING_COPY = {
  allInImage: "All in this image",
  notRead: "Concepts are not read from images yet.",
} as const;

export const TEXT_INLINE_QUIZ_PIN = ["Quiz this section", "Up to 5 questions"] as const;

/**
 * Section quiz pin copy that is not in the approved inventory yet (screen-inventory.json), kept
 * apart from TEXT_INLINE_QUIZ_PIN so the inventory guards stay exact.
 */
export const INLINE_QUIZ_PIN_PENDING_COPY = {
  dismiss: "Dismiss",
} as const;

export const TEXT_LIST_PICKER = [
  "Add to list",
  "Pick a list",
  "You have no lists yet.",
  "New list",
  "Add",
  "Cancel",
  "Could not load your lists.",
  "Added to Networking basics.",
] as const;

/** Named list-picker strings: read these by key, not by TEXT_LIST_PICKER position. Each value is one TEXT_LIST_PICKER entry. */
export const LIST_PICKER_TEXT = {
  title: TEXT_LIST_PICKER[0],
  prompt: TEXT_LIST_PICKER[1],
  noLists: TEXT_LIST_PICKER[2],
  add: TEXT_LIST_PICKER[4],
  newList: TEXT_LIST_PICKER[3],
  cancel: TEXT_LIST_PICKER[5],
  loadFailed: TEXT_LIST_PICKER[6],
} as const;

/** List-picker row label: the list name with its concept count in parentheses, as in the prototype ("Networking basics (5)"). */
export function listPickerRowLabel(name: string, count: number): string {
  return `${name} (${count})`;
}

/** Today tab: its label and the one suggestion copy per rule (the buttons reuse the scan results labels). Not in the approved inventory yet (screen-inventory.json), so kept out of the TEXT_ guards like the other pending copy. */
export const TODAY_COPY = {
  tab: "Today",
  daily: (due: number) => `Five minutes: ${due} due.`,
  newConcepts: (count: number) => `${count} new ${count === 1 ? "concept" : "concepts"} on this page.`,
  noGoals: "No goals yet. Add one to start a track.",
  rest: "Nothing is due today. Rest.",
  readStep: (goal: string, concept: string | null) =>
    concept === null ? `Next step: read for ${goal}.` : `Next step: read ${concept} for ${goal}.`,
  addSourceStep: (goal: string) => `Next step: add a source to ${goal}.`,
  lessonStep: (title: string | null | undefined, goal: string) =>
    title === null || title === undefined
      ? `Next step: lesson for ${goal}.`
      : `Next step: lesson ${title} for ${goal}.`,
  openPath: "Open path",
} as const;

/** First-run card on the Today tab: its title, the three steps with their buttons, the done mark and Skip. Not in the approved inventory yet, kept out of the TEXT_ guards like TODAY_COPY. */
export const FIRST_RUN_COPY = {
  title: "Get started",
  goal: "Set a goal with a date on a track",
  model: "Choose a model in Settings",
  firstPage: "Scan this page",
  openGoal: "Open Goals",
  openModel: "Open Models",
  openFirstPage: "Open This page",
  done: "Done",
  skip: "Skip",
};

/** Today tab: the weekly pace card, one line per correction the weekly check picks, with its two buttons. */
export const PACE_COPY = {
  behind: (goal: string, conceptsPerWeek: number) =>
    `${goal} is behind its date. Aim for ${conceptsPerWeek} ${conceptsPerWeek === 1 ? "concept" : "concepts"} a week.`,
  moveDate: (goal: string) => `${goal} is past its date. Move the date.`,
  onTrack: (goal: string) => `${goal} is on track for its date.`,
  gotIt: "Got it",
  changeDate: "Change date",
} as const;

/** The next step the daily read names: a page to read for a goal, a source to add to it, or a lesson of a path. */
export interface NextStepCopyInput {
  readonly kind: "read" | "add_source" | "lesson";
  readonly goal_name: string;
  readonly concept_name: string | null;
  readonly lesson_title?: string | null;
}

/** Text of a next step; the Today tab suggestion and the empty daily card show the same line. */
export function nextStepCopy(step: NextStepCopyInput): string {
  switch (step.kind) {
    case "read":
      return TODAY_COPY.readStep(step.goal_name, step.concept_name);
    case "add_source":
      return TODAY_COPY.addSourceStep(step.goal_name);
    case "lesson":
      return TODAY_COPY.lessonStep(step.lesson_title, step.goal_name);
    default: {
      const unhandled: never = step.kind;
      throw new Error(`no next step copy for kind ${String(unhandled)}`);
    }
  }
}

/** Today tab: the lowering question card. The two buttons set the concept to Learning or keep it Known. */
export const LOWER_QUESTION_COPY = {
  markedKnown: "Marked Known.",
  failedIn: (word: string) => `Failed in: ${word}.`,
  failedAnswer: "Failed answer.",
  question: "Question",
  yourAnswer: "Your answer",
  more: (count: number) => `${count} more to check.`,
  moveToLearning: "Move to Learning",
  keepAsKnown: "Keep as Known",
} as const;

export const TEXT_SCAN_RESULTS = [
  "This page",
  "Scan page",
  "Sort by",
  "Name",
  "Added date",
  "Last viewed",
  "Relevance",
  "A to Z",
  "Z to A",
  "Newest first",
  "Oldest first",
  "Most recent first",
  "Least recent first",
  "Most relevant first",
  "Least relevant first",
  "Known",
  "Learning",
  "New",
  "Add to list",
  "Add all concepts of topic",
  "Quiz this topic",
  "Knowledge summary",
  "Focus mode",
  "Library",
  "Goals",
  "Settings",
  "Scan a page to see its concepts.",
  "Scanning...",
  "Could not scan this page.",
  "Server down. Scan is off.",
  "Focus mode is on. Results show only here.",
  "Concepts that could not be read:",
] as const;

/** Named scan-tab strings: read these by key, not by TEXT_SCAN_RESULTS position. Each value is one TEXT_SCAN_RESULTS entry. */
export const SCAN_RESULTS_TEXT = {
  scan: TEXT_SCAN_RESULTS[0],
  review: TEXT_SCAN_RESULTS[23],
  tracks: TEXT_SCAN_RESULTS[24],
  settings: TEXT_SCAN_RESULTS[25],
} as const;

export const TEXT_SUMMARY_PANEL = [
  "Knowledge summary",
  "Page text summary",
  "Topics on this page",
  "Concepts per topic",
  "Scan the page first.",
  "Writing the page text summary...",
  "Could not write the page text summary.",
  "Back to scan results",
  "Add all concepts of topic",
] as const;

export const TEXT_REVIEW = [
  "Review",
  "Sort by",
  "Name",
  "Added date",
  "Last viewed",
  "Relevance",
  "A to Z",
  "Z to A",
  "Newest first",
  "Oldest first",
  "Most recent first",
  "Least recent first",
  "Most relevant first",
  "Least relevant first",
  "New",
  "Learning",
  "Known",
  "Quiz me",
  "Add to list",
  "No concepts yet. Scan a page first.",
  "Could not load concepts.",
  "Not synced",
  "Search concepts",
  "N of M concepts",
  "Only this page",
  "Collapse all",
  "Expand all",
  "Delete",
  "Ignore from now on",
  "Yes, delete",
  "Yes, ignore",
  "Cancel",
  "Delete? A later scan can bring it back as New.",
  "Ignore from now on? It is hidden and never found again.",
] as const;

/** Named review strings: read these by key, not by TEXT_REVIEW position. Each value is one TEXT_REVIEW entry. */
export const REVIEW_TEXT = {
  new: TEXT_REVIEW[14],
  learning: TEXT_REVIEW[15],
  known: TEXT_REVIEW[16],
  quiz: TEXT_REVIEW[17],
  noConcepts: TEXT_REVIEW[19],
  loadFailed: TEXT_REVIEW[20],
  search: TEXT_REVIEW[22],
  searchLabel: TEXT_REVIEW[22],
  count: TEXT_REVIEW[23],
  onlyPage: TEXT_REVIEW[24],
  collapseAll: TEXT_REVIEW[25],
  expandAll: TEXT_REVIEW[26],
  delete: TEXT_REVIEW[27],
  ignore: TEXT_REVIEW[28],
  yesDelete: TEXT_REVIEW[29],
  yesIgnore: TEXT_REVIEW[30],
  cancel: TEXT_REVIEW[31],
  deleteNote: TEXT_REVIEW[32],
  ignoreNote: TEXT_REVIEW[33],
} as const;

/**
 * Concept evidence under a review row: the toggle, the load lines, and the plain-words evidence lines.
 * Kind and outcome words are looked up by the core's value; a value with no entry shows the general line.
 * English only.
 */
export const CONCEPT_EVIDENCE_COPY = {
  toggleName: (label: string) => `Evidence for ${label}`,
  toggle: (stateWord: string) => `${stateWord} evidence`,
  noState: "Not set",
  loading: "Loading the evidence.",
  empty: "No evidence yet.",
  loadFailed: "The evidence did not load.",
  retry: "Retry",
  question: "Question",
  yourAnswer: "Your answer",
  changed: (from: string, to: string) => `Changed from ${from} to ${to}.`,
  general: "Recorded evidence.",
  markedAs: (stateWord: string) => `You marked it ${stateWord}`,
  markCleared: "You cleared the mark.",
  lowerLowered: "Answered a lower question: moved to Learning.",
  lowerKept: "Answered a lower question: kept as Known.",
  kinds: {
    explain_back: "Explained it",
    cold_test: "Cold test",
    source_quiz: "Quiz on the source",
    study_quiz: "Study quiz",
    course: "Course check",
    exam: "Exam",
    project: "Project",
    calibration: "Calibration",
    transcript: "Transcript",
  },
  outcomes: {
    set: "marked",
    correct: "passed",
    partial: "partly passed",
    wrong: "failed",
    skipped: "skipped",
  },
} as const;

/**
 * Scan-status copy of the panel strip and jobs line. English only; panels read these keys and hold no literal.
 * State words are one case (capital first letter); `{done}`, `{total}`, `{n}`, `{m}` are filled by the caller.
 * Declared before FAILURE_PENDING_COPY, which reads noReason and noEngine from it.
 */
export const SCAN_STATUS_COPY = {
  state: {
    scanning: "Scanning",
    failed: "Failed",
    done: "Done",
    stopped: "Stopped",
  },
  progressDone: "{done} of {total} done",
  stopScan: "Stop scan",
  retry: "Retry",
  openSettings: "Open Settings",
  copy: "Copy",
  copied: "Copied",
  details: "Details",
  errorCodeLabel: "Error code",
  errorLabel: "Error",
  noReason: "Scan failed for a reason we cannot show. Try again. If it repeats, copy the details below.",
  noEngine: "No model available. Set up a local model or a cloud model under Cloud models in Settings.",
  serverUnreachable: "Cannot reach the kata server. Check the server URL in Settings, then try again.",
  scanPageDisabledHint: "Scanning is off for this page. Turn it on in Settings to scan.",
  /** Context line labels of a failure's details block: job id, time and chunk. */
  detailLabel: {
    job: "Job",
    time: "Time",
    chunk: "Part",
  },
  jobs: {
    source: "Source",
    open: "Open",
  },
} as const;

/**
 * Review-screen copy that is not in the approved inventory yet (screen-inventory.json), kept
 * apart from TEXT_REVIEW so the inventory guards stay exact. Move these in once the owner approves them.
 */
export const REVIEW_PENDING_COPY = {
  otherArea: "Other concepts",
  noConceptsToReview: "No concepts to review",
} as const;

/**
 * Copy of a concept scan refused while exam mode is on (failure code exam_mode). Kept apart from
 * FAILURE_PENDING_COPY so the screen inventory pin stays exact. Wording pending owner approval.
 */
export const EXAM_MODE_COPY = {
  happened: "This page was not scanned because exam mode is on.",
  cause: "Scanning is off while exam mode is on.",
  next: "Turn exam mode off to scan.",
} as const;

/**
 * Copy of each provider error reason the add-on shows: what happened, the cause, and the next step.
 * secret_blocked is not here: its copy is its FAILURE_PENDING_COPY entry. Kept apart from
 * FAILURE_PENDING_COPY so the screen inventory pin stays exact. Wording pending owner approval.
 */
export const PROVIDER_REASON_COPY = {
  no_credit: {
    happened:
      "The cloud provider refused the request because the account has no credit.",
    cause: "The balance of this key is used up.",
    next: "Add credit at the provider, then try again.",
    action: "cloudKey",
  },
  key_rejected: {
    happened: "The cloud provider rejected the key.",
    cause: "The key is wrong, expired or revoked.",
    next: "Check the setup under Cloud models in Settings and save it again.",
    action: "cloudKey",
  },
  model_not_found: {
    happened: "The cloud provider does not know the model.",
    cause: "The model name is wrong or this key cannot use it.",
    next: "Check the provider and the model under Cloud models in Settings.",
    action: "cloudKey",
  },
  too_large: {
    happened: "The text is too large for one request.",
    cause: "The model or the server accepts less text at once.",
    next: "Select a shorter part, or choose another model in Settings.",
    action: "models",
  },
  offline: {
    happened: "The cloud provider could not be reached.",
    cause: "Your connection is down or the provider address is wrong.",
    next: "Check your connection, then try again.",
  },
  permission_missing: {
    happened:
      "The browser does not allow access to the address of the cloud provider.",
    cause: "Access to that address was not granted.",
    next: "Open Cloud models in Settings and press Test models to allow it.",
    action: "cloudKey",
  },
} as const satisfies Record<
  Exclude<ProviderReason, "secret_blocked">,
  {
    readonly happened: string;
    readonly cause: string;
    readonly next: string;
    readonly action?: FailureAction;
  }
>;

/**
 * Failure copy for failureMessage, keyed by failure code (server code or client error). Each code entry
 * has three parts: what happened, the cause, and the next step. Wording pending owner approval.
 * relay_timeout_no_cloud_key replaces relay_timeout when no cloud key was set.
 * succeededCount is the one plain-text entry that is not a failure code; failureMessages.ts skips it.
 * A plain-text code entry is a placeholder line with no cause or next part. A code whose next step is in
 * Settings carries an action naming its page ("cloudKey" for the cloud key, "models" for the local model): a line entry takes it as `{ line, action }`, a three-part entry as a field.
 */
export const FAILURE_PENDING_COPY = {
  local_unreachable: {
    happened: "The PC worker could not be reached.",
    cause: "It is off or cannot reach the server.",
    next: "Start the PC worker, then try again.",
  },
  local_timeout: {
    happened: "The PC worker did not answer in time.",
    cause: "It is busy or too slow for this request.",
    next: "Try again in a few minutes.",
  },
  local_busy: {
    happened: "The PC worker is busy with another request.",
    cause: "It handles one request at a time.",
    next: "Try again in a moment.",
  },
  cloud_error: {
    happened: "The cloud model returned an error.",
    cause: "The cloud service is busy or unavailable.",
    next: "Try again in a few minutes.",
  },
  all_failed: {
    happened: "No model could finish this request.",
    cause: "The PC worker and the cloud model both failed.",
    next: "Try again later, or check Settings.",
  },
  relay_offline: {
    happened: "The PC worker is offline.",
    cause: "It is not running or cannot reach the server.",
    next: "Start the PC worker, then try again.",
  },
  relay_timeout: {
    happened: "The PC worker did not answer in time.",
    cause: "It is busy or too slow for this request.",
    next: "Try again in a few minutes.",
  },
  relay_timeout_no_cloud_key: {
    happened: "The PC worker did not answer in time.",
    cause: "No cloud model was set up, so there was no fallback to a cloud model.",
    next: "Set up a cloud model under Cloud models in Settings, then try again.",
    action: "cloudKey",
  },
  model_error: {
    happened: "The local model returned an error.",
    cause: "The model failed on this request or is not loaded.",
    next: "Check the model in Settings, then try again.",
    action: "models",
  },
  parse_error: {
    happened: "The model's answer could not be read.",
    cause: "It was not in the expected format.",
    next: "Try again in a few minutes.",
  },
  provider_unavailable: {
    happened: "No model provider is available on the PC worker.",
    cause: "The provider is not installed or not running there.",
    next: "Start the provider on the PC worker, then try again.",
  },
  no_cloud_key: {
    happened: "No cloud model is set up.",
    cause: "This step needs a cloud model and none is set up.",
    next: "Add a setup under Cloud models in Settings.",
    action: "cloudKey",
  },
  // Placeholder wording: the error-messages stage owns the wording of this line.
  no_engine: { line: SCAN_STATUS_COPY.noEngine, action: "models" },
  // Placeholder wording: the error-messages stage owns the wording of this line.
  secret_blocked:
    "A secret was found in the text, so it was not sent to the cloud.",
  permission_refused: {
    happened: "The browser did not allow access to the local model address.",
    cause: "Access to that address was refused.",
    next: "Press Save in Settings to allow access to the address, then try again.",
    action: "models",
  },
  probe_failed: {
    happened: "The local model server did not answer the model list check.",
    cause: "The server is not running or the address is wrong.",
    next: "Check the server and its address in Settings, then check again.",
    action: "models",
  },
  bad_key: {
    happened: "The Anthropic key was refused.",
    cause: "The key is wrong, revoked or out of credit.",
    next: "Check the setup under Cloud models in Settings and save it again.",
    action: "cloudKey",
  },
  network: {
    happened: "Kata could not reach the server.",
    cause: "Your connection is down or the server address is wrong.",
    next: "Check your connection, then try again.",
  },
  http_401: {
    happened: "The server did not accept your sign-in.",
    cause: "Your session has ended.",
    next: "Sign in again.",
  },
  http_403: {
    happened: "The server refused this action for your account.",
    cause: "Your account does not have permission for it.",
    next: "Ask the owner of the server for access.",
  },
  http_404: {
    happened: "The server does not have this page.",
    cause:
      "The server address is out of date or the server is an older version.",
    next: "Update the extension or check the server address in Settings.",
    action: "connection",
  },
  http_5xx: {
    happened: "The server failed while it handled the request.",
    cause: "The server has a fault of its own.",
    next: "Try again in a few minutes.",
  },
  // The no-reason line of SCAN_STATUS_COPY: the unknown failure gives no cause, so it is one plain line.
  unknown: SCAN_STATUS_COPY.noReason,
  succeededCount: "parts succeeded",
} as const;

/** Inventory pin of the failure-pending screen: every FAILURE_PENDING_COPY part flattened, verbatim from tests/fixtures/screen-inventory.json. */
export const TEXT_FAILURE_PENDING: readonly string[] = Object.values(
  FAILURE_PENDING_COPY,
).flatMap((entry) => {
  if (typeof entry === "string") return [entry];
  if ("line" in entry) return [entry.line];
  return [entry.happened, entry.cause, entry.next];
});

/**
 * Scan-strip copy that is not a failure row: the label of a failed chunk's Details.
 * Wording pending owner approval.
 */
export const STRIP_PENDING_COPY = {
  details: "Details",
  /** Count line after the strip's failed rows: "1 part failed" for one, "N parts failed" for more. */
  failedOne: "part failed",
  failedMany: "parts failed",
  /** Capitalised label that starts a failed part's row: "Part 2 of 3". */
  partLabel: "Part",
  retryFailed: "Retry failed parts",
} as const;

/** Compact panel header: the app name shown beside the connection status. */
export const TEXT_APP_NAME = "kata";

/**
 * Inline copy of the connection, sign-in, course, known-row and add-domain screens that is not in the
 * approved inventory yet. Panels read these keys and never hold their own literal.
 */
export const INLINE_PENDING_COPY = {
  changeServer: "Change server",
  disconnect: "Disconnect",
  serverDownUnsynced: "Server down, {n} not synced",
  cancel: "Cancel",
  enterServerUrl: "Enter the server URL",
  serverUrlPlaceholder: "https://kata.example.com",
  courseCounter: "{done} of {total}",
  knownSaved: "Saved",
  knownQueuedOffline: "Queued offline",
  knownFailed: "Failed to save",
  localModel: "Local model",
  addDomain: "Add area",
} as const;

export const TEXT_COURSES_TAB = [
  "Courses",
  "Lists",
  "Lists are drafts. A list becomes a course when you generate it.",
  "You have no courses yet.",
  "You have no lists yet.",
  "Open course",
  "Open list",
  "New list",
  "Generate course",
  "Sort by",
  "Name",
  "Added date",
  "Last viewed",
  "Relevance",
  "A to Z",
  "Z to A",
  "Newest first",
  "Oldest first",
  "Most recent first",
  "Least recent first",
  "Most relevant first",
  "Least relevant first",
  "Version 2",
  "Could not load courses.",
  "Server down. Generate course is off.",
  "Delete course",
  "Delete this course?",
  "Yes, delete",
  "Could not delete the course.",
  "This course is not published yet.",
  "Queued",
  "Building",
  "Ready",
  "Could not build",
] as const;

/** Named courses-tab strings: read these by key, not by TEXT_COURSES_TAB position. Each value is one TEXT_COURSES_TAB entry. */
export const COURSES_TAB_TEXT = {
  courses: TEXT_COURSES_TAB[0],
  lists: TEXT_COURSES_TAB[1],
  listsNote: TEXT_COURSES_TAB[2],
  noCourses: TEXT_COURSES_TAB[3],
  noLists: TEXT_COURSES_TAB[4],
  openList: TEXT_COURSES_TAB[6],
  newList: TEXT_COURSES_TAB[7],
  openCourse: TEXT_COURSES_TAB[5],
  generate: TEXT_COURSES_TAB[8],
  loadFailed: TEXT_COURSES_TAB[23],
  serverDown: TEXT_COURSES_TAB[24],
  deleteCourse: TEXT_COURSES_TAB[25],
  deleteAsk: TEXT_COURSES_TAB[26],
  deleteYes: TEXT_COURSES_TAB[27],
  deleteFailed: TEXT_COURSES_TAB[28],
  notPublished: TEXT_COURSES_TAB[29],
  sortBy: TEXT_COURSES_TAB[9],
  aToZ: TEXT_COURSES_TAB[14],
  zToA: TEXT_COURSES_TAB[15],
} as const;

/** Courses tab line and button shown after the list poll stops waiting on a course still in progress. */
export const COURSE_WAIT_COPY = {
  line: "This course is taking longer than expected. The server may be busy or stopped.",
  checkAgain: "Check again",
} as const;

/**
 * Label of a course version, shown as `${COURSE_VERSION_LABEL} ${version}` (the pinned
 * TEXT_COURSES_TAB[22] and TEXT_COURSE_DETAIL[7] keep the version 2 text verbatim).
 */
export const COURSE_VERSION_LABEL = "Version";

/** Build-state label of a course card, one per CourseState. */
export const COURSE_STATE_TEXT = {
  queued: "Queued",
  running: "Building",
  ready: "Ready",
  failed: "Could not build",
} as const;

export const TEXT_LIST_DETAIL = [
  "List",
  "This list is a draft. It is not a course.",
  "Rename",
  "Delete list",
  "Remove",
  "Add all concepts of topic",
  "Generate course",
  "Back",
  "This list is empty. Add concepts from a scan.",
  "Could not load this list.",
] as const;

export const TEXT_LIST_EDIT = [
  "List name",
  "Save",
  "Cancel",
  "Could not save the list.",
  "A list with this name exists.",
] as const;

export const TEXT_LIST_DELETE = [
  "Delete this list?",
  "The concepts stay marked as they are. Courses made from this list stay.",
  "Delete list",
  "Cancel",
  "Could not delete the list.",
] as const;

const TEXT_TRACK_DELETE = [
  "Delete this track?",
  "Delete track",
  "Cancel",
  "Could not delete the track.",
] as const;

export const TEXT_COURSE_GENERATE = [
  "Generate course",
  "New concepts are in the course.",
  "Known concepts are left out.",
  "Learning concepts start at: 3-7 days",
  "Add an exam",
  "The exam questions differ from the practice questions. Passing confirms a concept is learned.",
  "Generate",
  "Cancel",
  "Generating...",
  "Could not generate the course.",
  "Server down. Generate course is off.",
  "Give the course a title.",
  "List",
  "No list",
] as const;

export const TEXT_COURSE_DETAIL = [
  "Course preview",
  "Learning concepts start at: 3-7 days",
  "Change start",
  "Open course page",
  "Regenerate",
  "Start exam",
  "Back",
  "Version 2",
  "Could not load the course.",
  "Remove course",
  "Remove this course?",
  "Remove",
  "Could not remove the course.",
] as const;

export const TEXT_COURSE_REGENERATE = [
  "Regenerate course",
  "Regenerate replaces this course. The new course is version 2.",
  "Carried over",
  "Concept states are kept.",
  "New",
  "Concepts added by new sources.",
  "Learning concepts start at: 3-7 days",
  "Regenerate",
  "Cancel",
  "Could not regenerate the course.",
] as const;

// Index 4 ("No course items yet.") is no longer rendered by the course page; kept so the indexes stay put.
export const TEXT_COURSE_PAGE = [
  "Course items",
  "Start exam",
  "Back to panel",
  "Could not load the course page.",
  "No course items yet.",
  "No concepts in this course yet.",
  "{known} of {total} known",
] as const;

export const TEXT_QUIZ_RUN = [
  "Question 1 of 5",
  "Next",
  "Finish",
  "Stop quiz",
  "Source:",
  "Tier 1",
  "General reference",
  "Could not write questions for this topic.",
  "Server down. Quiz is off.",
  "Writing questions...",
] as const;

/** Named quiz-run strings: read these by key, not by TEXT_QUIZ_RUN position. Each value is one TEXT_QUIZ_RUN entry. */
export const QUIZ_RUN_TEXT = {
  stop: TEXT_QUIZ_RUN[3],
  error: TEXT_QUIZ_RUN[7],
  offline: TEXT_QUIZ_RUN[8],
  loading: TEXT_QUIZ_RUN[9],
} as const;

export const TEXT_QUIZ_END = [
  "Mark as New",
  "Quiz result",
  "Right answers move New concepts to Learning.",
  "Mark as Known",
  "I know SYN",
  "Add to list",
  "Done",
  "Not synced",
] as const;

export const TEXT_EXAM_RUN = [
  "Exam",
  "Question 1 of 10",
  "Source: Tier 1",
  "Next",
  "Finish exam",
  "Leave exam",
  "Could not load the exam.",
  "Turn on focus mode for the exam.",
] as const;

export const TEXT_EXAM_RESULT = [
  "Exam result",
  "Known",
  "Needs practice",
  "Right answers confirm the concept as Known. Nothing is lowered.",
  "Open course items",
  "Done",
  "Could not load the result.",
] as const;

export const TEXT_TRACKS_TAB = [
  "Tracks",
  "You have no tracks yet.",
  "Open track",
  "New track",
  "Sort by",
  "Name",
  "Added date",
  "Last viewed",
  "Relevance",
  "A to Z",
  "Z to A",
  "Newest first",
  "Oldest first",
  "Most recent first",
  "Least recent first",
  "Most relevant first",
  "Least relevant first",
  "Progress",
  "Velocity",
  "Too slow for the deadline.",
  "Could not load tracks.",
] as const;

export const TEXT_TRACK_CREATE = [
  "New track",
  "Name",
  "Goal",
  "Deadline",
  "Time budget (optional)",
  "Create track",
  "Cancel",
  "Could not create the track.",
] as const;

/** Error line of the create form for a time budget that is not a positive whole number of minutes. Not in the inventory yet: wording pending owner approval. */
export const TRACK_BUDGET_INVALID = "Time budget must be a whole number of minutes, above zero.";

export const TEXT_TRACK_DETAIL = [
  "Track",
  "Goal",
  "Deadline",
  "Progress",
  "Velocity",
  "Finish date: 3 weeks earlier than planned.",
  "Too slow for the deadline.",
  "Progress dropped because a new source added concepts.",
  "Sources",
  "Add source",
  "Create list from missing concepts",
  "Quiz this track",
  "Generate course",
  "Enter exam results",
  "Sort by",
  "Name",
  "Added date",
  "Last viewed",
  "Relevance",
  "A to Z",
  "Z to A",
  "Newest first",
  "Oldest first",
  "Most recent first",
  "Least recent first",
  "Most relevant first",
  "Least relevant first",
  "Back",
  "This track has no sources yet.",
  "Could not load the track.",
  "Not set yet.",
  ...TEXT_TRACK_DELETE,
] as const;

export const TEXT_SOURCE_ADD = [
  "Add source",
  "Paste text",
  "Choose file",
  "Use current page",
  "Add source",
  "Cancel",
  "Reading the source...",
  "Could not read this source.",
  "Nothing here looks like teaching content.",
] as const;

/** Reason line on the add-source screen when the track has no goal yet: no source is sent. */
export const SOURCE_ADD_NO_GOAL = "This track has no goal yet. Set a goal before you add a source.";

export const TEXT_SOURCE_CONFIRM_TREE = [
  "Confirm new topics",
  "These concepts join the track at once. Progress may drop.",
  "Remove",
  "Add to track",
  "Cancel",
  "Could not read this source.",
  "Adding to the track failed. Try again.",
] as const;

export const TEXT_EXAM_RESULT_ENTRY = [
  "Enter exam results",
  "Date",
  "Passed",
  "Not passed",
  "Score",
  "Domain scores (optional)",
  "Add domain score",
  "Save result",
  "Cancel",
  "Could not save the result.",
] as const;

export const TEXT_EXAM_RESULT_PROPOSALS = [
  "Concepts to review",
  "These concepts are in domains with a low score. Move a concept to Learning only if you agree.",
  "Move to Learning",
  "Keep Known",
  "Pick topics by hand",
  "Done",
  "No domain scores were entered.",
  "Could not load the proposals.",
] as const;

export const TEXT_SETTINGS_HOME = [
  "Settings",
  "Connection",
  "Auto-scan sites",
  "Jokes",
  "Appearance",
  "Allowed sources",
  "Ignored words and topics",
  "Cloud models",
] as const;

/** Cloud key settings page: the key field, its buttons, the stored-key line, usage and notices. */
export const TEXT_CLOUD_KEY = {
  kindAnthropic: "Anthropic",
  kindOpenai: "OpenAI-compatible",
  engineOrderLabel: "Engine order",
  engineAuto: "Automatic",
  engineLocalFirst: "Local first",
  engineCloudFirst: "Cloud first",
  back: "Back to settings",
  storage:
    "The key is stored in this browser profile and anyone with access to this browser profile can read it.",
  usageTitle: "Add-on tokens today",
  saved: "Key saved.",
  engineStatusLast: "Last answered by:",
  engineStatusLocal: "local model",
  engineStatusCloud: "cloud",
  engineStatusNone: "No call yet",
  engineMissingLocal: "No local model reachable",
  engineMissingCloud: "No cloud model set up",
  engineMissingBoth: "No local model reachable and no cloud model set up",
  engineMissingImages: "Reading images needs a cloud model set up under Cloud models in Settings.",
  engineMissingPermission: "Press Save in Settings to allow this host",
  engineMissingLocalPermission:
    "The local model host is not allowed in this browser. Press Save in Settings to allow it.",
} as const;

export const TEXT_SETTINGS_CONNECTION = [
  "Connection",
  "Server URL",
  "Device label",
  "Connected",
  "Server down",
  "Sign out",
  "Back",
] as const;

export const TEXT_SIGNOUT_CONFIRM = [
  "Sign out of this device?",
  "3 marks are not synced. They are lost if you sign out now.",
  "Sign out",
  "Cancel",
  "Could not sign out.",
] as const;

/** Sign-out note for exactly one unsynced mark; other counts use the plural TEXT_SIGNOUT_CONFIRM[1]. */
export const SIGNOUT_UNSYNCED_ONE =
  "1 mark is not synced. It is lost if you sign out now.";

export const TEXT_SETTINGS_SITES = [
  "Auto-scan sites",
  "These sites are scanned when you open them.",
  "Remove",
  "Back",
  "No sites yet.",
  "Add this site",
] as const;

export const TEXT_SETTINGS_JOKES = [
  "Jokes",
  "Show jokes",
  "At most once every",
  "2 hours",
  "Source",
  "Jokes never show during a quiz, while marking or in focus mode.",
  "Back",
] as const;

/** Joke interval choices of the jokes page, as the prototype lists them: stored hours with their label. */
export const JOKE_INTERVAL_OPTIONS = [
  { hours: 1, label: "1 hour" },
  { hours: 2, label: "2 hours" },
  { hours: 4, label: "4 hours" },
  { hours: 8, label: "8 hours" },
] as const;

/** Joke sources of the jokes page, JokeAPI first; the second one is not stored by the core yet. */
export const JOKE_SOURCE_OPTIONS = ["JokeAPI", "icanhazdadjoke"] as const;

export const TEXT_SETTINGS_APPEARANCE = [
  "Appearance",
  "Theme",
  "Light",
  "Dark",
  "System",
  "Back",
] as const;

export const TEXT_SETTINGS_ALLOWLIST = [
  "Allowed sources",
  "Tier 1",
  "Tier 2",
  "General reference. Used for practice only, never for exams.",
  "Add domain",
  "Domains you add start in Tier 2.",
  "Make Tier 1",
  "Remove",
  "Free to read without an account only.",
  "Back",
] as const;

/** Pending section copy of the allowed sources page: off-inventory copy, not yet approved in screen-inventory.json, so kept out of TEXT_SETTINGS_ALLOWLIST. */
export const OFF_INVENTORY_SETTINGS_ALLOWLIST = ["Pending", "Trust"] as const;

/** Add-a-source copy of the allowed sources page: off-inventory copy, kept out of TEXT_SETTINGS_ALLOWLIST. */
export const OFF_INVENTORY_QUIZ_SOURCE = [
  "Quiz source address",
  "Add",
  "Only https addresses can be added.",
  "Reading this source. Questions appear when they are ready.",
  "This site is not trusted yet. Trust it above, then add the address again.",
] as const;

/** Name attribute of the add-domain input in the allowed sources form; a form field name, not visible copy. */
const SETTINGS_DOMAIN_FIELD_NAME = "domain";

export const TEXT_IGNORED_LIST = [
  "Ignored words and topics",
  "Ignored words and topics are hidden from scans and highlights.",
  "Nothing is ignored.",
  "Restore",
  "Back",
  "Topic",
  "Word",
  "Restored.",
  "Could not restore this word or topic.",
] as const;

export const TEXT_PAGE_CHANGED = [
  "Page changed",
  "Page changed, scanning...",
  "The page changed. New words are marked. Your marks stay as they are.",
  "Focus mode is on. New words show only in the panel.",
  "Server down. Scan is off.",
  "Show in panel",
  "Back",
] as const;

/** Named panel strings: the panel files read these by key, not by TEXT_<ID> position. Each value is one entry of the named TEXT_ array. */
export const IGNORED_LIST_TEXT = {
  title: TEXT_IGNORED_LIST[0],
  note: TEXT_IGNORED_LIST[1],
  empty: TEXT_IGNORED_LIST[2],
  restore: TEXT_IGNORED_LIST[3],
  back: TEXT_IGNORED_LIST[4],
  topic: TEXT_IGNORED_LIST[5],
  word: TEXT_IGNORED_LIST[6],
  restored: TEXT_IGNORED_LIST[7],
  restoreFailed: TEXT_IGNORED_LIST[8],
} as const;

export const COURSE_DETAIL_TEXT = {
  preview: TEXT_COURSE_DETAIL[0],
  startNote: TEXT_COURSE_DETAIL[1],
  changeStart: TEXT_COURSE_DETAIL[2],
  openPage: TEXT_COURSE_DETAIL[3],
  regenerate: TEXT_COURSE_DETAIL[4],
  startExam: TEXT_COURSE_DETAIL[5],
  back: TEXT_COURSE_DETAIL[6],
  loadFailed: TEXT_COURSE_DETAIL[8],
  remove: TEXT_COURSE_DETAIL[9],
  removeQuestion: TEXT_COURSE_DETAIL[10],
  removeConfirm: TEXT_COURSE_DETAIL[11],
  removeFailed: TEXT_COURSE_DETAIL[12],
} as const;

export const COURSE_GENERATE_TEXT = {
  serverDown: TEXT_COURSE_GENERATE[10],
  list: TEXT_COURSE_GENERATE[12],
  noList: TEXT_COURSE_GENERATE[13],
} as const;

export const COURSE_REGENERATE_TEXT = {
  heading: TEXT_COURSE_REGENERATE[0],
  warning: TEXT_COURSE_REGENERATE[1],
  carried: TEXT_COURSE_REGENERATE[2],
  carriedNote: TEXT_COURSE_REGENERATE[3],
  new: TEXT_COURSE_REGENERATE[4],
  newNote: TEXT_COURSE_REGENERATE[5],
  start: TEXT_COURSE_REGENERATE[6],
  submit: TEXT_COURSE_REGENERATE[7],
  cancel: TEXT_COURSE_REGENERATE[8],
  failed: TEXT_COURSE_REGENERATE[9],
} as const;

export const SIGNIN_TEXT = {
  unreachable: TEXT_SIGNIN[5],
} as const;

export const TRACK_DETAIL_TEXT = {
  title: TEXT_TRACK_DETAIL[0],
  goal: TEXT_TRACK_DETAIL[1],
  deadline: TEXT_TRACK_DETAIL[2],
  progress: TEXT_TRACK_DETAIL[3],
  velocity: TEXT_TRACK_DETAIL[4],
  finishEarly: TEXT_TRACK_DETAIL[5],
  tooSlow: TEXT_TRACK_DETAIL[6],
  dropReason: TEXT_TRACK_DETAIL[7],
  sources: TEXT_TRACK_DETAIL[8],
  addSource: TEXT_TRACK_DETAIL[9],
  createList: TEXT_TRACK_DETAIL[10],
  quiz: TEXT_TRACK_DETAIL[11],
  generateCourse: TEXT_TRACK_DETAIL[12],
  examEntry: TEXT_TRACK_DETAIL[13],
  back: TEXT_TRACK_DETAIL[27],
  noSources: TEXT_TRACK_DETAIL[28],
  loadFailed: TEXT_TRACK_DETAIL[29],
  notSet: TEXT_TRACK_DETAIL[30],
} as const;

/**
 * Goal date on the track detail (date field, save button, error line) and the pace words of a dated
 * goal. Not in the approved inventory yet (screen-inventory.json), so kept out of the TEXT_ guards.
 */
export const GOAL_DATE_COPY = {
  label: "Goal date",
  save: "Save goal date",
  error: "Could not save the goal date. Try again.",
  onTrack: "On track",
  ahead: "Ahead",
  behind: "Behind",
} as const;

export const TRACKS_TAB_TEXT = {
  title: TEXT_TRACKS_TAB[0],
  empty: TEXT_TRACKS_TAB[1],
  open: TEXT_TRACKS_TAB[2],
  newTrack: TEXT_TRACKS_TAB[3],
  sortBy: TEXT_TRACKS_TAB[4],
  nameSort: TEXT_TRACKS_TAB[5],
  addedSort: TEXT_TRACKS_TAB[6],
  viewedSort: TEXT_TRACKS_TAB[7],
  relevanceSort: TEXT_TRACKS_TAB[8],
  progress: TEXT_TRACKS_TAB[17],
  tooSlow: TEXT_TRACKS_TAB[19],
  loadFailed: TEXT_TRACKS_TAB[20],
} as const;

/** Name prefix of the list that a track detail's Create list makes; the track name follows it. Not a TEXT_ table. */
export const MISSING_LIST_PREFIX = "Missing: ";

/** Unit after a velocity number on the track rows and detail: concepts gained per week. Not a TEXT_ table. */
export const VELOCITY_WEEK_SUFFIX = " / week";

export const TRACK_CREATE_TEXT = {
  title: TEXT_TRACK_CREATE[0],
  nameLabel: TEXT_TRACK_CREATE[1],
  goalLabel: TEXT_TRACK_CREATE[2],
  deadlineLabel: TEXT_TRACK_CREATE[3],
  budgetLabel: TEXT_TRACK_CREATE[4],
  create: TEXT_TRACK_CREATE[5],
  cancel: TEXT_TRACK_CREATE[6],
  failed: TEXT_TRACK_CREATE[7],
} as const;

export const LIST_DELETE_TEXT = {
  question: TEXT_LIST_DELETE[0],
  note: TEXT_LIST_DELETE[1],
  delete: TEXT_LIST_DELETE[2],
  cancel: TEXT_LIST_DELETE[3],
  error: TEXT_LIST_DELETE[4],
} as const;

export const TRACK_DELETE_TEXT = {
  question: TEXT_TRACK_DELETE[0],
  delete: TEXT_TRACK_DELETE[1],
  cancel: TEXT_TRACK_DELETE[2],
  error: TEXT_TRACK_DELETE[3],
} as const;

export const TEXT_EM_SWITCH = [
  "Exam mode",
  "Answers on this page are recorded while on.",
  "Import exam",
] as const;

export const TEXT_EM_PIN = ["Exam mode", "Exam mode is on: recording"] as const;

export const TEXT_EM_UNREADABLE = [
  "This question cannot be read. Exam mode skips it.",
] as const;

export const TEXT_EM_RESULT = [
  "Exam mode result",
  "Topics",
  "Suggestions",
  "Score",
  "Date",
  "Pass or fail",
  "Picked by hand",
] as const;

export const TEXT_EM_PROPOSALS = [
  "Confirm",
  "Dismiss",
  "Needs practice",
  "Known",
  "No proposals for this exam.",
  "This exam had no questions to check.",
  "Proposals are still being worked out. Check again later.",
  "This exam has not been analysed yet.",
  "No concepts matched this exam.",
] as const;

export const TEXT_EM_ERROR = [
  "Kata core is not reachable. Exam mode is off.",
  "Exam mode ended: the session was idle.",
] as const;

/** Exam file import: choose control, the reading line, the preview screen's labels and its errors. */
export const TEXT_EM_IMPORT = [
  "Choose file",
  "Only text files (.txt, .md) can be imported.",
  "The file is over 1 MB.",
  "Reading the file...",
  "Import exam questions",
  "Keep",
  "Right",
  "Wrong",
  "New concepts",
  "Updated concepts",
  "Confirm import",
  "Cancel",
  "The file could not be read.",
  "Unknown",
  "Unsure",
  "End exam mode, then confirm the import again.",
] as const;

/** Named exam-mode strings: read these by key, not by TEXT_EM_<ID> position. Each value is one entry of the named TEXT_EM_ array. */
export const EXAM_MODE_TEXT = {
  switchLabel: TEXT_EM_SWITCH[0],
  switchEffect: TEXT_EM_SWITCH[1],
  pinMenu: TEXT_EM_PIN[0],
  pinTooltip: TEXT_EM_PIN[1],
  unreadableText: TEXT_EM_UNREADABLE[0],
  resultTitle: TEXT_EM_RESULT[0],
  resultTopics: TEXT_EM_RESULT[1],
  resultWeak: TEXT_EM_RESULT[2],
  resultScore: TEXT_EM_RESULT[3],
  resultDate: TEXT_EM_RESULT[4],
  resultPassfail: TEXT_EM_RESULT[5],
  resultPicked: TEXT_EM_RESULT[6],
  resultPassed: TEXT_EXAM_RESULT_ENTRY[2],
  resultNotPassed: TEXT_EXAM_RESULT_ENTRY[3],
  resultSave: TEXT_EXAM_RESULT_ENTRY[7],
  resultDone: TEXT_EXAM_RESULT[5],
  propConfirm: TEXT_EM_PROPOSALS[0],
  propDismiss: TEXT_EM_PROPOSALS[1],
  propNeedsPractice: TEXT_EM_PROPOSALS[2],
  propKnown: TEXT_EM_PROPOSALS[3],
  propEmptyGeneric: TEXT_EM_PROPOSALS[4],
  propEmptyNoQuestions: TEXT_EM_PROPOSALS[5],
  propEmptyPending: TEXT_EM_PROPOSALS[6],
  propEmptyNotAnalysed: TEXT_EM_PROPOSALS[7],
  propEmptyNoConcepts: TEXT_EM_PROPOSALS[8],
  errorCore: TEXT_EM_ERROR[0],
  errorIdle: TEXT_EM_ERROR[1],
  importChoose: TEXT_EM_IMPORT[0],
  importTypeError: TEXT_EM_IMPORT[1],
  importSizeError: TEXT_EM_IMPORT[2],
  importPending: TEXT_EM_IMPORT[3],
  importTitle: TEXT_EM_IMPORT[4],
  importKeep: TEXT_EM_IMPORT[5],
  importRight: TEXT_EM_IMPORT[6],
  importWrong: TEXT_EM_IMPORT[7],
  importNewConcepts: TEXT_EM_IMPORT[8],
  importUpdated: TEXT_EM_IMPORT[9],
  importConfirm: TEXT_EM_IMPORT[10],
  importCancel: TEXT_EM_IMPORT[11],
  importFailed: TEXT_EM_IMPORT[12],
  importUnknown: TEXT_EM_IMPORT[13],
  importUnsure: TEXT_EM_IMPORT[14],
  importEndExamFirst: TEXT_EM_IMPORT[15],
  importOpen: TEXT_EM_SWITCH[2],
} as const;

/** Exam-mode proposal row label before the concept's aliases. Not a screen-inventory string (the inventory is approved, so it is not pinned there). */
export const PROPOSAL_ALSO_KNOWN_AS = "Also known as:";

/** Review tab line when the mini quiz has no questions. Not a screen-inventory string (the inventory is approved, so it is not pinned there). */
export const REVIEW_QUIZ_EMPTY = "No quiz questions exist yet.";
/** Track quiz with no matching question: says where the questions come from and where to add a page. */
export const TRACK_QUIZ_EMPTY =
  "No quiz question comes from the pages of this track yet. Add a page to this track as a source.";

/** Match question and merge detail copy. The question quotes the word (`quote`) and the existing concept (`answer`). */
export const TEXT_MATCH = {
  questionQuoted: 'Is "{answer}" the same as this word: "{quote}"?',
  questionBare: 'Is "{answer}" the same concept as this word?',
  accept: "Same concept",
  reject: "Different",
  undo: "Undo merge",
  noModel: "No model recorded",
} as const;
