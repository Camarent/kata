import type { CloudKind } from "../../neutral";
import type { CloudLevel } from "../../cloudSetups";

/** One stored setup as the page shows it. The masked key only: the raw key is never in the view. */
export interface CloudSetupRow {
  id: string;
  name: string;
  kind: CloudKind;
  baseUrl: string;
  /** The masked stored key, or null when none is stored. */
  maskedKey: string | null;
  /** The cloud levels whose list uses this setup; Delete names them before it removes the setup. */
  levels: readonly CloudLevel[];
}

/** What Save sends: the setup id (null for a new setup), its name, type and address, and the typed key. */
export interface CloudSetupDraft {
  id: string | null;
  name: string;
  kind: CloudKind;
  baseUrl: string;
  apiKey: string;
}
