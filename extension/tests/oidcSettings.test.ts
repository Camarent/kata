import { describe, expect, it } from "vitest";
import { CoreOfflineError, CoreTimeoutError } from "../src/coreClientErrors";
import { OidcSettingsError, fetchOidcSettings, type SettingsFetch } from "../src/oidcSettings";

/** Fake fetch that answers every call with the given status and body text. */
function fakeFetch(status: number, bodyText: string, seen: string[] = []): SettingsFetch {
  return async (url) => {
    seen.push(url);
    return new Response(bodyText, { status, headers: { "Content-Type": "application/json" } });
  };
}

/** Fake fetch that serves a settings JSON object with the given issuer. */
function settingsFetch(issuer: string): SettingsFetch {
  return fakeFetch(200, JSON.stringify({ issuer, client_id: "kata-ext" }));
}

describe("fetchOidcSettings", () => {
  it("fetches the settings from the core and returns issuer and client id", async () => {
    const seen: string[] = [];
    const settings = await fetchOidcSettings(
      "https://kata.example.com/",
      fakeFetch(200, JSON.stringify({ issuer: "https://id.example.com/", client_id: "kata-ext" }), seen),
    );
    expect(seen).toEqual(["https://kata.example.com/v1/oidc/extension-settings"]);
    expect(settings).toEqual({ issuer: "https://id.example.com", clientId: "kata-ext" });
  });

  it("accepts an https issuer with a path", async () => {
    await expect(fetchOidcSettings("https://kata.example.com", settingsFetch("https://id.example.com/realms/kata"))).resolves.toEqual({
      issuer: "https://id.example.com/realms/kata",
      clientId: "kata-ext",
    });
  });

  it("accepts http for a loopback issuer", async () => {
    for (const issuer of ["http://127.0.0.1:8080", "http://localhost:8080", "http://[::1]:8080"]) {
      await expect(fetchOidcSettings("https://kata.example.com", settingsFetch(issuer))).resolves.toMatchObject({
        issuer,
      });
    }
  });

  it("refuses http for a non-loopback issuer", async () => {
    await expect(fetchOidcSettings("https://kata.example.com", settingsFetch("http://id.example.com"))).rejects.toThrow(
      OidcSettingsError,
    );
  });

  it("refuses an issuer with a query or fragment", async () => {
    await expect(fetchOidcSettings("https://kata.example.com", settingsFetch("https://id.example/?x=1"))).rejects.toThrow(
      "OIDC issuer must not contain a query or fragment",
    );
    await expect(fetchOidcSettings("https://kata.example.com", settingsFetch("https://id.example/#frag"))).rejects.toThrow(
      OidcSettingsError,
    );
  });

  it("refuses a javascript: or other non-http issuer", async () => {
    await expect(fetchOidcSettings("https://kata.example.com", settingsFetch("javascript:alert(1)"))).rejects.toThrow(
      OidcSettingsError,
    );
    await expect(fetchOidcSettings("https://kata.example.com", settingsFetch("ftp://id.example.com"))).rejects.toThrow(
      OidcSettingsError,
    );
  });

  it("refuses an issuer with user info", async () => {
    await expect(
      fetchOidcSettings("https://kata.example.com", settingsFetch("https://user:pw@id.example.com")),
    ).rejects.toThrow(OidcSettingsError);
  });

  it("refuses an issuer with no host", async () => {
    await expect(fetchOidcSettings("https://kata.example.com", settingsFetch("https://"))).rejects.toThrow(
      OidcSettingsError,
    );
  });

  it("says the core does not serve settings on 404", async () => {
    await expect(fetchOidcSettings("https://kata.example.com", fakeFetch(404, "not found"))).rejects.toThrow(
      /does not serve OIDC settings \(404\)/,
    );
  });

  it("maps a network failure to CoreOfflineError", async () => {
    const failing: SettingsFetch = async () => {
      throw new TypeError("fetch failed");
    };
    await expect(fetchOidcSettings("https://kata.example.com", failing)).rejects.toBeInstanceOf(CoreOfflineError);
  });

  it("maps the REQUEST_TIMEOUT_MS abort to CoreTimeoutError", async () => {
    // Waits for the request signal to abort (REQUEST_TIMEOUT_MS), then fails like a real fetch.
    const hanging: SettingsFetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      });
    await expect(fetchOidcSettings("https://kata.example.com", hanging)).rejects.toBeInstanceOf(CoreTimeoutError);
  }, 15000);

  it("throws on 503", async () => {
    await expect(fetchOidcSettings("https://kata.example.com", fakeFetch(503, "down"))).rejects.toThrow(
      "core OIDC settings answered 503",
    );
  });

  it("throws on a non-JSON body", async () => {
    await expect(fetchOidcSettings("https://kata.example.com", fakeFetch(200, "<html>"))).rejects.toThrow(
      "core OIDC settings answer is not JSON",
    );
  });

  it("throws when issuer or client_id is missing", async () => {
    await expect(
      fetchOidcSettings("https://kata.example.com", fakeFetch(200, JSON.stringify({ client_id: "kata-ext" }))),
    ).rejects.toThrow("core OIDC settings lack issuer");
    await expect(
      fetchOidcSettings("https://kata.example.com", fakeFetch(200, JSON.stringify({ issuer: "https://id.example.com" }))),
    ).rejects.toThrow("core OIDC settings lack client_id");
  });

});
