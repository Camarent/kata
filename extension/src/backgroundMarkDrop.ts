import type { ContentMessage, PanelMessage, PanelReply } from "./messages";

/** The tabs part the drop broadcast uses: list every tab, send one content message to each. */
export interface MarkDropTabs {
  query(query: { active?: boolean; currentWindow?: boolean }): Promise<{ id?: number }[]>;
  sendMessage(tabId: number, message: ContentMessage): Promise<unknown>;
}

/**
 * The content message a successful concept action sends to every open tab: ignore and delete drop
 * the concept's marks, unignore allows them again. Other panel messages send nothing.
 */
export function markDropMessage(message: PanelMessage): ContentMessage | undefined {
  switch (message.type) {
    case "panel:ignoreConcept":
    case "panel:deleteConcept":
      return { type: "mark:drop", conceptId: message.conceptId };
    case "panel:unignoreConcept":
      return { type: "mark:allow", conceptId: message.conceptId };
    default:
      return undefined;
  }
}

/**
 * Tells every open tab about a concept action the core accepted. A failed reply sends nothing;
 * a tab that cannot take the message (no content script there) is skipped.
 */
export async function broadcastMarkDrop(tabs: MarkDropTabs, message: PanelMessage, reply: PanelReply): Promise<void> {
  if (!reply.ok) return;
  const content = markDropMessage(message);
  if (content === undefined) return;
  const all = await tabs.query({});
  await Promise.all(
    all.flatMap((tab) => (tab.id === undefined ? [] : [tabs.sendMessage(tab.id, content).catch(() => undefined)])),
  );
}
