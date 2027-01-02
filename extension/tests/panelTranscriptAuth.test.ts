import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderPanel, type PanelHandlers } from "../src/sidepanel";
import { fakeDailyApi } from "./helpers/dailyApiFake";
import type { PanelState } from "../src/sidepanelState";
import { fakePathHandlers } from "./helpers/pathHandlersFake";

const session = { baseUrl: "http://localhost:8000" };
const bearer = { accessToken: async () => "access-token-1", refresh: async () => null };

/** Every panel handler as a spy, with the settings pages the transcript screen sits under. */
function handlers(overrides: Partial<PanelHandlers> = {}): PanelHandlers {
  return {
    onTab: vi.fn(),
    dailyApi: fakeDailyApi(),
    onSignIn: vi.fn(),
    onDisconnect: vi.fn(),
    onChangeServer: vi.fn(),
    onCancelChange: vi.fn(),
    onKnown: vi.fn(async () => "saved" as const),
    onScan: vi.fn(async () => {}),
    onReview: vi.fn(async () => {}),
    onSetConcept: vi.fn(async () => {}),
    onCloseReview: vi.fn(),
    onOpenCourse: vi.fn(async () => {}),
    onOpenCoursePreview: vi.fn(async () => {}),
    onDeleteCourse: vi.fn(async () => {}),
    ...fakePathHandlers(),
    onCreateCourse: vi.fn(async () => {}),
    onRegenerateCourse: vi.fn(async () => {}),
    onModelhost: vi.fn(async () => ({ ok: true, text: "done" })),
    settingsPages: {
      open: vi.fn(async () => {}),
      onRemoveSite: vi.fn(async () => {}),
      onAddSite: vi.fn(async () => {}),
      onToggleJokes: vi.fn(async () => {}),
      onJokeInterval: vi.fn(async () => {}),
      onTheme: vi.fn(async () => {}),
      onSignOutOpen: vi.fn(),
      onSignOutCancel: vi.fn(),
      onSignOutConfirm: vi.fn(async () => {}),
      onChangeServer: vi.fn(),
      onDisconnect: vi.fn(),
      onBack: vi.fn(),
    },
    quizSourceAdd: { setAddress: vi.fn(), refuse: vi.fn(), add: vi.fn(async () => {}) },
    localModel: { onSave: vi.fn(async () => {}), onCheck: vi.fn(async () => {}) },
    examEntry: { onSave: vi.fn(async () => {}), onCancel: vi.fn() },
    examModeResult: { onSave: vi.fn(async () => {}), onDone: vi.fn() },
    examModeImport: { onFile: vi.fn(), onKeep: vi.fn(), onConfirm: vi.fn(), onCancel: vi.fn() },
    ...overrides,
  };
}

const transcriptState = (): PanelState => ({
  session,
  status: { kind: "idle" },
  tab: "settings",
  settingsPage: "transcripts",
});

describe("transcript screen sends the sign-in token", () => {
  let root: HTMLElement;

  beforeEach(() => {
    root = document.createElement("main");
    document.body.append(root);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    root.remove();
  });

  it("sends the bearer header with a pasted transcript", async () => {
    const fetchSpy = vi.fn(
      async (_input: string, init?: RequestInit): Promise<Response> =>
        init?.method === "POST"
          ? new Response(JSON.stringify({ job_id: 5 }), {
              status: 202,
              headers: { "Content-Type": "application/json" },
            })
          : new Response("", { status: 500 }),
    );
    vi.stubGlobal("fetch", fetchSpy);
    renderPanel(root, transcriptState(), handlers({ bearer }));
    const area = root.querySelector<HTMLTextAreaElement>("textarea.transcript-text");
    if (area === null) throw new Error("no transcript text area");
    area.value = "Lesson text";
    area.dispatchEvent(new Event("input", { bubbles: true }));
    // Preact draws the typed text on the next tick; the send button reads the drawn text.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    root.querySelector<HTMLButtonElement>("button.transcript-send")?.click();
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalled());
    const init = fetchSpy.mock.calls[0]?.[1];
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer access-token-1");
  });
});
