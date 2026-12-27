// @ts-nocheck
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  examModeWiring,
  IMPORT_FILE_MAX_BYTES,
} from "../src/sidepanelExamMode";
import {
  renderExamImportConfirm,
  type ExamImportConfirmHandlers,
  type ExamImportConfirmProps,
} from "../src/ui/panel/examImportConfirm";
import { renderPanel, type PanelHandlers, type PanelState } from "../src/sidepanel";
import type { PanelMessage } from "../src/messages";
import type { PanelChromeLike } from "../src/sidepanelBoot";
import { buildPanelHandlers, panelSend } from "../src/sidepanelHandlers";
import type { TokenStore } from "../src/tokenStore";
import { CoreHttpError } from "../src/coreClientErrors";
import { EXAM_MODE_TEXT, TEXT_EM_IMPORT } from "../src/ui/strings";

/** The approved screen inventory: em-import must carry exactly the import texts. */
const INVENTORY: { id: string; text: string[] }[] = JSON.parse(
  readFileSync(
    join(process.cwd(), "tests/fixtures/screen-inventory.json"),
    "utf-8",
  ),
);

const READY_PREVIEW = {
  title: "Networks",
  questions: [
    {
      position: 0,
      question: "What is TCP?",
      choices: ["A protocol", "A cable"],
      answer: "A protocol",
      picked: "A protocol",
      correct: true,
      concept_ids: [4],
      proposed_names: [],
    },
    {
      position: 1,
      question: "What is ARP?",
      choices: ["x", "y"],
      answer: "y",
      picked: "x",
      correct: false,
      concept_ids: [],
      proposed_names: ["ARP"],
    },
  ],
};

function handlers(): ExamImportConfirmHandlers {
  return {
    onFile: vi.fn(),
    onKeep: vi.fn(),
    onConfirm: vi.fn(),
    onCancel: vi.fn(),
  };
}

function readyProps(): ExamImportConfirmProps {
  return {
    kind: "ready",
    title: READY_PREVIEW.title,
    questions: READY_PREVIEW.questions.map((q) => ({
      position: q.position,
      question: q.question,
      choices: q.choices,
      answer: q.answer,
      picked: q.picked,
      correct: q.correct,
      kept: true,
    })),
    concepts: [{ key: "new:ARP", label: "ARP", kind: "new" }],
  };
}

describe("exam import confirmation screen", () => {
  it("pins the import texts to the approved inventory", () => {
    const entry = INVENTORY.find((s) => s.id === "em-import");
    expect(entry?.text.sort()).toEqual([...TEXT_EM_IMPORT].sort());
  });

  it("renders a question that is an image tag with an onerror attribute as text only", () => {
    const hostile = '<img src="x" onerror="alert(1)">';
    const props: ExamImportConfirmProps = {
      kind: "ready",
      title: "t",
      questions: [
        {
          position: 0,
          question: hostile,
          choices: [hostile],
          answer: hostile,
          picked: hostile,
          correct: true,
          kept: true,
        },
      ],
      concepts: [],
    };
    const el = renderExamImportConfirm(props, handlers());
    expect(el.querySelector("img")).toBeNull();
    expect(el.textContent).toContain(hostile);
  });

  it("shows a right or wrong mark and an untick control per question", () => {
    const el = renderExamImportConfirm(readyProps(), handlers());
    expect(el.textContent).toContain(EXAM_MODE_TEXT.importRight);
    expect(el.textContent).toContain(EXAM_MODE_TEXT.importWrong);
    expect(el.querySelectorAll("input[type=checkbox]")).toHaveLength(2);
  });

  it("marks a question with no answer Unknown, with neither Right nor Wrong", () => {
    const props: ExamImportConfirmProps = {
      kind: "ready",
      title: "t",
      questions: [
        {
          position: 0,
          question: "What is ARP?",
          choices: ["x", "y"],
          answer: "",
          picked: "",
          correct: false,
          kept: true,
        },
      ],
      concepts: [],
    };
    const el = renderExamImportConfirm(props, handlers());
    const mark = el.querySelector(".em-import-unknown");
    expect(mark?.textContent).toBe(EXAM_MODE_TEXT.importUnknown);
    expect(el.textContent).not.toContain(EXAM_MODE_TEXT.importRight);
    expect(el.textContent).not.toContain(EXAM_MODE_TEXT.importWrong);
  });

  it("shows the picked answer in the question row when there is one", () => {
    const props: ExamImportConfirmProps = {
      kind: "ready",
      title: "t",
      questions: [
        {
          position: 0,
          question: "What is TCP?",
          choices: ["A protocol", "A cable"],
          answer: "A protocol",
          picked: "A cable",
          correct: false,
          kept: true,
        },
      ],
      concepts: [],
    };
    const el = renderExamImportConfirm(props, handlers());
    const picked = el.querySelectorAll(".em-import-picked");
    expect(picked).toHaveLength(1);
    expect(picked[0]?.textContent).toBe("A cable");
  });

  it("marks a question with no picked answer Unsure, never Right", () => {
    const props: ExamImportConfirmProps = {
      kind: "ready",
      title: "t",
      questions: [
        {
          position: 0,
          question: "What is TCP?",
          choices: ["A protocol", "A cable"],
          answer: "A protocol",
          picked: "",
          correct: true,
          kept: true,
        },
      ],
      concepts: [],
    };
    const el = renderExamImportConfirm(props, handlers());
    expect(el.querySelector(".em-import-unsure")?.textContent).toBe(EXAM_MODE_TEXT.importUnsure);
    expect(el.querySelector(".em-import-right")).toBeNull();
    expect(el.querySelector(".em-import-picked")).toBeNull();
    expect(el.textContent).not.toContain(EXAM_MODE_TEXT.importRight);
  });

  it("lists the new concepts as text with no untick control", () => {
    const el = renderExamImportConfirm(readyProps(), handlers());
    const concept = el.querySelector(".em-import-concept");
    expect(concept?.textContent).toBe("ARP");
    expect(concept?.querySelector("input")).toBeNull();
  });

  it("offers a file chooser in the choose view", () => {
    const el = renderExamImportConfirm({ kind: "choose" }, handlers());
    expect(el.querySelector("input[type=file]")).not.toBeNull();
  });
});

describe("exam import wiring", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const READY_REPLY = {
    status: 200,
    body: { ticket: 7, status: "ready", preview: READY_PREVIEW },
  };

  /** Wiring over a fake send: start returns ticket 7; by default the preview is ready at once. */
  function setup(
    previewReply: () => unknown = () => READY_REPLY,
    confirmReply: () => unknown = () => ({ session_id: 9 }),
    proposalsReply: () => unknown = () => [],
  ) {
    const state: PanelState = {
      session: null,
      status: { kind: "idle" },
    };
    const send = vi.fn(async (message: { type: string }) => {
      if (message.type === "panel:examMode:importStart") return { ticket: 7 };
      if (message.type === "panel:examMode:importPreview") return previewReply();
      if (message.type === "panel:examMode:importConfirm") return confirmReply();
      if (message.type === "panel:examMode:proposals") return proposalsReply();
      return { session_id: 9 };
    });
    const draw = vi.fn();
    const wiring = examModeWiring({ state, send, sendMessage: vi.fn(), draw });
    return { state, send, wiring };
  }

  it("does not confirm when the preview loads, nor on Cancel", async () => {
    const { state, send, wiring } = setup();
    const file = new File(["What is TCP?"], "exam.txt", { type: "text/plain" });
    wiring.handlers.examModeImport?.onFile(file);
    await vi.advanceTimersByTimeAsync(1000);
    expect(state.examScreen).toMatchObject({
      kind: "em-import",
      view: { kind: "ready" },
    });
    expect(send.mock.calls.map(([m]) => m.type)).not.toContain(
      "panel:examMode:importConfirm",
    );
    wiring.handlers.examModeImport?.onCancel();
    expect(state.examScreen).toBeNull();
    expect(send.mock.calls.map(([m]) => m.type)).not.toContain(
      "panel:examMode:importConfirm",
    );
  });

  it("keeps the ticket and the ready view when Confirm fails, with an error line", async () => {
    const { state, send, wiring } = setup(
      () => READY_REPLY,
      () => {
        throw new Error("503");
      },
    );
    wiring.handlers.examModeImport?.onFile(
      new File(["What is TCP?"], "exam.txt", { type: "text/plain" }),
    );
    await vi.advanceTimersByTimeAsync(1000);
    wiring.handlers.examModeImport?.onConfirm();
    await vi.advanceTimersByTimeAsync(0);
    expect(state.examScreen).toMatchObject({
      kind: "em-import",
      view: { kind: "ready", error: EXAM_MODE_TEXT.importFailed },
    });
    wiring.handlers.examModeImport?.onConfirm();
    await vi.advanceTimersByTimeAsync(0);
    const confirms = send.mock.calls.filter(([m]) => m.type === "panel:examMode:importConfirm");
    expect(confirms).toHaveLength(2);
    expect(confirms[1][0]).toMatchObject({ ticket: 7 });
  });

  it("shows the end-exam-mode text and keeps the preview when Confirm is refused with 409", async () => {
    const { state, wiring } = setup(
      () => READY_REPLY,
      () => {
        throw new CoreHttpError(409, "exam_mode_on");
      },
    );
    wiring.handlers.examModeImport?.onFile(
      new File(["What is TCP?"], "exam.txt", { type: "text/plain" }),
    );
    await vi.advanceTimersByTimeAsync(1000);
    wiring.handlers.examModeImport?.onConfirm();
    await vi.advanceTimersByTimeAsync(0);
    expect(state.examScreen).toMatchObject({
      kind: "em-import",
      view: { kind: "ready", error: EXAM_MODE_TEXT.importEndExamFirst },
    });
    expect(state.examScreen.view.error).not.toBe(EXAM_MODE_TEXT.importFailed);
  });

  it("after a successful Confirm shows the proposals screen of the imported session", async () => {
    const { state, send, wiring } = setup();
    wiring.handlers.examModeImport?.onFile(
      new File(["What is TCP?"], "exam.txt", { type: "text/plain" }),
    );
    await vi.advanceTimersByTimeAsync(1000);
    wiring.handlers.examModeImport?.onConfirm();
    await vi.advanceTimersByTimeAsync(0);
    expect(send.mock.calls.map(([m]) => m.type)).toContain("panel:examMode:proposals");
    expect(state.examScreen).toMatchObject({ kind: "em-proposals", rows: [] });
  });

  it("sends the kept positions on Confirm only", async () => {
    const { send, wiring } = setup();
    wiring.handlers.examModeImport?.onFile(
      new File(["What is TCP?"], "exam.txt", { type: "text/plain" }),
    );
    await vi.advanceTimersByTimeAsync(1000);
    wiring.handlers.examModeImport?.onKeep(1);
    wiring.handlers.examModeImport?.onConfirm();
    await vi.advanceTimersByTimeAsync(0);
    expect(send).toHaveBeenCalledWith({
      type: "panel:examMode:importConfirm",
      ticket: 7,
      positions: [0],
    });
  });

  it("keeps polling while the preview is pending (202), then shows the ready preview", async () => {
    let polls = 0;
    const { state, send, wiring } = setup(() => {
      polls += 1;
      return polls < 3 ? { status: 202 } : READY_REPLY;
    });
    wiring.handlers.examModeImport?.onFile(
      new File(["What is TCP?"], "exam.txt", { type: "text/plain" }),
    );
    await vi.advanceTimersByTimeAsync(3000);
    expect(send.mock.calls.filter(([m]) => m.type === "panel:examMode:importPreview")).toHaveLength(3);
    expect(state.examScreen).toMatchObject({
      kind: "em-import",
      view: { kind: "ready" },
    });
  });

  it("reports the import failed after 60 pending polls and stops polling", async () => {
    let polls = 0;
    const { state, wiring } = setup(() => {
      polls += 1;
      return { status: 202 };
    });
    wiring.handlers.examModeImport?.onFile(
      new File(["What is TCP?"], "exam.txt", { type: "text/plain" }),
    );
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(polls).toBe(60);
    expect(state.examScreen).toMatchObject({
      kind: "em-import",
      view: { kind: "error", message: EXAM_MODE_TEXT.importFailed },
    });
  });

  it("drops a start that resolves after the import was reopened, and never polls it", async () => {
    let resolveStart: (reply: { ticket: number }) => void = () => undefined;
    const state: PanelState = {
      session: null,
      status: { kind: "idle" },
    };
    const send = vi.fn(async (message: { type: string }) => {
      if (message.type === "panel:examMode:importStart") {
        return new Promise<{ ticket: number }>((resolve) => {
          resolveStart = resolve;
        });
      }
      if (message.type === "panel:examMode:importPreview") return READY_REPLY;
      return { session_id: 9 };
    });
    const wiring = examModeWiring({ state, send, sendMessage: vi.fn(), draw: vi.fn() });
    wiring.handlers.examModeImport?.onFile(
      new File(["What is TCP?"], "exam.txt", { type: "text/plain" }),
    );
    await vi.advanceTimersByTimeAsync(0);
    wiring.openImport();
    resolveStart({ ticket: 7 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(state.examScreen).toMatchObject({ kind: "em-import", view: { kind: "choose" } });
    expect(send.mock.calls.map(([m]) => m.type)).not.toContain("panel:examMode:importPreview");
  });

  it("refuses a wrong type and sends nothing", async () => {
    const { state, send, wiring } = setup();
    wiring.handlers.examModeImport?.onFile(
      new File(["x"], "scan.png", { type: "image/png" }),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(state.examScreen).toMatchObject({
      kind: "em-import",
      view: { kind: "error", message: EXAM_MODE_TEXT.importTypeError },
    });
    expect(send).not.toHaveBeenCalled();
  });

  it("refuses a file over the cap and sends nothing", async () => {
    const { state, send, wiring } = setup();
    const big = new File(
      [new Uint8Array(IMPORT_FILE_MAX_BYTES + 1)],
      "big.txt",
      { type: "text/plain" },
    );
    wiring.handlers.examModeImport?.onFile(big);
    await vi.advanceTimersByTimeAsync(0);
    expect(state.examScreen).toMatchObject({
      kind: "em-import",
      view: { kind: "error", message: EXAM_MODE_TEXT.importSizeError },
    });
    expect(send).not.toHaveBeenCalled();
  });
});

describe("exam import entry on the exam-mode panel", () => {
  it("draws the Import exam control on track detail while exam mode is off", () => {
    const root = document.createElement("main");
    document.body.append(root);
    onTestFinished(() => root.remove());
    const state: PanelState = {
      session: { baseUrl: "http://localhost:8000", token: "t" },
      status: { kind: "idle" },
      tab: "tracks",
      trackScreen: { kind: "detail", trackId: 1 },
    };
    const draw = (): void => renderPanel(root, state, panel);
    const wiring = examModeWiring({
      state,
      send: vi.fn(async () => undefined),
      sendMessage: vi.fn(),
      draw,
    });
    const api = { runtime: { sendMessage: vi.fn() } } as unknown as PanelChromeLike;
    const panel: PanelHandlers = buildPanelHandlers({
      api,
      state,
      tokens: {} as unknown as TokenStore,
      draw,
      send: <T>(message: PanelMessage) => panelSend<T>(api, message),
      examMode: wiring,
    });
    draw();
    expect(root.querySelector(".em-import-open")).not.toBeNull();
    expect(root.querySelector(".em-switch-effect")).toBeNull();
  });

  it("hides the Import exam control while exam mode is on", () => {
    const root = document.createElement("main");
    document.body.append(root);
    onTestFinished(() => root.remove());
    const state: PanelState = {
      session: { baseUrl: "http://localhost:8000", token: "t" },
      status: { kind: "idle" },
      tab: "scan",
      examMode: true,
    };
    const draw = (): void => renderPanel(root, state, panel);
    const wiring = examModeWiring({
      state,
      send: vi.fn(async () => undefined),
      sendMessage: vi.fn(),
      draw,
    });
    const api = { runtime: { sendMessage: vi.fn() } } as unknown as PanelChromeLike;
    const panel: PanelHandlers = buildPanelHandlers({
      api,
      state,
      tokens: {} as unknown as TokenStore,
      draw,
      send: <T>(message: PanelMessage) => panelSend<T>(api, message),
      examMode: wiring,
    });
    draw();
    expect(root.querySelector(".em-import-open")).toBeNull();
    expect(root.querySelector(".em-switch-effect")).not.toBeNull();
  });

  it("opens the choose view from the Import exam control while exam mode is off", async () => {
    const root = document.createElement("main");
    document.body.append(root);
    onTestFinished(() => root.remove());
    const state: PanelState = {
      session: { baseUrl: "http://localhost:8000", token: "t" },
      status: { kind: "idle" },
      tab: "scan",
      examMode: false,
    };
    const draw = (): void => renderPanel(root, state, panel);
    const wiring = examModeWiring({
      state,
      send: vi.fn(async () => undefined),
      sendMessage: vi.fn(),
      draw,
    });
    // The real handlers from buildPanelHandlers, so the control's wiring is what is under test.
    const api = { runtime: { sendMessage: vi.fn() } } as unknown as PanelChromeLike;
    const panel: PanelHandlers = buildPanelHandlers({
      api,
      state,
      tokens: {} as unknown as TokenStore,
      draw,
      send: <T>(message: PanelMessage) => panelSend<T>(api, message),
      examMode: wiring,
    });
    draw();
    root.querySelector<HTMLButtonElement>(".em-import-open")?.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(state.examScreen).toMatchObject({ kind: "em-import", view: { kind: "choose" } });
    expect(root.querySelector(".settings-tab input[type=file]")).not.toBeNull();
  });
});
