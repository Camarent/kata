import type { PanelMessage, PanelReply } from "./messages";
import { CoreHttpError } from "./coreClient";
import type { PanelChromeLike } from "./sidepanelBoot";

/** Sends one panel message and returns its data; a core refusal keeps its status, code and detail. */
export async function panelSend<T>(api: Pick<PanelChromeLike, "runtime">, message: PanelMessage): Promise<T> {
  const reply: PanelReply = await api.runtime.sendMessage(message);
  if (!reply.ok) {
    if (reply.status !== undefined) throw new CoreHttpError(reply.status, reply.code, reply.detail);
    throw new Error(reply.error);
  }
  return reply.data as T;
}
