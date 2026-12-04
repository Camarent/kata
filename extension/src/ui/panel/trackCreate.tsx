import type { JSX } from "preact";
import { useState } from "preact/hooks";
import { CoreOfflineError, CoreTimeoutError } from "../../coreClient";
import { mountPreactRoot } from "../jsx/mount";
import { SIGNIN_TEXT, TRACK_CREATE_TEXT } from "../strings";

const {
  title: TITLE,
  nameLabel: NAME_LABEL,
  goalLabel: GOAL_LABEL,
  deadlineLabel: DEADLINE_LABEL,
  budgetLabel: BUDGET_LABEL,
  create: CREATE,
  cancel: CANCEL,
  failed: FAILED,
} = TRACK_CREATE_TEXT;
const UNREACHABLE = SIGNIN_TEXT.unreachable;

/** What the create form shows: the form itself, a failed save, or an offline core. */
export type TrackCreateState = "form" | "error" | "offline";

/** Props of the create form: the state of the last save attempt. */
export interface TrackCreateProps {
  state: TrackCreateState;
}

/** The values the form sends. `minutes` is the optional time budget and is absent when left empty. */
export interface TrackCreateInput {
  name: string;
  goal: string;
  deadline: string;
  minutes?: number;
}

/** Handlers of the create form: save the track (rejects when it fails) and leave the form. */
export interface TrackCreateHandlers {
  onCreate: (input: TrackCreateInput) => void | Promise<void>;
  onCancel: () => void;
}

type TrackCreateViewProps = TrackCreateProps & { readonly handlers: TrackCreateHandlers };

/** Reads one named field of the form as trimmed text; a missing field reads as empty. */
function fieldText(data: FormData, name: string): string {
  const value = data.get(name);
  return typeof value === "string" ? value.trim() : "";
}

/** Create-track form markup: four labelled inputs, Create track, Cancel and the error line. */
function TrackCreate({ state, handlers }: TrackCreateViewProps): JSX.Element {
  const [message, setMessage] = useState(() => (state === "error" ? FAILED : state === "offline" ? UNREACHABLE : ""));
  const [busy, setBusy] = useState(false);
  const submit = async (event: Event, form: HTMLFormElement): Promise<void> => {
    event.preventDefault();
    const data = new FormData(form);
    const input: TrackCreateInput = {
      name: fieldText(data, "name"),
      goal: fieldText(data, "goal"),
      deadline: fieldText(data, "deadline"),
    };
    const minutes = fieldText(data, "minutes");
    if (minutes !== "") {
      const value = Number(minutes);
      if (!Number.isInteger(value) || value <= 0) return;
      input.minutes = value;
    }
    if (input.name === "" || input.deadline === "") return;
    setMessage("");
    setBusy(true);
    try {
      await handlers.onCreate(input);
    } catch (err) {
      const offline = err instanceof CoreOfflineError || err instanceof CoreTimeoutError;
      setMessage(offline ? UNREACHABLE : FAILED);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form class="track-create" data-state={state} onSubmit={(event) => void submit(event, event.currentTarget)}>
      <h2>{TITLE}</h2>
      <label>
        {NAME_LABEL}
        <input name="name" type="text" />
      </label>
      <label>
        {GOAL_LABEL}
        <input name="goal" type="text" />
      </label>
      <label>
        {DEADLINE_LABEL}
        <input name="deadline" type="date" />
      </label>
      <label>
        {BUDGET_LABEL}
        <input name="minutes" type="text" inputMode="numeric" />
      </label>
      <button type="submit" class="btn" disabled={busy}>
        {CREATE}
      </button>
      <button type="button" class="btn" onClick={() => handlers.onCancel()}>
        {CANCEL}
      </button>
      <p class="error" role="alert">
        {message}
      </p>
    </form>
  );
}

/**
 * Create-track form: name, goal, deadline and an optional time budget in minutes. A blank name or
 * deadline, or a time budget that is not a positive whole number, sends nothing. While onCreate runs the submit is disabled.
 * A rejected save shows "Server not reachable." when the core is offline or times out, else "Could not create the track.".
 */
export function renderTrackCreate(props: TrackCreateProps, handlers: TrackCreateHandlers): HTMLElement {
  return mountPreactRoot(TrackCreate,{ ...props, handlers });
}
