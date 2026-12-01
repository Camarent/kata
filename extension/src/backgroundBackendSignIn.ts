import { syncBridge } from "./bridgeRegister";
import type { CoreClient } from "./coreClient";
import type { OidcSession } from "./oidcAuth";
import { fetchOidcSettings } from "./oidcSettings";
import type { Backend, ServerSignIn } from "./backgroundBackendTypes";
import type { ChromeLike } from "./messages";
import { validateServerUrl } from "./serverUrl";
import type { TokenStore } from "./tokenStore";

/** What the sign-in and sign-out calls need from the backend. */
export interface SignInDeps {
  api: ChromeLike;
  tokens: TokenStore;
  oidc: OidcSession;
  clientAt(baseUrl: string): CoreClient;
  fetchImpl?: typeof fetch;
  /** A rescan armed for the old session must stop when the session ends. */
  stopRescan(): void;
}

/** The sign-in methods of the Backend, built over the shared deps. */
export type SignInBackend = Pick<Backend, "signIn" | "disconnect">;

/** Builds sign-in and disconnect: the server is probed, then the browser sign-in saves the session. */
export function createSignInBackend({ api, tokens, oidc, clientAt, fetchImpl, stopRescan }: SignInDeps): SignInBackend {
  return {
    async signIn(input: ServerSignIn) {
      const server = validateServerUrl(input.baseUrl ?? "");
      if (!server.ok) throw new Error(server.reason);
      // Probe first: an unreachable address or a non-kata server fails with its own error text.
      await clientAt(server.baseUrl).probe();
      // The issuer and client id come from the core; an unsafe or missing one stops here, before any redirect.
      const settings = await fetchOidcSettings(server.baseUrl, fetchImpl);
      // Browser sign-in: the OIDC tokens stay in the token store; the core only gets the bearer.
      await oidc.signIn(settings);
      await tokens.saveSession({ baseUrl: server.baseUrl });
      await syncBridge(api.scripting, tokens);
    },

    async disconnect() {
      stopRescan();
      await tokens.clearSession();
      await tokens.clearOidcTokens();
      await syncBridge(api.scripting, tokens);
    },
  };
}
