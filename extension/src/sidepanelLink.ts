import { CoreClient } from "./coreClient";
import { LINK_PROBE_INTERVAL_MS, REQUEST_TIMEOUT_MS } from "./config";
import { OfflineQueue } from "./offlineQueue";
import type { ConnectionDetailProps } from "./ui/panel/connection";
import { isFocusOn } from "./ui/card/focus";
import type { PanelState } from "./sidepanelState";
import type { StorageArea } from "./tokenStore";

/** What the link probe needs; bootPanel passes the panel's own state, storage and redraw. */
interface LinkProbeDeps {
  state: PanelState;
  area: StorageArea;
  draw: () => void;
  fetchFn: typeof fetch;
  /** Asks the background to send the queued marks; the probe calls it once the server answers with marks waiting. */
  flush?: () => Promise<unknown>;
}

/** The inputs of the last draw: the link shown and the focus mode on-ness, which changes with the clock. */
interface Shown {
  link: ConnectionDetailProps | undefined;
  focusOn: boolean;
}

function sameShown(a: Shown, b: Shown): boolean {
  return (
    a.focusOn === b.focusOn &&
    a.link?.serverUp === b.link?.serverUp &&
    a.link?.unsynced === b.link?.unsynced
  );
}

/** The probe: `run` checks now, `start` runs once and then on the repeat timer, `stop` ends the timer. */
interface LinkProbe {
  run(): Promise<void>;
  start(): void;
  stop(): void;
}

/**
 * Probes `GET /v1/health/deep` of the session's server and sets `state.link` (server up, marks still
 * in the offline queue), then redraws when the shown state changed. A network error, a timeout or a non-2xx answer counts as down.
 */
export function linkProbe(deps: LinkProbeDeps): LinkProbe {
  const { state, area, draw, fetchFn, flush } = deps;
  let timer: ReturnType<typeof setInterval> | undefined;
  /** What the last draw showed: the link (undefined when no session) and whether focus mode was on. */
  let shown: Shown | undefined;

  /**
   * Sets `state.link`, then redraws unless the drawn state still holds: the link in `state` is the one drawn
   * (something else may have cleared or replaced it since) and the answer and focus mode on-ness are unchanged.
   */
  const publish = (link: ConnectionDetailProps | undefined): void => {
    const before = state.link;
    state.link = link;
    const next: Shown = { link, focusOn: isFocusOn(state.focusEnds ?? null, Date.now) };
    const previous = shown;
    // Tracks every published link, drawn or not: the next probe compares `state.link` against it.
    shown = next;
    if (previous !== undefined && before === previous.link && sameShown(previous, next)) return;
    draw();
  };

  const run = async (): Promise<void> => {
    if (state.session === null) {
      publish(undefined);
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
    publish({ serverUp, unsynced });
    if (!serverUp || unsynced === 0 || flush === undefined) return;
    // A failed flush (an auth error, say) keeps the marks queued; it is logged here, not rethrown into the timer.
    try {
      await flush();
    } catch (err) {
      console.error("Queued marks were not sent; they stay in the offline queue.", err);
    }
    publish({ serverUp, unsynced: await new OfflineQueue(area, client).count() });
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
