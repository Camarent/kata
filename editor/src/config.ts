// Editor settings the poster needs. The getter is injected: the host passes a reader over its
// settings, tests pass a plain function. A missing or mistyped value reads as empty.
import type { OidcSettings } from "./oidc";

export interface KataConfig {
  serverUrl: string;
  stopPatterns: string[];
  oidc: OidcSettings;
}

export type ConfigGetter = (key: string) => unknown;

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function readConfig(get: ConfigGetter): KataConfig {
  const stopPatterns = get("kata.stopPatterns");
  return {
    serverUrl: text(get("kata.serverUrl")),
    stopPatterns: Array.isArray(stopPatterns)
      ? stopPatterns.filter((p): p is string => typeof p === "string")
      : [],
    oidc: {
      tokenUrl: text(get("kata.oidcTokenUrl")),
      clientId: text(get("kata.oidcClientId")),
      scope: text(get("kata.oidcScope")),
      secretEnv: text(get("kata.oidcSecretEnv")),
      secretFile: text(get("kata.oidcSecretFile")),
    },
  };
}
