import type { ComponentChild } from "preact";
import { FocusConfirm, isFocusOn } from "./ui/card/focus";

/** What the focus control needs from the card host: shared state as getters, screen changes as callbacks. */
export interface FocusDeps {
  isDisposed(): boolean;
  hasCard(): boolean;
  getPinNewCount(): number | null;
  getServerDown(): boolean;
  draw(card: ComponentChild): void;
  showMain(): void;
  /** Page facts the pin bar shows; the same shape as the host's PageInfo, kept local to avoid an import cycle. */
  onPageInfo?(info: { newCount: number | null; focusOn: boolean; serverDown: boolean }): void;
  onFocusWrite?(endsAt: number | null): void;
  onUndoable?(undo: (() => void) | null): void;
}

/** The focus mode state of the card host and the actions on it. */
export interface FocusControl {
  /** End time of focus mode (epoch ms), null when focus is off. */
  focusEnds(): number | null;
  /** Takes a focus mode end time, then reports the page facts and rearms the expiry timer. */
  setFocusEnds(endsAt: number | null): void;
  /** Tells the pin the page facts it shows; called after each scan, focus change and server-down change. */
  reportPage(): void;
  /** Shows the focus confirm card. */
  showFocus(): void;
  /** Clears the expiry timer; called on dispose. */
  dispose(): void;
}

/**
 * Owns the focus mode end time, its expiry timer and the focus confirm card with its undo. The page facts
 * (new count, server down) stay with their owners and reach the report through getters.
 */
export function createFocus(deps: FocusDeps, initialEnds: number | null): FocusControl {
  /** End time of focus mode (epoch ms), null when focus is off. Starts from the stored value. */
  let focusEnds = initialEnds;
  /** Wakes the report when focus mode ends, so the pin stops saying focus is on without a scan. */
  let focusExpiry: ReturnType<typeof setTimeout> | undefined;

  const reportPage = (): void => {
    clearTimeout(focusExpiry);
    focusExpiry = undefined;
    if (deps.isDisposed()) return;
    deps.onPageInfo?.({ newCount: deps.getPinNewCount(), focusOn: isFocusOn(focusEnds, Date.now), serverDown: deps.getServerDown() });
    if (focusEnds !== null && focusEnds > Date.now()) {
      focusExpiry = setTimeout(reportPage, focusEnds - Date.now());
    }
  };

  const showFocus = (): void => {
    deps.draw(
      <FocusConfirm
        endsAt={focusEnds}
        clock={Date.now}
        actions={{
          onTurnOn: (endsAt) => {
            const before = focusEnds;
            focusEnds = endsAt;
            deps.onFocusWrite?.(endsAt);
            reportPage();
            // Turning focus on can be undone from the pin's Undo button.
            deps.onUndoable?.(() => {
              focusEnds = before;
              deps.onFocusWrite?.(before);
              reportPage();
              deps.onUndoable?.(null);
              if (deps.hasCard()) deps.showMain();
            });
            deps.showMain();
          },
          onTurnOff: () => {
            focusEnds = null;
            deps.onFocusWrite?.(null);
            reportPage();
            deps.onUndoable?.(null);
            deps.showMain();
          },
          onCancel: () => deps.showMain(),
        }}
      />,
    );
  };

  return {
    focusEnds: () => focusEnds,
    setFocusEnds(endsAt: number | null): void {
      focusEnds = endsAt;
      reportPage();
    },
    reportPage,
    showFocus,
    dispose(): void {
      clearTimeout(focusExpiry);
      focusExpiry = undefined;
    },
  };
}
