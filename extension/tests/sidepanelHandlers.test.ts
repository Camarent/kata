import { describe, expect, it } from "vitest";
import type { PanelState } from "../src/sidepanel";
import { clearPanelSession } from "../src/sidepanelHandlers";

describe("clearPanelSession", () => {
  it("forgets the blocks marked known in the dropped session", () => {
    const state: PanelState = {
      session: null,
      rows: [],
      status: { kind: "idle" },
      knownBlocks: new Set(["b3"]),
    };
    clearPanelSession(state);
    expect(state.knownBlocks?.has("b3")).toBe(false);
    expect(state.knownBlocks?.size ?? 0).toBe(0);
  });
});
