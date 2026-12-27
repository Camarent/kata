import { describe, expect, it, vi } from "vitest";
import type { StudyReportIn } from "../src/coreClientStudy";
import { ReportWrong, type ReportSend, type ReportWrongProps } from "../src/ui/reportWrong";
import { mountPreact } from "../src/ui/jsx/mount";
import { userMessage } from "../src/ui/userMessage";

function control(send: ReportSend, over: Partial<ReportWrongProps> = {}): HTMLElement {
  const props: ReportWrongProps = { entity: "concept", entityId: 7, send, ...over };
  return mountPreact(ReportWrong, props);
}

function button(root: HTMLElement): HTMLButtonElement {
  const found = root.querySelector("button.report-wrong-button");
  if (!(found instanceof HTMLButtonElement)) throw new Error("no Report wrong button");
  return found;
}

function sendButton(root: HTMLElement): HTMLButtonElement {
  const found = root.querySelector("button.report-wrong-send");
  if (!(found instanceof HTMLButtonElement)) throw new Error("no send button");
  return found;
}

function noteField(root: HTMLElement): HTMLInputElement {
  const found = root.querySelector("input.report-wrong-note");
  if (!(found instanceof HTMLInputElement)) throw new Error("no note field");
  return found;
}

function typeNote(root: HTMLElement, text: string): void {
  const field = noteField(root);
  field.value = text;
  field.dispatchEvent(new Event("input"));
}

function statusText(root: HTMLElement): string | null {
  return root.querySelector(".report-wrong-status")?.textContent ?? null;
}

// Preact renders a state change on a later tick; the next click must see that render.
async function nextTick(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

// Presses Report wrong and waits for the note field and the send button to render.
async function press(root: HTMLElement): Promise<void> {
  button(root).click();
  await nextTick();
}

describe("ReportWrong", () => {
  it("renders only the Report wrong button until it is pressed", async () => {
    const root = control(() => Promise.resolve({}));
    expect(button(root).textContent).toBe("Report wrong");
    expect(root.querySelector("input.report-wrong-note")).toBeNull();
    expect(root.querySelector("button.report-wrong-send")).toBeNull();
    await press(root);
    expect(noteField(root).value).toBe("");
    expect(sendButton(root).textContent).toBe("Send");
    expect(root.querySelector("button.report-wrong-button")).toBeNull();
  });

  it("sends the entity and no note when the note is empty", async () => {
    const send = vi.fn<ReportSend>(() => Promise.resolve({}));
    const root = control(send);
    await press(root);
    sendButton(root).click();
    expect(send).toHaveBeenCalledWith({ entity: "concept", entity_id: 7 } satisfies StudyReportIn);
    await vi.waitFor(() => expect(statusText(root)).toBe("Sent"));
  });

  it("sends the entity with the typed note", async () => {
    const send = vi.fn<ReportSend>(() => Promise.resolve({}));
    const root = control(send, { entity: "point", entityId: 3 });
    await press(root);
    typeNote(root, "the step order is wrong");
    await nextTick();
    sendButton(root).click();
    expect(send).toHaveBeenCalledWith({
      entity: "point",
      entity_id: 3,
      note: "the step order is wrong",
    } satisfies StudyReportIn);
    await vi.waitFor(() => expect(statusText(root)).toBe("Sent"));
  });

  it("shows the shared error text when the send fails", async () => {
    const failure = new Error("core refused");
    const send = vi.fn<ReportSend>(() => Promise.reject(failure));
    const root = control(send);
    await press(root);
    sendButton(root).click();
    const expected = userMessage(failure);
    await vi.waitFor(() => expect(statusText(root)).toBe(expected));
    expect(root.querySelector(".report-wrong-status.err")).not.toBeNull();
  });
});
