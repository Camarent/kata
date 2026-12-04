import { el } from "../dom";
import { EXAM_MODE_TEXT } from "../strings";

/** What the switch shows: whether exam mode is on now. */
export interface ExamModeSwitchProps {
  on: boolean;
}

/** The user flipped the switch; `next` is the value to switch to. */
export interface ExamModeSwitchHandlers {
  onToggle: (next: boolean) => void;
}

/** Exam-mode switch for the settings tab: a role=switch button, its label, and what turning it on does. */
export function renderExamModeSwitch(props: ExamModeSwitchProps, handlers: ExamModeSwitchHandlers): HTMLElement {
  const wrap = el("div", undefined, "exam-mode-switch-wrap");
  const toggle = el("button", undefined, "btn exam-mode-switch");
  toggle.type = "button";
  toggle.setAttribute("role", "switch");
  toggle.setAttribute("aria-checked", String(props.on));
  toggle.append(el("span", EXAM_MODE_TEXT.switchLabel, "em-switch-label"));
  toggle.addEventListener("click", () => handlers.onToggle(!props.on));
  wrap.append(toggle, el("p", EXAM_MODE_TEXT.switchEffect, "em-switch-effect"));
  return wrap;
}
