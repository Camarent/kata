import type { JSX } from "preact";

/** Back button, shown only when the caller gives a handler. */
export function BackButton({
  label,
  onBack,
}: {
  label: string;
  onBack: (() => void) | undefined;
}): JSX.Element | null {
  if (onBack === undefined) return null;
  return (
    <wa-button type="button" class="btn back" onClick={() => onBack()}>
      {label}
    </wa-button>
  );
}
