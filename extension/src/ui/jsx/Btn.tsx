import type { JSX } from "preact";

/** Props of `Btn`: the label is text, never markup; `cls` adds to the `btn` class. */
export interface BtnProps {
  readonly label: string;
  readonly onClick: () => void;
  readonly cls?: string;
  readonly disabled?: boolean;
}

/** A type=button element with a click handler; always carries the btn class. */
export function Btn({ label, onClick, cls, disabled = false }: BtnProps): JSX.Element {
  return (
    <button type="button" class={cls === undefined ? "btn" : `btn ${cls}`} disabled={disabled} onClick={() => onClick()}>
      {label}
    </button>
  );
}
