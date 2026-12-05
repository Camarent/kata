import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { renderExamModeSwitch } from "../src/ui/panel/examModeSwitch";
import { EXAM_MODE_TEXT } from "../src/ui/strings";

/** The approved screen inventory: em-switch must carry exactly these texts. */
const INVENTORY: { id: string; text: string[] }[] = JSON.parse(
  readFileSync(join(process.cwd(), "tests/fixtures/screen-inventory.json"), "utf-8"),
);

const SWITCH = INVENTORY.find((s) => s.id === "em-switch");

function mount(on: boolean, onToggle = vi.fn()) {
  const root = renderExamModeSwitch({ on }, { onToggle });
  document.body.append(root);
  const toggle = root.querySelector<HTMLElement>("wa-switch.exam-mode-switch");
  return { root, toggle, onToggle };
}

describe("exam-mode switch", () => {
  it("shows the inventory label and effect text", () => {
    const { root } = mount(false);
    expect(SWITCH?.text).toEqual([EXAM_MODE_TEXT.switchLabel, EXAM_MODE_TEXT.switchEffect]);
    expect(root.querySelector(".em-switch-label")?.textContent).toBe(SWITCH?.text[0]);
    expect(root.querySelector(".em-switch-effect")?.textContent).toBe(SWITCH?.text[1]);
    root.remove();
  });

  it("is a wa-switch whose checked state follows props.on", () => {
    const off = mount(false);
    expect(off.toggle?.hasAttribute("checked")).toBe(false);
    off.root.remove();

    const on = mount(true);
    expect(on.toggle?.hasAttribute("checked")).toBe(true);
    on.root.remove();
  });

  it("click calls onToggle with the opposite of props.on", () => {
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
