import { CoreClient } from "./coreClient";
import { LINK_PROBE_INTERVAL_MS, REQUEST_TIMEOUT_MS } from "./config";
import { OfflineQueue } from "./offlineQueue";
import type { PanelState } from "./sidepanelState";
import type { StorageArea } from "./tokenStore";

/** What the link probe needs; bootPanel passes the panel's own state, storage and redraw. */
export interface LinkProbeDeps {
  state: PanelState;
  area: StorageArea;
  draw: () => void;
  fetchFn: typeof fetch;
}

/** The probe: `run` checks now, `start` runs once and then on the repeat timer, `stop` ends the timer. */
export interface LinkProbe {
  run(): Promise<void>;
  start(): void;
  stop(): void;
}

/**
 * Probes `GET /v1/health/deep` of the session's server and sets `state.link` (server up, marks still
 * in the offline queue), then redraws. A network error, a timeout or a non-2xx answer counts as down.
 */
export function linkProbe(deps: LinkProbeDeps): LinkProbe {
  const { state, area, draw, fetchFn } = deps;
  let timer: ReturnType<typeof setInterval> | undefined;

  const run = async (): Promise<void> => {
    if (state.session === null) {
      state.link = undefined;
      draw();
      return;
    }
    const client = new CoreClient({ baseUrl: state.session.baseUrl, timeoutMs: REQUEST_TIMEOUT_MS, fetchImpl: fetchFn });
    let serverUp: boolean;
    try {
      serverUp = (await client.probe()).status === "ok";
    } catch {
      serverUp = false;
    }
    const unsynced = await new OfflineQueue(area, client).count();
    state.link = { serverUp, unsynced };
    draw();
  };

  return {
    run,
    start() {
      if (timer !== undefined) return;
      void run();
      timer = setInterval(() => void run(), LINK_PROBE_INTERVAL_MS);
    },
    stop() {
      if (timer === undefined) return;
      clearInterval(timer);
      timer = undefined;
    },
  };
}
