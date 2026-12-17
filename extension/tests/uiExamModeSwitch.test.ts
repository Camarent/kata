// @ts-nocheck
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { renderConnection } from "../src/ui/panel/connection";
import { EXAM_MODE_TEXT } from "../src/ui/strings";

/** The approved screen inventory: em-switch must carry exactly these texts. */
const INVENTORY: { id: string; text: string[] }[] = JSON.parse(
  readFileSync(join(process.cwd(), "tests/fixtures/screen-inventory.json"), "utf-8"),
);

const SWITCH = INVENTORY.find((s) => s.id === "em-switch");

function mount(on: boolean, onToggle = vi.fn()) {
  const root = renderConnection(undefined, vi.fn(), undefined, { on, onToggle });
  document.body.append(root);
  const toggle = root.querySelector<HTMLElement>("wa-switch.exam-mode-switch");
  return { root, toggle, onToggle };
}

describe("exam-mode switch", () => {
  it("shows the inventory label", () => {
    const { root } = mount(false);
    expect(SWITCH?.text[0]).toBe(EXAM_MODE_TEXT.switchLabel);
    expect(root.querySelector(".em-switch-label")?.textContent).toBe(SWITCH?.text[0]);
    root.remove();
  });

  it("is a wa-switch in the panel header row, whose checked state follows the on flag", () => {
    const off = mount(false);
    expect(off.toggle?.closest(".panel-head")).not.toBeNull();
    expect(off.toggle?.hasAttribute("checked")).toBe(false);
    off.root.remove();

    const on = mount(true);
    expect(on.toggle?.hasAttribute("checked")).toBe(true);
    on.root.remove();
  });

  it("click calls onToggle with the opposite of the on flag", () => {
    const off = mount(false);
    off.toggle?.click();
    expect(off.onToggle).toHaveBeenCalledWith(true);
    off.root.remove();

    const on = mount(true);
    on.toggle?.click();
    expect(on.onToggle).toHaveBeenCalledWith(false);
    on.root.remove();
  });

  it("a click on a child of the wa-switch host does not toggle; the host click toggles once", () => {
    const { root, toggle, onToggle } = mount(false);
    const label = root.querySelector<HTMLElement>(".em-switch-label");
    label?.click();
    expect(onToggle).not.toHaveBeenCalled();
    toggle?.click();
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(onToggle).toHaveBeenCalledWith(true);
    root.remove();
  });
});
