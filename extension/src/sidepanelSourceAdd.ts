import type { PageRefusal, PanelMessage } from "./messages";
import type { PanelHandlers } from "./types";
import type { PanelState, TrackScreen } from "./sidepanelState";
import type { TrackTreeInput, TrackTreePath } from "./trackTree";
import { buildTree, removeNode, selectedConceptIds } from "./trackTree";
import { loadTrackSources } from "./trackSources";
import type { PickedTextFile } from "./sourcePickers";
import { SOURCE_READ_MAX_CHARS } from "./coreClientSourceRead";
import { SOURCE_ADD_NO_GOAL } from "./ui/strings";
import { userMessage } from "./ui/userMessage";
import { failureMessage, refusalText } from "./ui/failureMessages";
import { CoreHttpError } from "./coreClientErrors";

/** A picked source before its confirm screen: the text, where it came from, the file name or page address, and the secret parts left out. */
interface PickedSource {
  text: string;
  sourceKind: "file" | "page";
  label: string;
  leftOut?: number;
}

/** The panel:pagePick reply: the page text with its secret-part count, or the refusal the page gave. */
type PagePickReply = { url: string; text: string; secretBlocks: number } | { refusal: PageRefusal };

/** A page pick the background refused; its message is the refusal copy shown on the add-source screen. */
class PageRefusedError extends Error {
  constructor(readonly refusal: PageRefusal) {
    super(refusalText(refusal));
  }
}

/** Longest source label sent: NAME_LIMIT of the core goals route module. */
const SOURCE_LABEL_LIMIT = 200;

/**
 * Fixed user copy for a failed source read. A core refusal with a failure code maps through the failure
 * table; any other error maps through userMessage. Never returns the error's own message.
 */
function readFailureReason(err: unknown): string {
  if (err instanceof CoreHttpError && err.code !== undefined) return failureMessage(err.code).message;
  return userMessage(err);
}

/**
 * The default source read: sends panel:readTrackSource, and the core route reads the source; the body is cut
 * to SOURCE_READ_MAX_CHARS there.
 */
export function defaultReadSource(
  send: <T>(message: PanelMessage) => Promise<T>,
): (trackId: number, body: string) => Promise<readonly TrackTreeInput[]> {
  return (trackId: number, body: string) =>
    send<readonly TrackTreeInput[]>({
      type: "panel:readTrackSource",
      trackId,
      body: body.slice(0, SOURCE_READ_MAX_CHARS),
    });
}

/** What the add-source handlers need from the panel: its state, message sender, redraw and the back step to the detail. */
interface SourceAddDeps {
  state: PanelState;
  send: <T>(message: PanelMessage) => Promise<T>;
  draw: () => void;
  backToDetail: () => void;
  /** Reads a pasted source's concepts for one track; the default is defaultReadSource. */
  readSource: (trackId: number, body: string) => Promise<readonly TrackTreeInput[]>;
  /** Opens the browser file chooser for one text file. */
  pickFile: () => Promise<PickedTextFile | null>;
}

/**
 * Add-source and confirm handlers: pick or paste a source, read it into a concept tree, then add it to the
 * track. Each handler changes the panel state, then redraws.
 */
export function sourceAddHandlers(
  deps: SourceAddDeps,
): Pick<PanelHandlers, "sourceAdd" | "sourceConfirm"> {
  const { state, send, draw, backToDetail, readSource, pickFile } = deps;
  // A file or page pick in flight: a second click on Choose file or Use current page does nothing.
  let pickRunning = false;

  /**
   * Add-source submit: reads the pasted text into a concept tree and shows the confirm screen. Nothing is
   * sent to the track here. A track with no goal has no route to send to: it is the empty-state decision,
   * so the screen shows its failed line and sends nothing. A failed read shows the confirm screen's failed line.
   */
  async function openSourceConfirm(
    text: string,
    sourceKind: PickedSource["sourceKind"] | "text" = "text",
    label?: string,
    leftOut?: number,
  ): Promise<void> {
    const screen = state.trackScreen;
    if (screen == null || screen.kind !== "source-add") return;
    // A read already in flight: a second submit reads nothing.
    if (state.sourceAddStatus === "reading") return;
    const { trackId } = screen;
    if (state.trackGoalIds?.[trackId] === undefined) {
      // A new submit drops the refusal an earlier Use current page left, and shows the no-goal reason instead.
      state.trackScreen = { kind: "source-add", trackId, reason: SOURCE_ADD_NO_GOAL };
      state.sourceAddStatus = "failed";
      state.lastJob = { kind: "quiz-source", outcome: "failed" };
      draw();
      return;
    }
    state.sourceAddStatus = "reading";
    draw();
    let tree: ReturnType<typeof buildTree> = [];
    let failed = false;
    let reason: string | undefined;
    try {
      tree = buildTree(await readSource(trackId, text));
    } catch (err) {
      failed = true;
      reason = readFailureReason(err);
      state.lastJob = { kind: "quiz-source", outcome: "failed" };
    }
    // Left during the read: do not force the confirm screen over the one the user opened.
    if (state.trackScreen !== screen) return;
    state.sourceAddStatus = undefined;
    // A successful read ends the add-source screen: its paste box closes. A failed read keeps the box and its text.
    if (!failed) state.sourceAddDraft = undefined;
    state.trackScreen = {
      kind: "source-confirm",
      trackId,
      text,
      tree,
      failed,
      sourceKind,
      label,
      reason,
      leftOut,
    };
    draw();
  }

  /**
   * Runs one pick (file chooser or page read) from the add-source screen, then opens the confirm screen with
   * its text. A new pick first clears the refusal the last one left on the screen. A cancelled pick changes
   * nothing. A rejected pick shows the failed line, with the refusal copy when the page refused, and sends nothing.
   */
  async function pickAndOpen(pick: () => Promise<PickedSource | null>): Promise<void> {
    const previous = state.trackScreen;
    if (previous == null || previous.kind !== "source-add") return;
    if (pickRunning || state.sourceAddStatus === "reading") return;
    const screen: TrackScreen = { kind: "source-add", trackId: previous.trackId };
    state.trackScreen = screen;
    draw();
    pickRunning = true;
    let picked: PickedSource | null;
    try {
      picked = await pick();
    } catch (err) {
      pickRunning = false;
      // Left during the pick: do not show the failed line on the screen the user left.
      if (state.trackScreen === screen) {
        state.sourceAddStatus = "failed";
        state.trackScreen = {
          kind: "source-add",
          trackId: screen.trackId,
          reason: err instanceof PageRefusedError ? refusalText(err.refusal) : undefined,
        };
        draw();
      }
      return;
    }
    pickRunning = false;
    if (picked === null) return;
    // Left during the pick: do not force the confirm screen over the one the user opened.
    if (state.trackScreen !== screen) return;
    await openSourceConfirm(picked.text, picked.sourceKind, picked.label, picked.leftOut);
  }

  /** Choose file: the browser chooser picks one text file; its name labels the source. */
  function chooseFile(): Promise<void> {
    // The chooser opens from the click: no await runs before the pick starts.
    return pickAndOpen(async () => {
      const file = await pickFile();
      if (file === null) return null;
      return { text: file.text, sourceKind: "file", label: file.name };
    });
  }

  /**
   * Use current page: the page text comes from a background page read through panel:pagePick, not a core
   * route; its host and path label the source. A refused page throws PageRefusedError: no confirm screen, no send.
   * The secret parts the read left out are counted on the confirm screen.
   */
  function usePage(): Promise<void> {
    return pickAndOpen(async () => {
      const page = await send<PagePickReply>({ type: "panel:pagePick" });
      if ("refusal" in page) throw new PageRefusedError(page.refusal);
      if (page.text.trim() === "") throw new Error("page has no text");
      const url = new URL(page.url);
      return {
        text: page.text,
        sourceKind: "page",
        label: `${url.host}${url.pathname}`,
        leftOut: page.secretBlocks,
      };
    });
  }

  /** Remove on the confirm screen: drops one area, topic or concept from the tree; sends nothing. */
  function removeFromConfirm(path: TrackTreePath): void {
    const screen = state.trackScreen;
    if (screen == null || screen.kind !== "source-confirm") return;
    state.trackScreen = { ...screen, tree: removeNode(screen.tree, path) };
    draw();
  }

  /** Cancel on the confirm screen: back to the add-source screen with nothing sent. */
  function cancelConfirm(): void {
    const screen = state.trackScreen;
    if (screen == null || screen.kind !== "source-confirm") return;
    state.trackScreen = { kind: "source-add", trackId: screen.trackId };
    draw();
  }

  /**
   * Add to track on the confirm screen: the only place that sends panel:addGoalSource, with the concept ids
   * left in the tree. The kind is the source's kind (text, file or page); the label is the first non-empty line
   * for pasted text, else the file name or page address, cut to the core NAME_LIMIT. A refused send keeps
   * the confirm screen open with the failed line; on success the sources reload and the detail is shown again.
   */
  async function addSourceFromConfirm(): Promise<void> {
    const screen = state.trackScreen;
    if (screen == null || screen.kind !== "source-confirm") return;
    // A send already in flight: a second click sends nothing, so a double click adds one source.
    if (state.sourceAddStatus === "reading") return;
    const { trackId, text } = screen;
    const goalId = state.trackGoalIds?.[trackId];
    const conceptIds = selectedConceptIds(screen.tree);
    if (goalId === undefined) return;
    const firstLine =
      text.split("\n").find((line) => line.trim() !== "")?.trim() ?? "";
    const kind = screen.sourceKind ?? "text";
    // Pasted text is labelled by its first line; a file or page is labelled by its name or address.
    const rawLabel = kind === "text" ? firstLine : (screen.label ?? "");
    state.sourceAddStatus = "reading";
    // A new job replaces the last one's Done or Failed: the jobs line shows only the add in flight.
    state.lastJob = null;
    draw();
    try {
      await send({
        type: "panel:addGoalSource",
        trackId,
        goalId,
        input: {
          kind,
          // The core counts characters, not UTF-16 units: slicing by code point keeps a surrogate pair whole.
          label: Array.from(rawLabel).slice(0, SOURCE_LABEL_LIMIT).join(""),
          body: text,
          // An empty tree sends no concept_ids key: the core then routes the source without concepts.
          ...(conceptIds.length > 0 ? { concept_ids: [...conceptIds] } : {}),
        },
      });
    } catch {
      // The add failed whatever screen is open: the jobs line shows it on every tab.
      state.lastJob = { kind: "quiz-source", outcome: "failed" };
      // Clears the in-flight status on every path, so Add to track is never stuck on "reading".
      state.sourceAddStatus = undefined;
      // The failure shows on the confirm screen open now, if it is still this track's: the user may have
      // pressed Remove or left during the send, and then the screen the send started from is gone.
      const current = state.trackScreen;
      if (current?.kind === "source-confirm" && current.trackId === trackId) {
        state.trackScreen = { ...current, addFailed: true };
      }
      draw();
      return;
    }
    // The add ended ok: the jobs line shows it as done on every tab, even when the user left the screen.
    state.lastJob = { kind: "quiz-source", outcome: "done" };
    // Left during the send: the close already cleared the status, and the sources reload on next open.
    if (state.trackScreen !== screen) return;
    // Status stays "reading" through the reload, so a second submit cannot add a duplicate source.
    await loadTrackSources(state, send, draw, trackId);
    // Left during the reload: do not force the detail screen over the one the user opened.
    if (state.trackScreen !== screen) return;
    backToDetail();
  }

  return {
    sourceAdd: {
      // Paste text reveals the box.
      onPasteText: () => {
        state.sourceAddDraft ??= "";
        draw();
      },
      onChooseFile: () => {
        void chooseFile();
      },
      onUsePage: () => {
        void usePage();
      },
      onDraftInput: (text) => {
        state.sourceAddDraft = text;
      },
      onAddSource: (text) => {
        void openSourceConfirm(text);
      },
      onCancel: backToDetail,
    },
    sourceConfirm: {
      onRemove: removeFromConfirm,
      onAddToTrack: () => {
        void addSourceFromConfirm();
      },
      onCancel: cancelConfirm,
    },
  };
}
