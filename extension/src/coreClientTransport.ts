/** The HTTP transport of the core client: probe, the one request path, the timeout and 401 handling. */

import type { Routes } from "./generated/coreApi";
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

/** The path keys of route K; `never` when the route takes no path (its path type is an empty record). */
type RoutePathKeys<K extends keyof Routes> =
  Routes[K]["path"] extends Record<string, never>
    ? never
    : keyof Routes[K]["path"];

/**
 * The arguments of a typed route call: `path` is required when the route has path keys, `body` when
 * the route takes a body; `query` is optional.
 */
export type RouteArgs<K extends keyof Routes> = ([RoutePathKeys<K>] extends [
  never,
]
  ? { path?: undefined }
  : { path: Routes[K]["path"] }) &
  ([Routes[K]["body"]] extends [never]
    ? { body?: undefined }
    : { body: Routes[K]["body"] }) & {
    query?: Routes[K]["query"];
  };

/** The loose shape the implementation reads a typed route call with. */
interface RouteArgsLoose {
  path?: Record<string, unknown>;
  query?: Record<string, unknown>;
  body?: unknown;
}

/** Replaces each `{name}` of a path template with the encoded value; a missing value throws, naming the key. */
function fillPath(
  template: string,
  values: Record<string, unknown> | undefined,
): string {
  return template.replace(/\{([^}]+)\}/g, (_whole, key: string) => {
    const value = values?.[key];
    if (value === undefined)
      throw new Error(`Missing path value "${key}" for ${template}`);
    const text = String(value);
    if (text === "." || text === "..")
      throw new Error(`Unsafe path value "${text}", for ${key}`);
    return encodeURIComponent(text);
  });
}

/**
 * The `?query` suffix of a typed route call, undefined values skipped; empty when there is no query.
 * An array value repeats the parameter, one entry per element: the core reads list query params
 * (e.g. the review routes' `state`) as repeated keys, not as one comma-joined value.
 */
function queryString(query: Record<string, unknown> | undefined): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) params.append(key, String(item));
    } else {
      params.append(key, String(value));
    }
  }
  const text = params.toString();
  return text === "" ? "" : `?${text}`;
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
  const body = (await res.json().catch(() => undefined)) as
    { detail?: unknown } | undefined;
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

  /** Typed form: `request("GET /v1/x/{id}", { path, query, body }, opts)`. Legacy form: `request("GET", "/v1/x", body, opts)`. */
  request<K extends keyof Routes>(
    route: K,
    args: RouteArgs<K>,
    opts?: RequestOptions,
  ): Promise<Routes[K]["response"]>;
  request<T>(
    method: string,
    path: string,
    body?: unknown,
    options?: RequestOptions,
  ): Promise<T>;
  async request(
    first: string,
    second: string | RouteArgsLoose,
    third?: unknown,
    fourth?: RequestOptions,
  ): Promise<unknown> {
    // A typed route holds a space ("GET /x/{id}"); the legacy method names never do.
    if (!first.includes(" "))
      return this.requestJson<unknown>(
        first,
        second as string,
        third,
        fourth ?? {},
      );
    // A typed call passes its options third; the overload fixes that shape.
    return this.requestRoute(
      first,
      second as RouteArgsLoose,
      third as RequestOptions | undefined,
    );
  }

  /** Splits a typed route `"METHOD /path/{name}"` and fills it from `args`; the query is appended. */
  private routeTarget(
    route: string,
    args: RouteArgsLoose,
  ): { method: string; path: string } {
    const space = route.indexOf(" ");
    const path =
      fillPath(route.slice(space + 1), args.path) + queryString(args.query);
    return { method: route.slice(0, space), path };
  }

  private async requestRoute(
    route: string,
    args: RouteArgsLoose,
    opts?: RequestOptions,
  ): Promise<unknown> {
    const { method, path } = this.routeTarget(route, args);
    return this.requestJson<unknown>(method, path, args.body, opts ?? {});
  }

  /** The request path for a legacy or typed call: a 412 becomes CoreConflictError, 204 becomes undefined. */
  private async requestJson<T>(
    method: string,
    path: string,
    body: unknown,
    options: RequestOptions,
  ): Promise<T> {
    const payload =
      options.rawBody ??
      (body === undefined ? undefined : JSON.stringify(body));
    return this.send<T>(method, path, payload, options, async (res) => {
      if (res.status === 412) {
        const conflict = (await res.json().catch(() => ({}))) as {
          revision?: number;
          doc?: ProgressDoc | null;
        };
        throw new CoreConflictError(
          conflict.revision ?? 0,
          conflict.doc ?? null,
        );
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
  requestStatus<K extends keyof Routes>(
    route: K,
    args: RouteArgs<K>,
  ): Promise<{ status: number; body?: Routes[K]["response"] }>;
  requestStatus<T>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; body?: T }>;
  async requestStatus(
    first: string,
    second: string | RouteArgsLoose,
    third?: unknown,
  ): Promise<{ status: number; body?: unknown }> {
    // Same dispatch as `request`: a typed route holds a space; the legacy method names never do.
    if (!first.includes(" "))
      return this.requestStatusJson<unknown>(first, second as string, third);
    const typed = second as RouteArgsLoose;
    const { method, path } = this.routeTarget(first, typed);
    return this.requestStatusJson<unknown>(method, path, typed.body);
  }

  private requestStatusJson<T>(
    method: string,
    path: string,
    body: unknown,
  ): Promise<{ status: number; body?: T }> {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    return this.send<{ status: number; body?: T }>(
      method,
      path,
      payload,
      {},
      async (res) => {
        if (!res.ok || res.status === 204) return { status: res.status };
        return { status: res.status, body: (await res.json()) as T };
      },
    );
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
    if (options.ifMatch !== undefined)
      headers["If-Match"] = `"${options.ifMatch}"`;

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
    const attempt = async (
      token: string | null | undefined,
    ): Promise<Response> => {
      const withAuth = token
        ? { ...headers, Authorization: `Bearer ${token}` }
        : headers;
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
      if (controller.signal.aborted && !(err instanceof CoreTimeoutError))
        throw new CoreTimeoutError();
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }
}
