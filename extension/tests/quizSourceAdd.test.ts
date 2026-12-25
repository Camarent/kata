// @ts-nocheck: test fixtures are partial and untyped, as in the sibling panel tests
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PanelState } from "../src/sidepanel";
import type { PanelChromeLike } from "../src/sidepanelBoot";
import type { ExamModeWiring } from "../src/sidepanelExamMode";
import { buildPanelHandlers } from "../src/sidepanelHandlers";
import type { TokenStore } from "../src/tokenStore";
import { renderSettingsAllowlist } from "../src/ui/panel/settingsAllowlist";
import { renderSettingsView } from "../src/sidepanelSettingsView";
import { panelSend } from "../src/panelSend";
import { CoreHttpError } from "../src/coreClientErrors";
import { OFF_INVENTORY_QUIZ_SOURCE } from "../src/ui/strings";
import { studyMessage } from "../src/ui/userMessage";

const [L_ADDRESS, L_ADD, L_HTTPS_ONLY, L_ACCEPTED, L_PENDING_RETRY] = OFF_INVENTORY_QUIZ_SOURCE;
const CORE_URL = "https://core.example";

afterEach(() => {
  vi.unstubAllGlobals();
});

function allText(root: HTMLElement): string {
  return root.textContent ?? "";
}

function addButton(screen: HTMLElement): HTMLElement {
  const button = screen.querySelector<HTMLElement>(".quiz-source-add");
  if (button === null) throw new Error("no Add button");
  return button;
}

function addressInput(screen: HTMLElement): HTMLInputElement {
  const input = screen.querySelector<HTMLInputElement>(".quiz-source-address");
  if (input === null) throw new Error("no address field");
  return input;
}

/** The add form state with an idle form: `add` overrides the form state. */
function addForm(add) {
  return { address: "", busy: false, notice: null, ...add };
}

/** The page with empty rows and the given add form. */
function renderAdd(add, handlers) {
  return renderSettingsAllowlist({ trusted: [], pending: [] }, addForm(add), handlers);
}

describe("allowed sources add form: the screen", () => {
  it("shows a labelled address field and an Add button", () => {
    const screen = renderAdd({}, { onBack: vi.fn() });
    expect(allText(screen)).toContain(L_ADDRESS);
    expect(addressInput(screen)).toBeTruthy();
    expect(allText(screen)).toContain(L_ADD);
  });

  it("draws the add form even while the list is still loading", () => {
    const screen = renderSettingsAllowlist(undefined, addForm({ address: "https://q.example/x" }), {});
    expect(addressInput(screen).value).toBe("https://q.example/x");
    expect(addButton(screen)).toBeTruthy();
  });

  it("sends the trimmed address to onAddQuizSource", () => {
    const onAddQuizSource = vi.fn();
    const screen = renderAdd({ address: "  https://q.example/x  " }, {
      onAddQuizSource,
    });
    addButton(screen).click();
    expect(onAddQuizSource).toHaveBeenCalledOnce();
    expect(onAddQuizSource).toHaveBeenCalledWith("https://q.example/x");
  });

  it("refuses an address that is not https on the screen and sends nothing", () => {
    const onAddQuizSource = vi.fn();
    const onRefuseAddress = vi.fn();
    const screen = renderAdd({ address: "http://q.example/x" }, {
      onAddQuizSource,
      onRefuseAddress,
    });
    addButton(screen).click();
    expect(onAddQuizSource).not.toHaveBeenCalled();
    expect(onRefuseAddress).toHaveBeenCalledOnce();
  });

  it("shows the refusal text from the notice", () => {
    const screen = renderAdd({ notice: { kind: "refused" } }, {});
    expect(allText(screen)).toContain(L_HTTPS_ONLY);
  });

  it("says the source is being read when the request is accepted", () => {
    const screen = renderAdd({ notice: { kind: "accepted" } }, {});
    expect(allText(screen)).toContain(L_ACCEPTED);
  });

  it("says to trust the site and add the address again when it is pending", () => {
    const screen = renderAdd({ address: "https://q.example/x", notice: { kind: "pending" } }, {});
    expect(allText(screen)).toContain(L_PENDING_RETRY);
    expect(addressInput(screen).value).toBe("https://q.example/x");
  });

  it("shows the failure text of any other failure", () => {
    const screen = renderAdd({ notice: { kind: "failed", text: "Core is down." } }, {});
    expect(allText(screen)).toContain("Core is down.");
  });

  it("sends nothing while a request runs", () => {
    const onAddQuizSource = vi.fn();
    const screen = renderAdd({ address: "https://q.example/x", busy: true }, {
      onAddQuizSource,
    });
    addButton(screen).click();
    expect(onAddQuizSource).not.toHaveBeenCalled();
  });

  it("passes the typed address to onAddressInput", () => {
    const onAddressInput = vi.fn();
    const screen = renderAdd({}, { onAddressInput });
    const input = addressInput(screen);
    input.value = "https://q.example/y";
    input.dispatchEvent(new Event("input"));
    expect(onAddressInput).toHaveBeenCalledWith("https://q.example/y");
  });
});

describe("allowed sources add form: the settings view", () => {
  it("draws the typed address kept in the panel state on a redraw", () => {
    const state = {
      settingsPage: "allowlist",
      session: null,
      status: { kind: "idle" },
      allowlist: [],
      quizSourceAdd: { address: "https://q.example/x", busy: false, notice: null },
    } as unknown as PanelState;
    const screen = renderSettingsView(state, {});
    expect(addressInput(screen).value).toBe("https://q.example/x");
  });

  it("keeps the typed address in the panel state when the field fires input", () => {
    const { handlers, panel } = addHandlers([], { settingsPage: "allowlist" });
    const screen = renderSettingsView(panel, handlers);
    const input = addressInput(screen);
    input.value = "https://q.example/y";
    input.dispatchEvent(new Event("input"));
    expect(panel.quizSourceAdd?.address).toBe("https://q.example/y");
  });

  it("sends the address typed on a fresh page when Add is pressed on the same draw", async () => {
    const { handlers, panel, sendMessage } = addHandlers([{ ok: true, data: 7 }], { settingsPage: "allowlist" });
    const screen = renderSettingsView(panel, handlers);
    const input = addressInput(screen);
    input.value = "https://q.example/y";
    input.dispatchEvent(new Event("input"));
    addButton(screen).click();
    await vi.waitFor(() => expect(panel.quizSourceAdd?.notice).toEqual({ kind: "accepted" }));
    expect(sendMessage).toHaveBeenCalledOnce();
    expect(sendMessage.mock.calls[0]?.[0]).toMatchObject({ type: "panel:addQuizSource", url: "https://q.example/y" });
  });
});

/** Panel handlers over an open session; `replies` answers each panel message in order. */
function addHandlers(replies: Array<Record<string, unknown>>, state: Partial<PanelState> = {}) {
  const sendMessage = vi.fn(() => Promise.resolve(replies.shift()));
  const api = { runtime: { sendMessage } } as unknown as PanelChromeLike;
  const panel: PanelState = {
    session: { baseUrl: CORE_URL },
    status: { kind: "idle" },
    allowlist: [],
    ...state,
  } as PanelState;
  const draw = vi.fn();
  const handlers = buildPanelHandlers({
    api,
    state: panel,
    tokens: {} as unknown as TokenStore,
    draw,
    send: <T>(message) => panelSend<T>(api, message),
    examMode: { handlers: {}, loadExamMode: () => Promise.resolve(), endInFlight: () => false } as unknown as ExamModeWiring,
  });
  return { handlers, panel, draw, sendMessage };
}

describe("allowed sources add form: the handlers", () => {
  it("keeps the typed address in the panel state", () => {
    const { handlers, panel } = addHandlers([]);
    handlers.quizSourceAdd.setAddress("https://q.example/y");
    expect(panel.quizSourceAdd?.address).toBe("https://q.example/y");
  });

  it("clears the field and says the source is being read when accepted", async () => {
    const { handlers, panel } = addHandlers([{ ok: true, data: 7 }], {
      quizSourceAdd: { address: "https://q.example/x", busy: false, notice: null },
    });
    await handlers.quizSourceAdd.add("https://q.example/x");
    expect(panel.quizSourceAdd).toEqual({ address: "", busy: false, notice: { kind: "accepted" } });
  });

  it("keeps the address and reloads the list when the site is pending", async () => {
    const rows = [{ id: 3, host: "q.example", status: "pending", tier: 1 }];
    const fetchSpy = vi.fn(() => Promise.resolve(new Response(JSON.stringify(rows), { status: 200, headers: { "content-type": "application/json" } })));
    vi.stubGlobal("fetch", fetchSpy);
    const { handlers, panel } = addHandlers(
      [{ ok: false, status: 400, code: "source_pending", detail: "source is pending: the owner must trust it before a quiz uses it" }],
      {
        settingsPage: "allowlist",
        quizSourceAdd: { address: "https://q.example/x", busy: false, notice: null },
      },
    );
    await handlers.quizSourceAdd.add("https://q.example/x");
    expect(panel.quizSourceAdd).toEqual({ address: "https://q.example/x", busy: false, notice: { kind: "pending" } });
    expect(fetchSpy).toHaveBeenCalledOnce();
    const screen = renderSettingsView(panel, handlers);
    expect(screen.querySelector(".allowlist-pending")?.textContent).toContain("q.example");
  });

  it("treats a 400 with any other detail as a failure and does not reload the list", async () => {
    const fetchSpy = vi.fn(() => Promise.resolve(new Response("[]", { status: 200, headers: { "content-type": "application/json" } })));
    vi.stubGlobal("fetch", fetchSpy);
    const { handlers, panel } = addHandlers(
      [{ ok: false, status: 400, detail: "too many pending sources: the owner must trust or remove one first" }],
      {
        quizSourceAdd: { address: "https://q.example/x", busy: false, notice: null },
      },
    );
    await handlers.quizSourceAdd.add("https://q.example/x");
    expect(panel.quizSourceAdd?.address).toBe("https://q.example/x");
    expect(panel.quizSourceAdd?.notice?.kind).toBe("failed");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("keeps the address and shows the message of any other failure", async () => {
    const { handlers, panel } = addHandlers([{ ok: false, status: 503, code: "http_5xx" }], {
      quizSourceAdd: { address: "https://q.example/x", busy: false, notice: null },
    });
    await handlers.quizSourceAdd.add("https://q.example/x");
    expect(panel.quizSourceAdd.address).toBe("https://q.example/x");
    expect(panel.quizSourceAdd.notice).toEqual({
      kind: "failed",
      text: studyMessage(new CoreHttpError(503, "http_5xx")),
    });
  });

  it("sends nothing on a second press while a request runs", async () => {
    let finish;
    const sendMessage = vi.fn(() => new Promise((resolve) => (finish = resolve)));
    const api = { runtime: { sendMessage } } as unknown as PanelChromeLike;
    const panel = {
      session: { baseUrl: CORE_URL },
      status: { kind: "idle" },
      quizSourceAdd: { address: "https://q.example/x", busy: false, notice: null },
    } as unknown as PanelState;
    const handlers = buildPanelHandlers({
      api,
      state: panel,
      tokens: {} as unknown as TokenStore,
      draw: vi.fn(),
      send: <T>(message) => panelSend<T>(api, message),
      examMode: { handlers: {}, loadExamMode: () => Promise.resolve(), endInFlight: () => false } as unknown as ExamModeWiring,
    });
    const first = handlers.quizSourceAdd.add("https://q.example/x");
    await handlers.quizSourceAdd.add("https://q.example/x");
    expect(sendMessage).toHaveBeenCalledOnce();
    finish({ ok: true, data: 1 });
    await first;
  });
});
