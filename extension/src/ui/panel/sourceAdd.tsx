import type { JSX } from "preact";
import { useRef } from "preact/hooks";
import { mountPreact } from "../jsx/mount";
import "../jsx/webAwesomeTags";
import { TEXT_SOURCE_ADD } from "../strings";

const [TITLE, PASTE, CHOOSE_FILE, USE_PAGE, USE_COURSE, SUBMIT, CANCEL, READING, FAILED, NOT_TEACHING] = TEXT_SOURCE_ADD;

/** Where the add-source screen stands: idle, reading the chosen source, or a read that failed or found no teaching content. */
type SourceAddStatus = "idle" | "reading" | "failed" | "not-teaching";

/** Props of the add-source screen. */
interface SourceAddProps {
  status: SourceAddStatus;
  /** Why the last Use current page was refused, shown under the failed line; unset when no pick was refused. */
  reason?: string | undefined;
  /** The paste box text; unset means the box is closed. */
  draft?: string | undefined;
}

/** Actions of the add-source screen; each runs only on a click, except onDraftInput. */
export interface SourceAddHandlers {
  /** Opens the paste box, keeping any text it already holds. */
  onPasteText: () => void;
  onChooseFile: () => void;
  onUsePage: () => void;
  onUseCourse: () => void;
  /** Stores each typed change of the paste box; does not redraw. */
  onDraftInput: (text: string) => void;
  /** Submits the pasted text; never called with empty or blank text. */
  onAddSource: (text: string) => void;
  onCancel: () => void;
}

interface SourceAddScreenProps {
  readonly props: SourceAddProps;
  readonly handlers: SourceAddHandlers;
}

/** Add-source screen body: the four source options, the paste box once Paste text is chosen, the status line for the read, and Add source and Cancel. */
function SourceAdd({ props, handlers }: SourceAddScreenProps): JSX.Element {
  const reading = props.status === "reading";
  const draft = props.draft;
  // Typed text does not redraw, so Add source reads the box's live value rather than the drawn draft.
  const boxRef = useRef<HTMLTextAreaElement>(null);
  return (
    <section class="source-add">
      <h2>{TITLE}</h2>
      <wa-button class="btn paste-text" type="button" onClick={() => handlers.onPasteText()}>
        {PASTE}
      </wa-button>
      <wa-button class="btn choose-file" type="button" onClick={() => handlers.onChooseFile()}>
        {CHOOSE_FILE}
      </wa-button>
      <wa-button class="btn use-page" type="button" onClick={() => handlers.onUsePage()}>
        {USE_PAGE}
      </wa-button>
      <wa-button class="btn use-course" type="button" onClick={() => handlers.onUseCourse()}>
        {USE_COURSE}
      </wa-button>
      {draft !== undefined && (
        <textarea
          ref={boxRef}
          class="paste-text-input"
          aria-label={PASTE}
          // Uncontrolled: Preact re-applies a value prop on re-render, which would wipe typed text.
          defaultValue={draft}
          onInput={(event) => handlers.onDraftInput(event.currentTarget.value)}
        />
      )}
      {reading && <p class="status">{READING}</p>}
      {props.status === "failed" && <p class="status error">{FAILED}</p>}
      {props.status === "failed" && props.reason !== undefined && <p class="status reason">{props.reason}</p>}
      {props.status === "not-teaching" && <p class="status">{NOT_TEACHING}</p>}
      <wa-button class="btn primary add-source" type="button" onClick={() => {
          const text = boxRef.current?.value ?? "";
          if (text.trim() !== "") handlers.onAddSource(text);
        }}>
        {SUBMIT}
      </wa-button>
      <wa-button class="btn cancel" type="button" onClick={() => handlers.onCancel()}>
        {CANCEL}
      </wa-button>
    </section>
  );
}

/**
 * Add-source screen: the four ways to give a source (Paste text, Choose file, Use current page,
 * Use a course), the Add source submit and Cancel. While a read runs the screen shows "Reading the
 * source..." and every control stays enabled; a second submit is ignored. A failed read shows "Could not read this source.", and a
 * source with no teaching content shows "Nothing here looks like teaching content.".
 */
export function renderSourceAdd(props: SourceAddProps, handlers: SourceAddHandlers): HTMLElement {
  return mountPreact(SourceAdd, { props, handlers });
}
