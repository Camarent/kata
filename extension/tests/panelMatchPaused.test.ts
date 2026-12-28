import { describe, expect, it, vi } from "vitest";
import type { PanelHandlers } from "../src/types";
import type { PanelState } from "../src/sidepanelState";
import { renderScanTab } from "../src/sidepanelViews";

const session = { baseUrl: "http://localhost:8000" };

const PAUSED_LEAD = "Matching concepts is paused.";
const NO_CLOUD_KEY = "No cloud model set up";

const handlers = { onScan: vi.fn() } as unknown as PanelHandlers;

function stateWith(storedEngineMissing?: PanelState["storedEngineMissing"]): PanelState {
  return {
    session,
    status: { kind: "idle" },
    ...(storedEngineMissing === undefined ? {} : { storedEngineMissing }),
  };
}

describe("panel match paused line", () => {
  it("shows the paused line with the engine reason when the stored note is set, without a failed chunk", () => {
    const tab = renderScanTab(stateWith("cloud"), handlers);
    const line = tab.querySelector(".match-paused");
    expect(line?.textContent).toBe(`${PAUSED_LEAD} ${NO_CLOUD_KEY}`);
  });

  it("removes the line when the stored note is cleared", () => {
    const tab = renderScanTab(stateWith(null), handlers);
    expect(tab.querySelector(".match-paused")).toBeNull();
  });

  it("shows no line when no note was ever stored", () => {
    const tab = renderScanTab(stateWith(), handlers);
    expect(tab.querySelector(".match-paused")).toBeNull();
  });
});
