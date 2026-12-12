import { render } from "preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderSignOutConfirm } from "../src/ui/panel/settingsAccount";
import {
  REVIEW_TEXT,
  SIGNOUT_UNSYNCED_ONE,
  TEXT_SIGNOUT_CONFIRM,
} from "../src/ui/strings";

const hosts: HTMLElement[] = [];

function mounted(unsynced: number): HTMLElement {
  const host = document.createElement("div");
  document.body.append(host);
  hosts.push(host);
  host.append(
    renderSignOutConfirm(
      { unsynced, failed: false },
      { onConfirm: vi.fn(), onCancel: vi.fn() },
    ),
  );
  return host;
}

afterEach(() => {
  for (const host of hosts.splice(0)) render(null, host);
  document.body.replaceChildren();
});

describe("sign-out unsynced note", () => {
  it("reads the singular copy for exactly one unsynced mark", () => {
    const host = mounted(1);
    const note = host.querySelector(".note");
    expect(note?.textContent).toBe(SIGNOUT_UNSYNCED_ONE);
  });

  it("reads the plural copy with the live count for three marks", () => {
    const host = mounted(3);
    const note = host.querySelector(".note");
    expect(note?.textContent).toBe(
      "3 marks are not synced. They are lost if you sign out now.",
    );
    expect(note?.textContent).toBe(TEXT_SIGNOUT_CONFIRM[1]);
  });

  it("shows no note when nothing waits", () => {
    const host = mounted(0);
    expect(host.querySelector(".note")).toBeNull();
  });

  it("gives the review search label as a non-empty string", () => {
    expect(typeof REVIEW_TEXT.searchLabel).toBe("string");
    expect(REVIEW_TEXT.searchLabel.length).toBeGreaterThan(0);
  });
});
