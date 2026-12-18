// @ts-nocheck
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { queryDeep } from "./helpers/shadow";
import { CoreHttpError, CoreOfflineError, CoreTimeoutError } from "../src/coreClient";
import type { ScanConceptCandidate } from "../src/coreClientTypes";
import type { PanelHandlers } from "../src/sidepanel";
import { failureMessage } from "../src/ui/failureMessages";
import { renderCourseGenerate } from "../src/ui/panel/courseGenerate";
import { renderWhichOne } from "../src/ui/overlay/whichOne";
import { renderStateMenu } from "../src/ui/stateMenu";
import { renderTrackCreate } from "../src/ui/panel/trackCreate";
import { TEXT_COURSE_GENERATE } from "../src/ui/strings";

let root: HTMLElement;

beforeEach(() => {
  root = document.createElement("main");
  document.body.append(root);
});

afterEach(() => {
  root.remove();
});

/** Lets the promise chains of a click settle. */
async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** Handlers the generate screen never calls; only onCreateCourse differs per test. */
function generateHandlers(onCreateCourse: PanelHandlers["onCreateCourse"]): PanelHandlers {
  return {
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
    onCreateCourse,
    onRegenerateCourse: vi.fn(async () => {}),
    onModelhost: vi.fn(async () => ({ ok: true, text: "done" })),
  };
}

/** Types a title and submits the generate form. */
function submitTitle(): void {
  const input = root.querySelector<HTMLInputElement>("input[name=title]");
  if (input === null) throw new Error("no title input");
  input.value = "Algebra";
  root.querySelector("form")?.dispatchEvent(new Event("submit", { cancelable: true }));
}

describe("course generation failure", () => {
  it("shows the mapped message for the core failure code and a Details disclosure with the code", async () => {
    const onCreateCourse = vi.fn(async () => {
      throw new CoreHttpError(500, "relay_timeout");
    });
    root.append(renderCourseGenerate(generateHandlers(onCreateCourse), { serverDown: false, onCancel: vi.fn(), onDone: vi.fn() }));
    submitTitle();
    await flush();
    expect(root.querySelector("p.error")?.textContent).toBe(failureMessage("relay_timeout").message);
    expect(root.querySelector("details.generate-failed-details summary")?.textContent).toBe("Details");
    expect(root.querySelector("details.generate-failed-details pre")?.textContent).toBe("Error code: relay_timeout");
  });

  it("shows the could-not-generate text and no Details when the failure has no code", async () => {
    const onCreateCourse = vi.fn(async () => {
      throw new Error("boom");
    });
    root.append(renderCourseGenerate(generateHandlers(onCreateCourse), { serverDown: false, onCancel: vi.fn(), onDone: vi.fn() }));
    submitTitle();
    await flush();
    expect(root.querySelector("p.error")?.textContent).toBe(TEXT_COURSE_GENERATE[9]);
    expect(root.querySelector("details.generate-failed-details")).toBeNull();
  });

  it("shows the network table copy when the generate request times out", async () => {
    const onCreateCourse = vi.fn(async () => {
      throw new CoreTimeoutError("slow");
    });
    root.append(renderCourseGenerate(generateHandlers(onCreateCourse), { serverDown: false, onCancel: vi.fn(), onDone: vi.fn() }));
    submitTitle();
    await flush();
    expect(root.querySelector("p.error")?.textContent).toBe(failureMessage("network").message);
  });

  it("shows the HTTP 5xx table copy when the failure is a 5xx with no code", async () => {
    const onCreateCourse = vi.fn(async () => {
      throw new CoreHttpError(503);
    });
    root.append(renderCourseGenerate(generateHandlers(onCreateCourse), { serverDown: false, onCancel: vi.fn(), onDone: vi.fn() }));
    submitTitle();
    await flush();
    expect(root.querySelector("p.error")?.textContent).toBe(failureMessage("http_5xx").message);
    expect(root.querySelector("details.generate-failed-details")).toBeNull();
  });
});

describe("quiz and explain save failures", () => {
  const candidate: ScanConceptCandidate = { conceptId: 7, label: "SYN" };

  it("which-one pick shows the HTTP 5xx table copy when the save fails with a 5xx", async () => {
    const chooseConcept = vi.fn(async () => {
      throw new CoreHttpError(503);
    });
    root.append(renderWhichOne({ topicId: 3, word: "SYN", candidates: [candidate], client: { chooseConcept }, onPick: vi.fn() }));
    queryDeep<HTMLButtonElement>(root, "button.candidate")?.click();
    await vi.waitFor(() => expect(queryDeep(root, "p.note")?.textContent).toBe(failureMessage("http_5xx").message));
  });

  it("which-one pick shows the network table copy when the core is offline", async () => {
    const chooseConcept = vi.fn(async () => {
      throw new CoreOfflineError();
    });
    root.append(renderWhichOne({ topicId: 3, word: "SYN", candidates: [candidate], client: { chooseConcept }, onPick: vi.fn() }));
    queryDeep<HTMLButtonElement>(root, "button.candidate")?.click();
    await vi.waitFor(() => expect(queryDeep(root, "p.note")?.textContent).toBe(failureMessage("network").message));
  });

  it("state menu shows the HTTP 5xx table copy when the choice fails with a 5xx", async () => {
    const onChoose = vi.fn(async () => {
      throw new CoreHttpError(500);
    });
    root.append(renderStateMenu("new", onChoose));
    root.querySelector<HTMLButtonElement>("button.state-button")?.click();
    await vi.waitFor(() => expect(root.textContent).toContain(failureMessage("http_5xx").message));
  });

  it("state menu shows the network table copy when the core is offline", async () => {
    const onChoose = vi.fn(async () => {
      throw new CoreOfflineError();
    });
    root.append(renderStateMenu("new", onChoose));
    root.querySelector<HTMLButtonElement>("button.state-button")?.click();
    await vi.waitFor(() => expect(root.textContent).toContain(failureMessage("network").message));
  });
});

describe("track save failures", () => {
  /** Renders the create-track form with a save that rejects with `error`, then submits it. */
  function submitTrack(error: unknown): void {
    const onCreate = vi.fn(async () => {
      throw error;
    });
    root.append(renderTrackCreate({ state: "form" }, { onCreate, onCancel: vi.fn() }));
    const name = root.querySelector<HTMLInputElement>('input[name="name"]');
    const deadline = root.querySelector<HTMLInputElement>('input[name="deadline"]');
    if (name === null || deadline === null) throw new Error("no track fields");
    name.value = "Algebra";
    deadline.value = "2026-12-31";
    root.querySelector("form")?.dispatchEvent(new Event("submit", { cancelable: true }));
  }

  it("shows the HTTP 5xx table copy when the save fails with a 5xx", async () => {
    submitTrack(new CoreHttpError(500));
    await vi.waitFor(() => expect(root.querySelector("form .error")?.textContent).toBe(failureMessage("http_5xx").message));
  });

  it("shows the network table copy when the save times out", async () => {
    submitTrack(new CoreTimeoutError("slow"));
    await vi.waitFor(() => expect(root.querySelector("form .error")?.textContent).toBe(failureMessage("network").message));
  });
});
