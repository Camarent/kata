import { describe, expect, it, vi } from "vitest";
import { requestActiveSite, settingsPageHandlers, type SiteGrantApi } from "../src/sidepanelSettings";
import type { PanelState } from "../src/sidepanelState";
import type { StorageArea } from "../src/tokenStore";
import { refusalText } from "../src/ui/failureMessages";

/** A fake chrome with one active tab; `reply` is what the tab's page read answers, and an Error reply means no content script. */
function fakeGrantApi(tab: { id?: number; url?: string }, reply: unknown, granted = true) {
  const request = vi.fn((_request: { origins: string[] }) => Promise.resolve(granted));
  const sendMessage = vi.fn((_tabId: number, _message: unknown) =>
    reply instanceof Error ? Promise.reject(reply) : Promise.resolve(reply),
  );
  const api: SiteGrantApi = {
    tabs: { query: () => Promise.resolve([tab]), sendMessage },
    permissions: { request },
  };
  return { api, request, sendMessage };
}

const readableBlocks = [{ text: "Borrowing is lending." }];

describe("requestActiveSite", () => {
  it("uses the tab address and asks for its host when Chrome shows the address", async () => {
    const { api, request, sendMessage } = fakeGrantApi({ id: 1, url: "https://example.org/notes?x=1" }, undefined);
    const origin = await requestActiveSite(api);
    expect(origin).toBe("https://example.org");
    expect(request).toHaveBeenCalledWith({ origins: ["https://example.org/*"] });
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("takes the address the page reports when Chrome hides the tab address", async () => {
    const reply = { url: "https://hidden.example/page", title: "Hidden", blocks: readableBlocks };
    const { api, request } = fakeGrantApi({ id: 1 }, reply);
    const origin = await requestActiveSite(api);
    expect(origin).toBe("https://hidden.example");
    expect(request).toHaveBeenCalledWith({ origins: ["https://hidden.example/*"] });
  });

  it("rejects with the browser_page refusal and asks for no permission when the page reports no web address", async () => {
    const { api, request } = fakeGrantApi({ id: 1 }, new Error("no receiver"));
    await expect(requestActiveSite(api)).rejects.toThrow(refusalText("browser_page"));
    expect(request).not.toHaveBeenCalled();
  });

  it("rejects with the pdf refusal and asks for no permission for a PDF page", async () => {
    const { api, request } = fakeGrantApi({ id: 1 }, { refusal: "pdf", url: "https://files.example/a.pdf" });
    await expect(requestActiveSite(api)).rejects.toThrow(refusalText("pdf"));
    expect(request).not.toHaveBeenCalled();
  });

  it("adds a near-empty page that still has an address", async () => {
    const { api, request } = fakeGrantApi({ id: 1 }, { refusal: "near_empty", url: "https://thin.example/p" });
    await expect(requestActiveSite(api)).resolves.toBe("https://thin.example");
    expect(request).toHaveBeenCalledWith({ origins: ["https://thin.example/*"] });
  });

  it("adds an error page that still has an address", async () => {
    const { api } = fakeGrantApi({ id: 1 }, { refusal: "error_page", url: "https://broken.example/p" });
    await expect(requestActiveSite(api)).resolves.toBe("https://broken.example");
  });

  it("asks for the permission after the one page read", async () => {
    const reply = { url: "https://order.example/p", title: "", blocks: readableBlocks };
    const { api, request, sendMessage } = fakeGrantApi({ id: 1 }, reply);
    await requestActiveSite(api);
    expect(sendMessage.mock.invocationCallOrder[0]).toBeLessThan(request.mock.invocationCallOrder[0] ?? 0);
  });

  it("asks for no permission before the page read answers", async () => {
    let answer: (reply: unknown) => void = () => undefined;
    const { api, request, sendMessage } = fakeGrantApi({ id: 1 }, undefined);
    sendMessage.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    const origin = requestActiveSite(api);
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    expect(request).not.toHaveBeenCalled();
    answer({ url: "https://slow.example/p", title: "", blocks: readableBlocks });
    await expect(origin).resolves.toBe("https://slow.example");
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("rejects with the refusal text when the permission is denied", async () => {
    const { api } = fakeGrantApi({ id: 1, url: "https://example.org/" }, undefined, false);
    await expect(requestActiveSite(api)).rejects.toThrow("Permission to read this site was refused; it was not added.");
  });

  it("Add this site on a refused page shows the refusal text on the sites page and adds nothing", async () => {
    const { api } = fakeGrantApi({ id: 1 }, new Error("no receiver"));
    const addCurrentSite = vi.fn((_origin: string) => Promise.resolve());
    const area: StorageArea = {
      get: () => Promise.resolve({}),
      set: () => Promise.resolve(),
      remove: () => Promise.resolve(),
    };
    const state = {} as PanelState;
    const handlers = settingsPageHandlers({
      area,
      state,
      draw: vi.fn(),
      disconnect: vi.fn(),
      changeServer: vi.fn(),
      requestCurrentSite: () => requestActiveSite(api),
      addCurrentSite,
    });
    await handlers.onAddSite();
    expect(state.sitesError).toBe(refusalText("browser_page"));
    expect(addCurrentSite).not.toHaveBeenCalled();
  });
});
