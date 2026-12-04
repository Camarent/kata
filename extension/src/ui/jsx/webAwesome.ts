import { setBasePath } from "@awesome.me/webawesome/dist/webawesome.loader.js";
// Only the components the panel uses, each on its own: the rest of the library stays out of the bundle.
import "@awesome.me/webawesome/dist/components/tab-group/tab-group.js";
import "@awesome.me/webawesome/dist/components/tab/tab.js";
import "@awesome.me/webawesome/dist/components/tab-panel/tab-panel.js";
import "@awesome.me/webawesome/dist/components/button/button.js";
import "@awesome.me/webawesome/dist/components/input/input.js";
import "@awesome.me/webawesome/dist/components/switch/switch.js";
import "@awesome.me/webawesome/dist/components/card/card.js";
import "@awesome.me/webawesome/dist/components/badge/badge.js";
import "@awesome.me/webawesome/dist/components/progress-bar/progress-bar.js";
import "@awesome.me/webawesome/dist/components/dialog/dialog.js";
import "@awesome.me/webawesome/dist/components/drawer/drawer.js";
import type { HTMLAttributes } from "preact";

// Preact types for the Web Awesome custom elements the panel screens use (wa-tab-group and wa-tab are typed in TabBar).
declare module "preact" {
  namespace JSX {
    interface IntrinsicElements {
      "wa-card": HTMLAttributes<HTMLElement>;
      "wa-badge": HTMLAttributes<HTMLElement>;
    }
  }
}

/**
 * Folder under the add-on root holding the Web Awesome files build.mjs copies (WEB_AWESOME_DIR there).
 * Keep the two values equal.
 */
export const WEB_AWESOME_DIR = "webawesome";

/**
 * Points Web Awesome at its files inside the add-on, so no asset is fetched from a CDN.
 * `addonUrl(path)` returns the URL of a path under the add-on (chrome.runtime.getURL in the side panel).
 */
export function loadWebAwesome(addonUrl: (path: string) => string): void {
  setBasePath(addonUrl(WEB_AWESOME_DIR));
}
