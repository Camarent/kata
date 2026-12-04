import type { HTMLAttributes } from "preact";

/** Attributes Preact accepts on a Web Awesome element; the library itself is loaded by ui/jsx/webAwesome. */
export type WaAttributes = HTMLAttributes<HTMLElement> & { disabled?: boolean; type?: string; value?: string };

/** A wa-input element: a Web Awesome text field whose typed text is its value property. */
export type WaInput = HTMLElement & { value: string };

// Web Awesome tags are custom elements: Preact types them here, next to the other wa-* declarations in the panel.
declare module "preact" {
  namespace JSX {
    interface IntrinsicElements {
      "wa-button": WaAttributes;
      "wa-input": WaAttributes;
    }
  }
}
