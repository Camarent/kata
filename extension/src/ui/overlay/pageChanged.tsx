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

/**
 * Copy for a count of changed parts waiting for a yes. Kept outside the approved inventory, which
 * stays the copy of the prompt without a count.
 */
const CHANGED_PARTS_COPY = {
  title: "Page changed",
  body: (n: number): string =>
    n === 1 ? "1 part of this page changed. Scan it?" : `${n} parts of this page changed. Scan them?`,
  action: "Scan changed parts",
};

/** The page changed card as a Preact component; `count` is the number of changed parts waiting. */
export function PageChanged({ actions, count }: { actions: PageChangedActions; count?: number }): JSX.Element {
  const counted = count === undefined ? null : CHANGED_PARTS_COPY;
  return (
    <div class="card page-changed">
      <header>
        <h2>{counted === null ? TITLE : counted.title}</h2>
        <button type="button" class="x" aria-label={BACK_LABEL} title={BACK_LABEL} onClick={() => actions.onBack()}>
          ×
        </button>
      </header>
      <p>{counted === null || count === undefined ? BODY : counted.body(count)}</p>
      <button type="button" class="btn primary page-changed-action" onClick={() => actions.onAction()}>
        {counted === null ? ACTION_LABEL : counted.action}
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
