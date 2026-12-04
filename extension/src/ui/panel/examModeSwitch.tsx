import type { JSX } from "preact";
import { mountPreact } from "../jsx/mount";
import { EXAM_MODE_TEXT } from "../strings";

/** What the switch shows: whether exam mode is on now. */
export interface ExamModeSwitchProps {
  on: boolean;
}

/** The user flipped the switch; `next` is the value to switch to. */
export interface ExamModeSwitchHandlers {
  onToggle: (next: boolean) => void;
}

function ExamModeSwitch({ on, onToggle }: ExamModeSwitchProps & ExamModeSwitchHandlers): JSX.Element {
  // One user click on wa-switch also clicks its inner input, so the host gets a second click: cancel the default to send one toggle.
  // Clicks on children (the label text) bubble to the host too: only a click whose target is the wa-switch host toggles.
  const toggle = (event: MouseEvent): void => {
    if (event.target !== event.currentTarget) return;
    event.preventDefault();
    onToggle(!on);
  };
  return (
    <div class="exam-mode-switch-wrap">
      <wa-switch class="exam-mode-switch" checked={on} aria-checked={on ? "true" : "false"} onClick={toggle}>
        <span class="em-switch-label">{EXAM_MODE_TEXT.switchLabel}</span>
      </wa-switch>
      <p class="em-switch-effect">{EXAM_MODE_TEXT.switchEffect}</p>
    </div>
  );
}

/** Exam-mode switch for the settings tab: a wa-switch, its label, and what turning it on does. */
export function renderExamModeSwitch(props: ExamModeSwitchProps, handlers: ExamModeSwitchHandlers): HTMLElement {
  return mountPreact(ExamModeSwitch, { on: props.on, onToggle: handlers.onToggle });
}
