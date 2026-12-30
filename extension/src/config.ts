/** Settings of the extension. The only place these literals live. */

/** Longest a single core request may take, in milliseconds. */
export const REQUEST_TIMEOUT_MS = 5000;

/** Longest a single local model chat request may take, in milliseconds. A local model answers far slower than the core. Inside one relay call it runs first, then the cloud call, so it and CLOUD_CALL_TIMEOUT_MS together must fit RELAY_ANSWER_BUDGET_MS. */
export const LOCAL_MODEL_TIMEOUT_MS = 120000;

/** Delay between two probes of the server link by the open side panel, in milliseconds. */
export const LINK_PROBE_INTERVAL_MS = 15000;

/** Delay between two reloads of the Courses list while a listed course is queued or running, in milliseconds. */
export const COURSE_POLL_INTERVAL_MS = 5000;

/** Delay between two job status polls, in milliseconds. */
export const POLL_MS = 500;

/** Most polls of one transcript job before the screen gives up and shows the failure text. */
export const MAX_JOB_POLLS = 120;

/** Time after which an unfinished tagging job counts as timed out, in milliseconds. */
export const MAX_WAIT_MS = 30000;

/**
 * Time after which an unfinished source read counts as timed out, in milliseconds.
 * One read makes one model request per piece, one after another, each up to the
 * 210 s relay timeout, so the piece count sets the wait. At the example cap of
 * 6144 bytes a 30000-character body makes about 6 pieces of Latin text, about
 * 12 of Cyrillic and about 17 of CJK text. 17 pieces at 210 s is 3570 s, rounded up to 3600 s.
 */
export const SOURCE_READ_MAX_WAIT_MS = 3600000;

/**
 * Time after which the Courses list poll stops waiting on a course still queued or running, in milliseconds.
 * The panel then says the course takes longer than expected and offers Check again.
 */
export const COURSE_POLL_MAX_WAIT_MS = 3600000;

/**
 * Time from the lease of one relay call by which the add-on must post its answer, in milliseconds.
 * The add-on runs the local model, then the cloud fallback, inside that one call. Must stay below
 * the `[relay] timeout_seconds` setting in the core config (210 s).
 */
export const RELAY_ANSWER_BUDGET_MS = 195000;

/**
 * Time after which an unfinished concept scan job counts as timed out, in milliseconds.
 * One job queued ahead, plus two attempts at the 210 s relay timeout, plus 30 s.
 */
export const SCAN_JOB_MAX_WAIT_MS = 660000;

/** Largest model answer the relay reads, in UTF-8 bytes. Must match `[relay] max_answer_bytes` in the core config. */
export const RELAY_MAX_ANSWER_BYTES = 65536;

/** Default Anthropic API origin for the user's own cloud key; the stored key may override it. */
export const ANTHROPIC_BASE_URL = "https://api.anthropic.com";

/** Default OpenAI-compatible API base URL, the origin plus its /v1 path; the adapter appends /chat/completions. */
export const OPENAI_BASE_URL = "https://api.openai.com/v1";

/** Anthropic API version header value. Must match API_VERSION in the worker's Anthropic provider. */
export const ANTHROPIC_API_VERSION = "2023-06-01";

/** Longest a single Anthropic call may take, in milliseconds. */
export const CLOUD_CALL_TIMEOUT_MS = 60000;

/** Most chunks (picked text blocks) one concept scan extracts; the rest are skipped as over the cap. */
export const SCAN_CHUNK_CAP = 20;

/** Characters of each block sent to the classifier as its chunk head. */
export const SCAN_CHUNK_HEAD_CHARS = 80;

/** Scopes requested at sign-in; offline_access asks for a refresh token. */
export const OIDC_SCOPE = "openid profile offline_access";

/** Authorization endpoint path, relative to the issuer the core serves (see oidcSettings). */
export const OIDC_AUTHORIZE_PATH = "/authorize";

/** Token endpoint path, relative to the issuer the core serves (see oidcSettings). */
export const OIDC_TOKEN_PATH = "/api/oidc/token";

/** A background refresh starts this long before the access token expires, in milliseconds. */
export const OIDC_REFRESH_LEEWAY_MS = 60000;

/** Name of the chrome.alarms wake-up that restarts the relay loop when the service worker was suspended. */
export const RELAY_ALARM_NAME = "relay-keepalive";

/** Period of the relay wake-up alarm, in minutes. Chrome allows alarms of 30 s or more. */
export const RELAY_ALARM_PERIOD_MINUTES = 0.5;

/** Name of the port the open side panel connects to keep the service worker awake. */
export const KEEPALIVE_PORT_NAME = "relay-keepalive-port";

/** Delay between two keepalive pings from the open side panel, in milliseconds. */
export const PANEL_PING_MS = 20000;

/** Delay before the side panel reconnects a keepalive port that disconnected, in milliseconds. */
export const RECONNECT_DELAY_MS = 1000;

/** Local model calls the relay answers at once when the setting is unset. */
export const LOCAL_CALL_CONCURRENCY_DEFAULT = 3;

/** Most local model calls the relay answers at once, whatever the setting says. */
export const LOCAL_CALL_CONCURRENCY_CAP = 4;

/** Most cloud model calls the relay runs at once across all its lanes; the rest wait in order. */
export const CLOUD_CALL_CONCURRENCY = 4;

/** Reply error of a scan the user stopped. */
export const SCAN_CANCELLED = "scan cancelled";
