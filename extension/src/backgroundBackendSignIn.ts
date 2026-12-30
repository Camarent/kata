import { syncBridge } from "./bridgeRegister";
import type { CoreClient } from "./coreClient";
import type { OidcSession } from "./oidcAuth";
import { fetchOidcSettings } from "./oidcSettings";
import type { Backend, ServerSignIn } from "./backgroundBackendTypes";
import type { ChromeLike } from "./messages";
import { OfflineQueue } from "./offlineQueue";
import type { ExamModeFlag } from "./examMode";
import { validateServerUrl } from "./serverUrl";
import { clearLastScanUse } from "./scanUsage";
import type { ScannedPageStore } from "./scannedPages";
import type { ScanStateStore } from "./scanStateStore";
import type { StorageArea, TokenStore } from "./tokenStore";

/** What the sign-in and sign-out calls need from the backend. */
export interface SignInDeps {
  api: ChromeLike;
  tokens: TokenStore;
  oidc: OidcSession;
  clientAt(baseUrl: string): CoreClient;
  fetchImpl?: typeof fetch;
  /** Extension storage: the pending marks are cleared with the session they belong to. */
  area: StorageArea;
  /** The exam-mode flag belongs to the old session too; cleared with the marks. */
  examFlag: ExamModeFlag;
  /** Ends the old session: its rescan stops, its running scans abort, and their later writes are dropped. */
  endScanSession(): void;
  /** The scanned pages belong to the old session too; emptied with the marks. */
  scannedPages: ScannedPageStore;
  /** The stored scan state belongs to the old session too; emptied with the marks. */
  scanState: ScanStateStore;
}

/** The sign-in methods of the Backend, built over the shared deps. */
type SignInBackend = Pick<Backend, "signIn" | "disconnect">;

/** Builds sign-in and disconnect: the server is probed, then the browser sign-in saves the session. */
export function createSignInBackend({
  api,
  tokens,
  oidc,
  clientAt,
  fetchImpl,
  area,
  examFlag,
  endScanSession,
  scannedPages,
  scanState,
}: SignInDeps): SignInBackend {
  /** Pending marks, the exam flag, the scanned pages, the scan state and the last scan's use are kept per server and account: drop them with the old session. */
  const clearLocalState = async (): Promise<void> => {
    await OfflineQueue.clear(area);
    await examFlag.clear();
    await scannedPages.clear();
    await scanState.clear();
    await clearLastScanUse(area);
  };

  return {
    async signIn(input: ServerSignIn) {
      const server = validateServerUrl(input.baseUrl ?? "");
      if (!server.ok) throw new Error(server.reason);
      // Probe first: an unreachable address or a non-kata server fails with its own error text.
      await clientAt(server.baseUrl).probe();
      // The issuer and client id come from the core; an unsafe or missing one stops here, before any redirect.
      const settings = await fetchOidcSettings(server.baseUrl, fetchImpl);
      const previous = await tokens.loadSession();
      // Browser sign-in: the OIDC tokens stay in the token store; the core only gets the bearer.
      await oidc.signIn(settings);
      try {
        if (previous?.baseUrl !== server.baseUrl) await clearLocalState();
        await tokens.saveSession({ baseUrl: server.baseUrl });
        await syncBridge(api.scripting, tokens);
      } catch (error) {
        // The session did not complete: drop the session and tokens just saved so no session is left without tokens.
        await tokens.clearSession();
        await tokens.clearOidcTokens();
        throw error;
      }
    },

    async disconnect() {
      endScanSession();
      await tokens.clearSession();
      await tokens.clearOidcTokens();
      await clearLocalState();
      await syncBridge(api.scripting, tokens);
    },
  };
}
