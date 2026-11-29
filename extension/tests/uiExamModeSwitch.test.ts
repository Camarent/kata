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
  const toggle = root.querySelector<HTMLButtonElement>("button.exam-mode-switch");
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

  it("is a role=switch button whose aria-checked follows props.on", () => {
    const off = mount(false);
    expect(off.toggle?.getAttribute("role")).toBe("switch");
    expect(off.toggle?.getAttribute("aria-checked")).toBe("false");
    off.root.remove();

    const on = mount(true);
    expect(on.toggle?.getAttribute("aria-checked")).toBe("true");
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
});
