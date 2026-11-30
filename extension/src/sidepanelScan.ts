import type { PanelHandlers, PanelRow, PanelState } from "./sidepanel";
import type { PanelChromeLike } from "./sidepanelBoot";

/** HTTP statuses the core answers when the stored sign-in is missing or expired. */
const AUTH_STATUSES = [401, 403];

/** Error reason of a refused scan: timeout or auth when the reply says so, else failed. */
function scanErrorReason(reply: { status?: number; code?: string }): "timeout" | "auth" | "failed" {
  if (reply.code === "timeout") return "timeout";
  if (reply.status !== undefined && AUTH_STATUSES.includes(reply.status)) return "auth";
  return "failed";
}

/** The scan handler of the Scan tab: asks the background for the open tab's rows and shows the outcome. */
export function scanHandlers(deps: {
  api: Pick<PanelChromeLike, "runtime">;
  state: PanelState;
  draw: () => void;
}): Pick<PanelHandlers, "onScan"> {
  const { api, state, draw } = deps;
  return {
    async onScan() {
      // A scan already in flight: the second click sends nothing.
      if (state.status.kind === "scanning") return;
      state.status = { kind: "scanning" };
      draw();
      try {
        const reply = await api.runtime.sendMessage({ type: "panel:scan" });
        if (reply.ok) {
          state.rows = reply.data as PanelRow[];
          state.status = { kind: "idle" };
        } else {
          state.status = { kind: "error", reason: scanErrorReason(reply) };
        }
      } catch {
        state.status = { kind: "error", reason: "failed" };
      }
      draw();
    },
  };
}
