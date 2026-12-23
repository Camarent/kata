/**
 * Page changed prompt: the floating card shown after the page changed in the DOM.
 * Its action rescans the page; Back dismisses the prompt. Text comes from the
 * approved strings so the card reads the same as the inventory.
 */
import { render } from "preact";
import type { JSX } from "preact";
import { TEXT_PAGE_CHANGED } from "../strings";
import { OWN_ELEMENT_ATTR } from "../../scanner";

/** Callbacks of the prompt: `onAction` rescans the page, `onBack` closes the prompt. */
export interface PageChangedActions {
  onAction(): void;
  onBack(): void;
}

const [TITLE, , BODY, , , ACTION_LABEL, BACK_LABEL] = TEXT_PAGE_CHANGED;

/** The page changed card as a Preact component. */
export function PageChanged({ actions }: { actions: PageChangedActions }): JSX.Element {
  return (
    <div class="card page-changed">
      <header>
        <h2>{TITLE}</h2>
        <button type="button" class="x" aria-label={BACK_LABEL} title={BACK_LABEL} onClick={() => actions.onBack()}>
          ×
        </button>
      </header>
      <p>{BODY}</p>
      <button type="button" class="btn primary page-changed-action" onClick={() => actions.onAction()}>
        {ACTION_LABEL}
      </button>
    </div>
  );
}

/**
 * Mounts the prompt into a fixed bottom-right box appended to doc's body (the harness page shows it
 * there) and returns the card element.
 */
export function renderPageChanged(doc: Document, actions: PageChangedActions): HTMLElement {
  const box = doc.createElement("div");
  box.setAttribute(OWN_ELEMENT_ATTR, "");
  box.style.cssText = "position: fixed; right: 20px; bottom: 20px;";
  doc.body.append(box);
  render(<PageChanged actions={actions} />, box);
  return box.firstElementChild as HTMLElement;
}
