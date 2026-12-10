/**
 * The safety pin mascot icon: a pin with a round head, drawn for the Kata prototype. The art is our own
 * drawing from the Kata prototype (its PIN_SVG paths, redrawn as JSX), so no third-party art licence applies.
 * The strokes take currentColor; the pin head takes the accent colour token.
 */
import type { JSX } from "preact";

/** The mascot pin as an inline SVG; decorative, so it is hidden from assistive tech (the button carries the label). */
export function MascotIcon(): JSX.Element {
  return (
    <svg
      viewBox="0 0 48 48"
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke="currentColor"
      stroke-width="3"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <circle cx="12" cy="25" r="6" />
      <path d="M17 21 L37 13" />
      <path d="M17 29 L35 33" />
      <rect
        x="33"
        y="8"
        width="9"
        height="9"
        rx="3"
        fill="var(--color-accent)"
        stroke="var(--color-accent)"
        transform="rotate(-20 37 12)"
      />
      <path d="M35 33 a4 4 0 1 0 -2 -6" />
    </svg>
  );
}
