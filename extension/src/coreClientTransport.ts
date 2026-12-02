/** The HTTP transport of the core client: probe, the one request path, the timeout and 401 handling. */

import type { ProgressDoc } from "./coreClientTypes";
import {
  CoreAuthError,
  CoreConflictError,
  CoreHttpError,
  CoreOfflineError,
  CoreTimeoutError,
  CoreUnreachableError,
  NotKataServerError,
} from "./coreClientErrors";

/**
 * Bearer source of the signed-in session (the OIDC session): the current access token, and a
 * forced refresh after the core answered 401. Both resolve null when there is no session.
 */
export interface BearerSource {
  accessToken(): Promise<string | null>;
  refresh(): Promise<string | null>;
}

export interface CoreClientOptions {
  baseUrl: string;
  /** The signed-in session: its access token is sent on every call. */
  auth?: BearerSource;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
}

/** Answer of `GET /v1/health/deep`: `status` is "fail" (HTTP 503) when a check failed. */
export interface HealthReport {
  status: "ok" | "fail";
  checks: Record<string, boolean>;
}

/** Options of one request: a pre-serialised body (sent as is) and an `If-Match` revision. */
export interface RequestOptions {
  rawBody?: string;
  ifMatch?: number;
}

/** True when `value` has the shape of the kata health document. */
function isHealthReport(value: unknown): value is HealthReport {
  if (typeof value !== "object" || value === null) return false;
  const { status, checks } = value as { status?: unknown; checks?: unknown };
  if (status !== "ok" && status !== "fail") return false;
  if (typeof checks !== "object" || checks === null) return false;
  return Object.values(checks).every((passed) => typeof passed === "boolean");
}

/** The stable `detail.code` of an error body, or undefined when the body has none. */
async function errorCode(res: Response): Promise<string | undefined> {
  const body = (await res.json().catch(() => undefined)) as { detail?: unknown } | undefined;
  const detail = body?.detail;
  if (typeof detail !== "object" || detail === null) return undefined;
  const code = (detail as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

export class CoreTransport {
  private readonly baseUrl: string;
  private readonly auth: BearerSource | undefined;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: CoreClientOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, "");
    this.auth = opts.auth;
    this.timeoutMs = opts.timeoutMs;
    this.fetchImpl = opts.fetchImpl ?? ((input, init) => fetch(input, init));
  }

  /**
   * Checks that `baseUrl` is a kata core: unauthenticated `GET /v1/health/deep`. Resolves for a
   * kata health document (also a 503 "fail" one). Throws CoreUnreachableError when there is no
   * answer in time, NotKataServerError when the answer is not that document.
   */
  async probe(): Promise<HealthReport> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      let res: Response;
      try {
        res = await this.fetchImpl(`${this.baseUrl}/v1/health/deep`, {
          method: "GET",
          signal: controller.signal,
        });
      } catch {
        throw new CoreUnreachableError();
      }
      let body: unknown;
      try {
        body = await res.json();
      } catch {
        if (controller.signal.aborted) throw new CoreUnreachableError();
        throw new NotKataServerError();
      }
      if (!isHealthReport(body)) throw new NotKataServerError();
      return body;
    } finally {
      clearTimeout(timer);
    }
  }

  /** The one request path. */
  async request<T>(
    method: string,
    path: string,
    body?: unknown,
    options: RequestOptions = {},
  ): Promise<T> {
    const payload = options.rawBody ?? (body === undefined ? undefined : JSON.stringify(body));
    return this.send<T>(method, path, payload, options, async (res) => {
      if (res.status === 412) {
        const conflict = (await res.json().catch(() => ({}))) as { revision?: number; doc?: ProgressDoc | null };
        throw new CoreConflictError(conflict.revision ?? 0, conflict.doc ?? null);
      }
      if (!res.ok) throw new CoreHttpError(res.status, await errorCode(res));
      if (res.status === 204) return undefined as T;
      return (await res.json()) as T;
    });
  }

  /**
   * Like `request`, but a non-2xx answer comes back as its status instead of a thrown error, and its
   * body is never read. Network failure, timeout and 401 still throw, as in `request`.
   */
  async requestStatus<T>(method: string, path: string, body?: unknown): Promise<{ status: number; body?: T }> {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    return this.send<{ status: number; body?: T }>(method, path, payload, {}, async (res) => {
      if (!res.ok || res.status === 204) return { status: res.status };
      return { status: res.status, body: (await res.json()) as T };
    });
  }

  /**
   * The shared fetch scaffold for `request` and `requestStatus`: headers, the timeout timer, the
   * abort-to-timeout mapping and the 401 check. `handle` reads the response while the timer still runs.
   */
  private async send<R>(
    method: string,
    path: string,
    payload: BodyInit | undefined,
    options: RequestOptions,
    handle: (res: Response) => Promise<R>,
  ): Promise<R> {
    const headers: Record<string, string> = {};
    if (payload !== undefined) headers["Content-Type"] = "application/json";
    if (options.ifMatch !== undefined) headers["If-Match"] = `"${options.ifMatch}"`;

    // The bearer is resolved before the timer starts: a token refresh must not use up the request budget.
    const bearer = this.auth ? await this.auth.accessToken() : null;
    let controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Starts the budget of one attempt: the retry after a refresh gets a fresh one, as the refresh takes its own time.
    const arm = (): void => {
      clearTimeout(timer);
      controller = new AbortController();
      timer = setTimeout(() => controller.abort(), this.timeoutMs);
    };
    const attempt = async (token: string | null | undefined): Promise<Response> => {
      const withAuth = token ? { ...headers, Authorization: `Bearer ${token}` } : headers;
      try {
        return await this.fetchImpl(`${this.baseUrl}${path}`, {
          method,
          headers: withAuth,
          body: payload,
          signal: controller.signal,
        });
      } catch {
        if (controller.signal.aborted) throw new CoreTimeoutError();
        throw new CoreOfflineError();
      }
    };
    arm();
    try {
      let res = await attempt(bearer);
      // A 401 with a signed-in session: refresh once and retry once; still refused means signed out.
      if (res.status === 401 && this.auth) {
        clearTimeout(timer);
        const fresh = await this.auth.refresh();
        if (fresh !== null) {
          arm();
          res = await attempt(fresh);
        }
      }
      if (res.status === 401) throw new CoreAuthError();
      return await handle(res);
    } catch (err) {
      if (controller.signal.aborted && !(err instanceof CoreTimeoutError)) throw new CoreTimeoutError();
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }
}
