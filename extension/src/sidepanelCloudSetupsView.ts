/**
 * The cloud models page's view builders: the page view as storage holds it, the engine status line and
 * the masked row of one setup. Pure reads of storage; the handlers in sidepanelCloudSetups draw the result.
 */

import { loadAnsweredByLevels } from "./answeredBy";
import {
  CLOUD_LEVELS,
  loadCloudSetups,
  maskKey,
  type CloudSetup,
  type CloudSetups,
} from "./cloudSetups";
import type { AddonModelUsage } from "./coreClientUsage";
import { loadEngineOrder } from "./engineOrder";
import {
  loadEngineMissing,
  loadLastEngine,
  type EngineMissing,
  type LastEngine,
} from "./engineStatus";
import type { StorageArea } from "./tokenStore";
import type { CloudLevelListsView } from "./ui/panel/CloudLevelLists";
import type { CloudSetupRow, CloudSetupsView } from "./ui/panel/CloudSetupsPage";
import { answeredByText } from "./ui/answeredByStrings";
import { ENGINE_MISSING_TEXT } from "./ui/scanStateStrings";
import { TEXT_CLOUD_KEY } from "./ui/strings";

/**
 * The engine status line. A missing note from the last call wins: that call failed for the reason it names.
 * Otherwise the last engine that answered, or no call yet when nothing is recorded.
 */
export function engineStatusLine(last: LastEngine | null, missing: EngineMissing | null): string {
  if (missing !== null) return ENGINE_MISSING_TEXT[missing];
  if (last === null) return TEXT_CLOUD_KEY.engineStatusNone;
  const engine = last.engine === "local" ? TEXT_CLOUD_KEY.engineStatusLocal : TEXT_CLOUD_KEY.engineStatusCloud;
  return `${TEXT_CLOUD_KEY.engineStatusLast} ${engine}`;
}

/** One stored setup as the page shows it: the masked key only, and the levels whose list uses it. */
function rowOf(setup: CloudSetup, store: CloudSetups): CloudSetupRow {
  return {
    id: setup.id,
    name: setup.name,
    kind: setup.kind,
    baseUrl: setup.baseUrl,
    maskedKey: setup.apiKey === "" ? null : maskKey(setup.apiKey),
    levels: CLOUD_LEVELS.filter((level) =>
      store.levels[level].some((entry) => entry.setupId === setup.id),
    ),
  };
}

/**
 * The page view as storage holds it, with the given usage and notice. The test results and the testing
 * flag of the previous view carry over.
 */
export async function viewFromStorage(
  area: StorageArea,
  usage: readonly AddonModelUsage[],
  notice: string | null,
  previous: CloudLevelListsView,
): Promise<CloudSetupsView> {
  const store = await loadCloudSetups(area);
  const answers = await loadAnsweredByLevels(area);
  const engineOrder = await loadEngineOrder(area);
  const engineStatus = engineStatusLine(
    await loadLastEngine(area),
    await loadEngineMissing(area),
  );
  return {
    setups: store.setups.map((setup) => rowOf(setup, store)),
    answeredBy: CLOUD_LEVELS.flatMap((level) => {
      const answer = answers[level];
      return answer === undefined ? [] : [answeredByText(level, answer)];
    }),
    usage,
    notice,
    engineOrder,
    engineStatus,
    levelLists: {
      setups: store.setups.map(({ id, name, kind }) => ({ id, name, kind })),
      lists: CLOUD_LEVELS.map((level) => ({
        level,
        rows: store.levels[level].map(({ setupId, model }) => ({ setupId, model })),
      })),
      testResults: previous.testResults,
      testing: previous.testing,
    },
  };
}
