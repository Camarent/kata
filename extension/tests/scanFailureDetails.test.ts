import { describe, expect, it, vi } from "vitest";
import { DEFAULT_LOCAL_MODEL_SETTINGS } from "../src/localModel";
import { scanHandlers } from "../src/sidepanelScan";
import type { PanelState } from "../src/sidepanelState";
import { renderScanTab } from "../src/sidepanelViews";
import type { PanelHandlers } from "../src/types";
import { fakeDailyApi } from "./helpers/dailyApiFake";
import { renderFailureDetails } from "../src/ui/panel/failureDetails";
import { errorDetailLine, hasFailureCopy } from "../src/ui/failureMessages";
import { scanFailureCopy } from "../src/ui/panel/statusText";
import { SCAN_STATUS_COPY } from "../src/ui/strings";
import { fakePathHandlers } from "./helpers/pathHandlersFake";

/** The fake GitHub token shape the secret scan tests use; split so no key shape sits in source. */
const GITHUB_TOKEN = "gh" + "p_" + "a1B2c3D4e5" + "F6g7H8i9J0" + "k1L2m3N4o5" + "P6q7R8";

/** Text of the copyable Details block the failure renders. */
function detailsText(text: string, context: Parameters<typeof renderFailureDetails>[1]): string {
  const root = document.createElement("main");
  root.append(renderFailureDetails(text, context));
  return root.querySelector("pre")?.textContent ?? "";
}

describe("scan failure details with no code", () => {
  it("renders the error name and message in the Details text", () => {
    const body = detailsText("boom", { error: { name: "Error", message: "boom" } });
    expect(body.split("\n")).toContain("Error: boom");
  });

  it("withholds a message that contains a secret, and keeps the token out of the Details text", () => {
    const body = detailsText("boom", { error: { name: "Error", message: `leaked ${GITHUB_TOKEN}` } });
    expect(body).not.toContain(GITHUB_TOKEN);
    expect(body).toContain("[withheld: contains ");
  });

  it("cuts a name longer than 80 characters", () => {
    const longName = "N".repeat(120);
    expect(errorDetailLine({ name: longName, message: "x" })).toBe(`${"N".repeat(80)}: x`);
  });

  it("gives the same error line for the no-code path of the status text copy", () => {
    const copy = scanFailureCopy(undefined);
    expect(copy.details.split("\n")[0]).toBe(`${SCAN_STATUS_COPY.errorCodeLabel}: unknown`);
    const body = detailsText(copy.details, { error: { name: "Error", message: "boom" } });
    expect(body.split("\n")).toContain("Error: boom");
  });

  it("leaves the Details text of a mapped code without an error line", () => {
    const mapped = scanFailureCopy({ code: "no_cloud_key", detail: [] });
    expect(detailsText(mapped.details, {})).toBe(mapped.details);
  });

  it("tells a mapped code from a code with no copy, so the unmapped one gets the error line", () => {
    expect(hasFailureCopy("no_cloud_key")).toBe(true);
    expect(hasFailureCopy("weird_code")).toBe(false);
  });
});

/** A panel state with the default local model view, as the boot script sets it. */
function panelState(): PanelState {
  return {
    session: null,
    status: { kind: "idle" },
    localModel: { settings: { ...DEFAULT_LOCAL_MODEL_SETTINGS }, probe: null },
  };
}

/** Handlers the Scan tab render never calls. */
function tabHandlers(): PanelHandlers {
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
    onModelhost: vi.fn(),
  };
}

/** Runs a scan whose reply is `data`; returns the stored state and the Details text of the rendered Scan tab. */
async function scanWithReply(data: unknown) {
  const state = panelState();
  const handlers = scanHandlers({
    api: { runtime: { sendMessage: async () => ({ ok: true as const, data }) } },
    state,
    draw: () => {},
  });
  await handlers.onScan();
  const tab = renderScanTab(state, tabHandlers());
  return { state, details: tab.querySelector("details.scan-failed-details pre")?.textContent ?? "" };
}

/** The failure a stored error status carries, or undefined. */
function storedFailure(state: PanelState) {
  return state.status.kind === "error" ? state.status.failure : undefined;
}

describe("scan reply to failure", () => {
  it("sets the error for a scan error with no code and shows it in the Details of the Scan tab", async () => {
    const { state, details } = await scanWithReply({ error: "x" });
    expect(storedFailure(state)?.error).toEqual({ name: "Error", message: "x" });
    expect(details.split("\n")).toContain("Error: x");
  });

  it("sets the error for a code with no copy", async () => {
    const { state, details } = await scanWithReply({ error: "odd", code: "weird_code" });
    expect(storedFailure(state)?.error).toEqual({ name: "Error", message: "odd" });
    expect(details.split("\n")).toContain("Error: odd");
  });

  it("leaves the error out for a mapped code", async () => {
    const { state, details } = await scanWithReply({ error: "job failed", code: "no_cloud_key" });
    expect(storedFailure(state)).toBeDefined();
    expect(storedFailure(state)?.error).toBeUndefined();
    expect(details).not.toContain("job failed");
  });
});

/** Runs a scan whose request rejects with `thrown`; returns the stored state. */
async function scanRejecting(thrown: unknown): Promise<PanelState> {
  const state = panelState();
  const handlers = scanHandlers({
    api: {
      runtime: {
        sendMessage: async () => {
          throw thrown;
        },
      },
    },
    state,
    draw: () => {},
  });
  await handlers.onScan();
  return state;
}

describe("scan request that throws", () => {
  it("sets the thrown Error's name and message as the failure error", async () => {
    const state = await scanRejecting(new Error("port closed"));
    expect(state.status.kind).toBe("error");
    expect(storedFailure(state)?.error).toEqual({ name: "Error", message: "port closed" });
  });

  it("shows the thrown error in the Details of the Scan tab", async () => {
    const state = await scanRejecting(new Error("port closed"));
    const tab = renderScanTab(state, tabHandlers());
    const details = tab.querySelector("details.scan-failed-details pre")?.textContent ?? "";
    expect(details.split("\n")).toContain("Error: port closed");
  });

  it("shows a value that is not an Error as its text", async () => {
    const state = await scanRejecting("gone");
    expect(storedFailure(state)?.error).toEqual({ name: "Error", message: "gone" });
  });
});

describe("scan error with an empty message", () => {
  it("skips the error line when the message is empty", () => {
    const body = detailsText("boom", { error: { name: "Error", message: "" } });
    expect(body).toBe("boom");
  });
});
