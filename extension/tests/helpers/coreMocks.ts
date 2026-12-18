import type { CoreClient } from "../../src/coreClient";
import type { Routes } from "../../src/generated/coreApi";

/** One request seen by a fake core fetch. `raw` is the unparsed request body, when sent. */
export interface CoreCall {
  url: URL;
  method: string;
  body: unknown;
  raw: string | undefined;
  headers: Headers;
}

/** What a route handler receives: the parsed request. */
export type CoreRequest = CoreCall;

/** A handler answers with a ready Response, or with the route's body (wrapped by coreReply). */
export type CoreHandler<K extends keyof Routes> = (req: CoreRequest) => Response | Routes[K]["response"];

/** One optional handler per route key, `"<METHOD> <path template>"`. */
export type CoreHandlers = { [K in keyof Routes]?: CoreHandler<K> };

/** A typeof fetch that also records every call in `calls`. */
export type CoreFetch = typeof fetch & { calls: CoreCall[] };

/**
 * A JSON Response for a route. A void body (`undefined`) answers 204 with an empty body; otherwise 200.
 * Routes that declare more than one success status (for example 200 | 202) pass it in `init.status`.
 * The runtime cannot read the declared type, so the default follows the body shape, not Routes[K]["status"].
 */
export function coreReply<K extends keyof Routes>(
  route: K,
  body: Routes[K]["response"],
  init?: { status?: Routes[K]["status"] },
): Response {
  if (body === undefined) {
    return new Response(null, { status: init?.status ?? 204 });
  }
  return new Response(JSON.stringify(body), {
    status: init?.status ?? 200,
    headers: { "Content-Type": "application/json" },
  });
}

/** Escape regex metacharacters in a literal path part. */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Split `"<METHOD> <path template>"` and compile the template: each `{x}` matches one path segment. */
function parseRouteKey(key: string): { method: string; pattern: RegExp } {
  const space = key.indexOf(" ");
  const method = key.slice(0, space);
  const template = key.slice(space + 1);
  const source = template.split(/\{[^}]+\}/).map(escapeRegExp).join("[^/]+");
  return { method, pattern: new RegExp(`^${source}$`) };
}

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

/**
 * Fake core fetch: answers the first handler whose method and path template match the request.
 * An unmatched request rejects with an Error naming it (no silent 404).
 */
export function fakeCoreFetch(handlers: CoreHandlers): CoreFetch {
  const calls: CoreCall[] = [];
  const routes = Object.entries(handlers).map(([key, handler]) => ({
    key,
    handler: handler as CoreHandler<keyof Routes>,
    ...parseRouteKey(key),
  }));
  const fn = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(requestUrl(input));
    const method = (init?.method ?? "GET").toUpperCase();
    const req: CoreCall = {
      url,
      method,
      body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
      raw: init?.body === undefined ? undefined : String(init.body),
      headers: new Headers(init?.headers),
    };
    calls.push(req);
    const match = routes.find((route) => route.method === method && route.pattern.test(url.pathname));
    if (match === undefined) throw new Error(`unhandled core request: ${method} ${url.pathname}`);
    const answer = match.handler(req);
    if (answer instanceof Response) return answer;
    return coreReply(match.key as keyof Routes, answer as never);
  };
  return Object.assign(fn, { calls }) as unknown as CoreFetch;
}

/**
 * Fake CoreClient: the overrides answer; any other method throws `unexpected core call: <name>`.
 * The Proxy returns the override or a thrower; `then` stays undefined so the fake is not treated as a thenable.
 */
export function fakeCoreClient(overrides: Partial<CoreClient>): CoreClient {
  const proxy = new Proxy(overrides as Record<PropertyKey, unknown>, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (typeof prop !== "string" || prop === "then") return undefined;
      return () => {
        throw new Error(`unexpected core call: ${prop}`);
      };
    },
  });
  // The one cast: a partial fake stands in for the full class; unset members throw when called.
  return proxy as unknown as CoreClient;
}
