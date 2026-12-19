import { h, type JSX } from "preact";
import { useState } from "preact/hooks";
import type { StudyReportIn } from "../coreClientStudy";
import { userMessage } from "./userMessage";

/** Sends one report to the core (the study client report create method); resolves once the core accepted it. */
export type ReportSend = (input: StudyReportIn) => Promise<unknown>;

export interface ReportWrongProps {
  /** The concept or point the user says is wrong. */
  readonly entity: StudyReportIn["entity"];
  readonly entityId: number;
  readonly send: ReportSend;
}

type ReportStatus =
  | { readonly kind: "idle" }
  | { readonly kind: "sending" }
  | { readonly kind: "sent" }
  | { readonly kind: "failed"; readonly message: string };

const TEXT_BUTTON = "Report wrong";
const TEXT_NOTE = "Note (optional)";
const TEXT_SENT = "Sent";

/**
 * One Report wrong control shared by the concept tooltip and the panel graph view: a button, a short note field,
 * and the outcome line (sent, or the shared error text). The note is sent only when the user typed one.
 */
export function ReportWrong(props: ReportWrongProps): JSX.Element {
  const [note, setNote] = useState("");
  const [status, setStatus] = useState<ReportStatus>({ kind: "idle" });

  const submit = (): void => {
    setStatus({ kind: "sending" });
    const input: StudyReportIn = note === ""
      ? { entity: props.entity, entity_id: props.entityId }
      : { entity: props.entity, entity_id: props.entityId, note };
    props.send(input).then(
      () => setStatus({ kind: "sent" }),
      (err: unknown) => setStatus({ kind: "failed", message: userMessage(err) }),
    );
  };

  return h(
    "div",
    { class: "report-wrong" },
    h("input", {
      class: "report-wrong-note",
      type: "text",
      value: note,
      placeholder: TEXT_NOTE,
      onInput: (event) => setNote(event.currentTarget.value),
    }),
    h(
      "button",
      { type: "button", class: "report-wrong-button", disabled: status.kind === "sending", onClick: submit },
      TEXT_BUTTON,
    ),
    status.kind === "sent" && h("span", { class: "report-wrong-status" }, TEXT_SENT),
    status.kind === "failed" && h("span", { class: "report-wrong-status err" }, status.message),
  );
}
