import type { HTMLAttributes, JSX } from "preact";
import type { PanelTab } from "../../types";
import { SCAN_RESULTS_TEXT } from "../strings";

// Web Awesome tab elements are custom elements: Preact types them here, the library itself is loaded by ui/jsx/webAwesome.
declare module "preact" {
  namespace JSX {
    interface IntrinsicElements {
      "wa-tab-group": HTMLAttributes<HTMLElement>;
      "wa-tab": HTMLAttributes<HTMLElement> & { active?: boolean };
    }
  }
}

/** Tabs in bar order, with the label each shows (labels come from the Scan results inventory text). */
const TABS: ReadonlyArray<readonly [PanelTab, string]> = [
  ["scan", SCAN_RESULTS_TEXT.scan],
  ["review", SCAN_RESULTS_TEXT.review],
  ["courses", SCAN_RESULTS_TEXT.courses],
  ["tracks", SCAN_RESULTS_TEXT.tracks],
  ["settings", SCAN_RESULTS_TEXT.settings],
];

type TabBarProps = {
  readonly current: PanelTab;
  readonly onTab: (tab: PanelTab) => void | Promise<void>;
};

/** Tab bar: one wa-tab per tab; the current one carries aria-current. Enter and Space open a tab, as a button did. */
export function TabBar({ current, onTab }: TabBarProps): JSX.Element {
  return (
    <nav class="tabs">
      <wa-tab-group>
        {TABS.map(([tab, label]) => (
          <wa-tab
            key={tab}
            class={`tab tab-${tab}`}
            active={tab === current}
            // wa-tab-group draws its selection from the active flag, and a remount starts on the first tab: set both per render.
            aria-selected={tab === current ? "true" : "false"}
            aria-current={tab === current ? "page" : undefined}
            onClick={() => void onTab(tab)}
            onKeyDown={(event) => {
              // wa-tab-group only moves its active tab on Enter or Space; it fires no click, so open the tab here.
              if (event.key === "Enter" || event.key === " ") void onTab(tab);
            }}
          >
            {label}
          </wa-tab>
        ))}
      </wa-tab-group>
    </nav>
  );
}
