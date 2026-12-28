/**
 * The cloud models page's test run: the host permission request for the setups the lists use, then the
 * level tests over the rows as shown. The page's handlers start it and draw the notice and the results.
 */

import { testLevels, type LevelTestResult } from "./cloudLevelTest";
import { loadCloudSetups, storeAsShown } from "./cloudSetups";
import type { LocalModelSettings } from "./localModel";
import {
  LOOPBACK_ORIGIN_PATTERNS,
  originPattern,
  type HostPermissionsApi,
} from "./localModelPermission";
import { defaultModelTable } from "./modelLevels";
import type { StorageArea } from "./tokenStore";
import type { LevelListDraft } from "./ui/panel/CloudLevelLists";
import type { CloudSetupsView } from "./ui/panel/CloudSetupsPage";
import { failureMessage } from "./ui/failureMessages";
import { userMessage } from "./ui/userMessage";

/** Dependencies of a test run: storage, the test fetch, the permission API and the page view with its setter. */
export interface CloudSetupsTestDeps {
  area: StorageArea;
  fetchFn: typeof fetch;
  permissions: HostPermissionsApi;
  current: () => CloudSetupsView;
  setView: (view: CloudSetupsView) => void;
}

/**
 * The origin of a base URL as the settings the host permission check takes. Null when the URL is not an
 * http or https URL; the save step then reports it. port is 0 without an explicit port: the check reads
 * only the scheme and the host.
 */
export function originSettings(baseUrl: string): LocalModelSettings | null {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  return {
    scheme: url.protocol === "https:" ? "https" : "http",
    host: url.hostname,
    port: Number(url.port),
    models: defaultModelTable(),
  };
}

/** The origins to request before a test: the setups the lists use, each once. */
function testOrigins(deps: CloudSetupsTestDeps, lists: readonly LevelListDraft[]): string[] {
  const usedIds = new Set(lists.flatMap((list) => list.rows.map((row) => row.setupId)));
  const origins = deps
    .current()
    .setups.filter((setup) => usedIds.has(setup.id))
    .flatMap((setup) => {
      const settings = originSettings(setup.baseUrl);
      return settings === null ? [] : [originPattern(settings)];
    });
  return [...new Set(origins)];
}

/** Ends a test run: drops the testing flag, stores the results when there are some, and shows the notice. */
function finishTest(
  deps: CloudSetupsTestDeps,
  notice: string | null,
  results: LevelTestResult[] | null,
): void {
  const view = deps.current();
  deps.setView({
    ...view,
    notice,
    levelLists: {
      ...view.levelLists,
      testing: false,
      testResults: results ?? view.levelLists.testResults,
    },
  });
}

/** One test run. The permission request comes before any await: the browser needs the click gesture. */
export async function runTest(
  deps: CloudSetupsTestDeps,
  lists: readonly LevelListDraft[],
): Promise<void> {
  try {
    // Loopback origins are manifest permissions, always granted; asking again would need a gesture.
    const origins = testOrigins(deps, lists).filter(
      (origin) => !(LOOPBACK_ORIGIN_PATTERNS as readonly string[]).includes(origin),
    );
    const granted =
      origins.length === 0 ||
      (await deps.permissions.request({ origins }).catch(() => false));
    if (!granted) {
      finishTest(deps, failureMessage("permission_missing").message, null);
      return;
    }
    // The run tests the rows as shown, including rows not saved yet. Setups come from storage.
    const store = storeAsShown(await loadCloudSetups(deps.area), lists);
    const results = await testLevels(store, deps.area, { fetch: deps.fetchFn, permissions: deps.permissions });
    finishTest(deps, null, results);
  } catch (err) {
    finishTest(deps, userMessage(err), null);
  }
}
