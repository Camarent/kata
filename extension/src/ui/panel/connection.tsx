import type { JSX } from "preact";
import type { Session } from "../../types";
import type { PanelHandlers } from "../../types";
import { mountPreact } from "../jsx/mount";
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

type ConnectionHeadProps = {
  session: Session;
  link: ConnectionDetailProps | undefined;
  handlers: PanelHandlers;
};

/** Header block: the session origin, the indicator once the link state is known, Change server and Disconnect. */
function ConnectionHead({ session, link, handlers }: ConnectionHeadProps): JSX.Element {
  return (
    <div class="panel-head connection">
      <p class="origin">{session.baseUrl}</p>
      {link !== undefined && <span class="connind">{indicatorText(link)}</span>}
      <wa-button type="button" class="btn change-server" onClick={() => handlers.onChangeServer()}>
        {INLINE_PENDING_COPY.changeServer}
      </wa-button>
      <wa-button type="button" class="btn disconnect" onClick={() => void handlers.onDisconnect()}>
        {INLINE_PENDING_COPY.disconnect}
      </wa-button>
    </div>
  );
}

/**
 * Connected header in a panel-head wrapper: the session origin, the connection indicator (once the
 * link state is known), then Change server and Disconnect.
 */
export function renderConnection(session: Session, link: ConnectionDetailProps | undefined, handlers: PanelHandlers): HTMLElement {
  return mountPreact(ConnectionHead, { session, link, handlers });
}

type ConnectionDetailViewProps = ConnectionDetailProps & { handlers: PanelHandlers };

/** Connection detail body: the state line, the off-note while the server is down, and the Retry and Show buttons. */
function ConnectionDetailView({ serverUp, unsynced, handlers }: ConnectionDetailViewProps): JSX.Element {
  return (
    <div class="conn-detail">
      <p class="conn-state">{indicatorText({ serverUp, unsynced })}</p>
      {!serverUp && <p class="conn-note">{SCAN_OFF}</p>}
      {!serverUp && handlers.onRetry !== undefined && (
        <wa-button type="button" class="btn retry-now" onClick={() => void handlers.onRetry?.()}>
          {RETRY_NOW}
        </wa-button>
      )}
      {unsynced > 0 && handlers.onShowQueue !== undefined && (
        <wa-button type="button" class="btn show-queue" onClick={() => handlers.onShowQueue?.()}>
          {SHOW_UNSYNCED}
        </wa-button>
      )}
    </div>
  );
}

/**
 * Connection detail: "Connected" or "Server down" (with "Server down, n not synced" when marks wait).
 * Server down adds the note that Scan, Quiz and Generate course are off, and Retry now. Show unsynced
 * marks appears when marks wait. Retry now and Show unsynced marks are hidden when their handler is absent.
 */
export function renderConnectionDetail(props: ConnectionDetailProps, handlers: PanelHandlers): HTMLElement {
  return mountPreact(ConnectionDetailView, { serverUp: props.serverUp, unsynced: props.unsynced, handlers });
}
