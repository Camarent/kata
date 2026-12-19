import { afterEach, describe, expect, it, vi } from "vitest";
import { CoreHttpError } from "../src/coreClientErrors";
import type {
  StudyOfferOut,
  StudyOffersOut,
} from "../src/coreClientStudyFront";
import {
  renderTranscripts,
  TEXT_TRANSCRIPTS,
  type TranscriptsProps,
} from "../src/ui/panel/transcripts";

const hosts: HTMLElement[] = [];

afterEach(() => {
  for (const host of hosts.splice(0)) host.remove();
});

function offer(overrides: Partial<StudyOfferOut> = {}): StudyOfferOut {
  return {
    concept_id: null,
    concept_name: "Photosynthesis",
    offer_id: 7,
    status: "pending",
    transcript_id: 3,
    why: "Core of the plant energy lesson.",
    ...overrides,
  };
}

function fakeProps(
  overrides: Partial<TranscriptsProps> = {},
): TranscriptsProps {
  return {
    send: vi.fn((_text: string) => Promise.resolve(11)),
    fetchOffers: vi.fn((_jobId: number) =>
      Promise.resolve<StudyOffersOut>({
        job_id: 11,
        offers: [offer()],
        status: "done",
      }),
    ),
    accept: vi.fn((offerId: number) =>
      Promise.resolve(offer({ offer_id: offerId, status: "accepted" })),
    ),
    dismiss: vi.fn((offerId: number) =>
      Promise.resolve(offer({ offer_id: offerId, status: "dismissed" })),
    ),
    pollMs: 0,
    ...overrides,
  };
}

function mount(props: TranscriptsProps): HTMLElement {
  const host = renderTranscripts(props);
  document.body.append(host);
  hosts.push(host);
  return host;
}

const flush = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 0));

/** Lets queued renders and effects run: Preact runs effects after a paint frame, so wait past one. */
const settle = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 50));

/** The element matching `selector` in the host; a missing element fails the test. */
function one<T extends Element>(host: HTMLElement, selector: string): T {
  const el = host.querySelector<T>(selector);
  if (el === null) throw new Error(`no ${selector} in the screen`);
  return el;
}

/** Types the text, lets the screen re-render, then clicks send. */
async function pasteAndSend(host: HTMLElement, text: string): Promise<void> {
  const area = one<HTMLTextAreaElement>(host, "textarea.transcript-text");
  area.value = text;
  area.dispatchEvent(new Event("input", { bubbles: true }));
  await flush();
  one<HTMLButtonElement>(host, "button.transcript-send").click();
  await settle();
}

describe("transcript screen", () => {
  it("paste then send posts the pasted text", async () => {
    const props = fakeProps();
    const host = mount(props);
    await pasteAndSend(host, "Teacher: photosynthesis turns light into sugar.");
    await flush();
    expect(props.send).toHaveBeenCalledWith(
      "Teacher: photosynthesis turns light into sugar.",
    );
  });

  it("a picked file posts its text, not its file name", async () => {
    const props = fakeProps();
    const host = mount(props);
    const input = one<HTMLInputElement>(host, "input.transcript-file");
    const file = new File(["Lesson text from the file."], "lesson.txt", {
      type: "text/plain",
    });
    Object.defineProperty(input, "files", {
      value: [file],
      configurable: true,
    });
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
    expect(props.send).toHaveBeenCalledWith("Lesson text from the file.");
    expect(props.send).not.toHaveBeenCalledWith("lesson.txt");
  });

  it("renders the offers after the poll returns a finished job", async () => {
    const fetchOffers = vi
      .fn<(jobId: number) => Promise<StudyOffersOut>>()
      .mockResolvedValueOnce({ job_id: 11, offers: [], status: "pending" })
      .mockResolvedValueOnce({ job_id: 11, offers: [offer()], status: "done" });
    const props = fakeProps({ fetchOffers });
    const host = mount(props);
    await pasteAndSend(host, "Some lesson.");
    await settle();
    expect(fetchOffers).toHaveBeenCalledTimes(2);
    const row = one<HTMLElement>(host, "li.transcript-offer");
    expect(row.textContent).toContain("Photosynthesis");
    expect(row.textContent).toContain("Core of the plant energy lesson.");
  });

  it("accept and dismiss call their own method and update the row", async () => {
    const props = fakeProps();
    const host = mount(props);
    await pasteAndSend(host, "Some lesson.");
    await settle();

    one<HTMLButtonElement>(host, "button.accept-offer").click();
    await flush();
    expect(props.accept).toHaveBeenCalledWith(7);
    expect(props.dismiss).not.toHaveBeenCalled();
    expect(one<HTMLElement>(host, "li.transcript-offer").dataset.status).toBe(
      "accepted",
    );

    one<HTMLButtonElement>(host, "button.dismiss-offer").click();
    await flush();
    expect(props.dismiss).toHaveBeenCalledWith(7);
    expect(one<HTMLElement>(host, "li.transcript-offer").dataset.status).toBe(
      "dismissed",
    );
  });

  it("an over-size refusal shows the over-cap text", async () => {
    const props = fakeProps({
      send: vi.fn((_text: string) => Promise.reject(new CoreHttpError(413))),
    });
    const host = mount(props);
    await pasteAndSend(host, "x".repeat(10));
    await flush();
    expect(one<HTMLElement>(host, "p.transcript-message").textContent).toBe(
      TEXT_TRANSCRIPTS.tooLarge,
    );
  });

  it("the Back button calls onBack", async () => {
    const onBack = vi.fn();
    const host = mount(fakeProps({ onBack }));
    await settle();
    one<HTMLElement>(host, "wa-button.back").dispatchEvent(new Event("click"));
    expect(onBack).toHaveBeenCalledOnce();
  });
});
