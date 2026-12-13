import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PanelHandlers } from "../src/sidepanel";
import { renderScanResults, type ScanResultRow } from "../src/ui/panel/scanResults";
import { SCAN_ROWS_CSS } from "../src/ui/panel/scanRowsCss";
import { HL_HOVER_MENU_TEXT } from "../src/ui/strings";

const ALIASED_ROW: ScanResultRow = {
  label: "TCP handshake",
  subject: "Networking basics",
  state: "new",
  alsoKnownAs: [
    { mergeId: 41, label: "three-way handshake" },
    { mergeId: 42, label: "SYN handshake" },
  ],
};

const PLAIN_ROW: ScanResultRow = { label: "Subnet mask", subject: "Networking basics", state: "new" };

function handlers(overrides: Partial<PanelHandlers> = {}): PanelHandlers {
  return { onUndoConceptMerge: vi.fn(async () => {}), ...overrides } as PanelHandlers;
}

function undoButton(line: Element, index: number): HTMLElement {
  const buttons = line.querySelectorAll("wa-button");
  const button = buttons[index];
  if (!(button instanceof HTMLElement)) throw new Error(`no Undo button at index ${index}`);
  return button;
}

describe("scan results: also-known-as line", () => {
  let root: HTMLElement;

  beforeEach(() => {
    root = document.createElement("main");
    document.body.append(root);
  });

  afterEach(() => {
    root.remove();
  });

  it("shows the alias names and one Undo per merge on a row whose concept has aliases", () => {
    root.append(renderScanResults({ status: "ready", rows: [ALIASED_ROW] }, handlers()));
    const line = root.querySelector("li.rrow .also-known");
    expect(line?.textContent).toContain(HL_HOVER_MENU_TEXT.alsoKnownAs);
    expect(line?.textContent).toContain("three-way handshake");
    expect(line?.textContent).toContain("SYN handshake");
    expect(line?.querySelectorAll("wa-button")).toHaveLength(2);
    expect(line?.querySelector("wa-button")?.textContent).toBe(HL_HOVER_MENU_TEXT.undoMerge);
  });

  it("Undo calls onUndoConceptMerge with that merge id and drops the alias from the line", async () => {
    const undo = vi.fn(async () => {});
    root.append(renderScanResults({ status: "ready", rows: [ALIASED_ROW] }, handlers({ onUndoConceptMerge: undo })));
    const line = root.querySelector(".also-known");
    if (line === null) throw new Error("no also-known line");
    undoButton(line, 0).click();
    expect(undo).toHaveBeenCalledWith(41);
    await vi.waitFor(() => {
      const remaining = root.querySelector(".also-known");
      expect(remaining?.textContent).not.toContain("three-way handshake");
      expect(remaining?.textContent).toContain("SYN handshake");
    });
  });

  it("renders no also-known-as line on a row without aliases", () => {
    root.append(renderScanResults({ status: "ready", rows: [PLAIN_ROW] }, handlers()));
    expect(root.querySelector(".also-known")).toBeNull();
    expect(root.querySelector("li.rrow.has-aliases")).toBeNull();
  });

  it("wraps the also-known-as line at 390 px: its own row, with overflow-wrap anywhere", () => {
    expect(SCAN_ROWS_CSS).toMatch(/\.scan-results \.rrow \.also-known \{[^}]*flex: 0 0 100%/);
    expect(SCAN_ROWS_CSS).toMatch(/\.scan-results \.rrow \.also-known \{[^}]*overflow-wrap: anywhere/);
  });
});
