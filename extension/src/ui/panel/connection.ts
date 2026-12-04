import type { Session } from "../../types";
import type { PanelHandlers } from "../../types";
import { el } from "../dom";
import { INLINE_PENDING_COPY, TEXT_CONN_DETAIL } from "../strings";

const [CONNECTED, SERVER_DOWN, RETRY_NOW, SHOW_UNSYNCED, SCAN_OFF] = TEXT_CONN_DETAIL;

/** Link state of the connection screen: whether the server answers and how many marks wait to sync. */
export interface ConnectionDetailProps {
  serverUp: boolean;
  unsynced: number;
}

/** Connection label of the header indicator: Connected, Server down, or Server down with the unsynced count. */
function indicatorText(link: ConnectionDetailProps): string {
  if (link.serverUp) return CONNECTED;
  if (link.unsynced > 0) return INLINE_PENDING_COPY.serverDownUnsynced.replace("{n}", String(link.unsynced));
  return SERVER_DOWN;
}

/**
 * Connected header in a panel-head wrapper: the session origin, the connection indicator (once the
 * link state is known), then Change server and Disconnect.
 */
export function renderConnection(session: Session, link: ConnectionDetailProps | undefined, handlers: PanelHandlers): HTMLElement {
  const head = el("div", undefined, "panel-head connection");
  head.append(el("p", session.baseUrl, "origin"));
  if (link !== undefined) head.append(el("span", indicatorText(link), "connind"));
  const change = el("button", INLINE_PENDING_COPY.changeServer, "btn change-server");
  change.type = "button";
  change.addEventListener("click", () => handlers.onChangeServer());
  const disconnect = el("button", INLINE_PENDING_COPY.disconnect, "btn disconnect");
  disconnect.type = "button";
  disconnect.addEventListener("click", () => void handlers.onDisconnect());
  head.append(change, disconnect);
  return head;
}

/**
 * Connection detail: "Connected" or "Server down" (with "Server down, n not synced" when marks wait).
 * Server down adds the note that Scan, Quiz and Generate course are off, and Retry now. Show unsynced
 * marks appears when marks wait. Retry now and Show unsynced marks are hidden when their handler is absent.
 */
export function renderConnectionDetail(props: ConnectionDetailProps, handlers: PanelHandlers): HTMLElement {
  const box = el("div", undefined, "conn-detail");
  if (props.serverUp) {
    box.append(el("p", CONNECTED, "conn-state"));
  } else if (props.unsynced > 0) {
    box.append(el("p", INLINE_PENDING_COPY.serverDownUnsynced.replace("{n}", String(props.unsynced)), "conn-state"));
    box.append(el("p", SCAN_OFF, "conn-note"));
  } else {
    box.append(el("p", SERVER_DOWN, "conn-state"));
    box.append(el("p", SCAN_OFF, "conn-note"));
  }
  if (!props.serverUp && handlers.onRetry) {
    const retry = el("button", RETRY_NOW, "btn retry-now");
    retry.type = "button";
    retry.addEventListener("click", () => void handlers.onRetry?.());
    box.append(retry);
  }
  if (props.unsynced > 0 && handlers.onShowQueue) {
    const show = el("button", SHOW_UNSYNCED, "btn show-queue");
    show.type = "button";
    show.addEventListener("click", () => handlers.onShowQueue?.());
    box.append(show);
  }
  return box;
}
