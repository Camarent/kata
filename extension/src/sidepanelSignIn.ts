/**
 * Side panel sign-in and disconnect: the origin permission, the core sign-in message and the
 * session cleanup. bootPanel passes in its state and draw helpers; this module owns no state.
 */

import type { PanelChromeLike } from "./sidepanelBoot";
import type { PanelHandlers, ServerFormInput } from "./types";
import type { PanelState } from "./sidepanelState";
import type { TokenStore } from "./tokenStore";
import type { Session } from "./types";
import { validateServerUrl } from "./serverUrl";

/** Shown when the user refuses the origin permission; nothing is stored or sent. */
const DENIED_TEXT = "Permission for this server was not granted. Nothing was saved.";

/** What the sign-in handlers read and change in the panel; bootPanel owns each of them. */
export interface SignInDeps {
  api: Pick<PanelChromeLike, "runtime" | "permissions">;
  state: PanelState;
  tokens: TokenStore;
  notice: (text: string) => void;
  draw: () => void;
  clearSession: () => Promise<void>;
  loadCourses: () => Promise<void>;
  /** Starts the first-run record; resolves true when it started (an account with no tracks and no record). */
  startFirstRun?: () => Promise<boolean>;
}

/** The sign-in and disconnect handlers of the panel. */
export function signInHandlers({
  api,
  state,
  tokens,
  notice,
  draw,
  clearSession,
  loadCourses,
  startFirstRun,
}: SignInDeps): Pick<PanelHandlers, "onSignIn" | "onDisconnect"> {
  return {
    async onSignIn(input: ServerFormInput) {
      const server = validateServerUrl(input.baseUrl);
      if (!server.ok) {
        notice(server.reason);
        return;
      }
      // Kept so a failed try re-fills the URL the owner typed, not the session's (none on first run).
      state.pendingUrl = server.baseUrl;
      // First awaited call: the permission request stays inside the user's Connect click.
      // A rejected request (e.g. an origin the manifest does not list) counts as not granted.
      let granted: boolean;
      try {
        granted = await api.permissions.request({ origins: [server.pattern] });
      } catch {
        granted = false;
      }
      if (!granted) {
        notice(DENIED_TEXT);
        return;
      }
      const previous = originPattern(state.session);
      let reply: Awaited<ReturnType<typeof api.runtime.sendMessage>>;
      try {
        reply = await api.runtime.sendMessage({
          type: "panel:signIn",
          input: { baseUrl: server.baseUrl },
        });
      } catch (err) {
        // A rejected message (timeout, core offline) also releases the new origin, then reaches the form.
        if (server.pattern !== previous) await api.permissions.remove({ origins: [server.pattern] });
        throw err;
      }
      if (!reply.ok) {
        // Release the new origin unless it is the current session's origin.
        if (server.pattern !== previous) await api.permissions.remove({ origins: [server.pattern] });
        // The sign-in form maps this error to its copy and keeps the typed URL.
        throw new Error(reply.error);
      }
      state.pendingUrl = undefined;
      // Server change: the dropped account's panel data and stored records go before the new session lands.
      if (previous !== null && previous !== server.pattern) await clearSession();
      state.session = await tokens.loadSession();
      state.changing = false;
      state.status = { kind: "idle" };
      // Change server: the old origin goes once the new session is saved.
      if (previous !== null && previous !== server.pattern) await api.permissions.remove({ origins: [previous] });
      await loadCourses();
      // The first run opens on Today only when its record starts; a later sign-in keeps the tab.
      if (startFirstRun !== undefined && (await startFirstRun())) state.tab = "today";
      draw();
    },

    async onDisconnect() {
      const pattern = originPattern(state.session);
      // The background ends the session first: if it fails, the origin permission stays and so does the session.
      const reply = await api.runtime.sendMessage({ type: "panel:disconnect" });
      if (!reply.ok) {
        notice(reply.error);
        return;
      }
      if (pattern !== null) await api.permissions.remove({ origins: [pattern] });
      await clearSession();
      draw();
    },
  };
}

/** Host pattern of a stored session's server, or null when there is no usable session. */
export function originPattern(session: Session | null): string | null {
  if (session === null) return null;
  const parsed = validateServerUrl(session.baseUrl);
  return parsed.ok ? parsed.pattern : null;
}
