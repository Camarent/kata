import type { ClassAttributes, HTMLAttributes } from "preact";

/** Attributes Preact accepts on a Web Awesome element; the library itself is loaded by ui/jsx/webAwesome. */
export type WaAttributes = HTMLAttributes<HTMLElement> & { disabled?: boolean; type?: string; value?: string };

/** A wa-button: the common attributes plus the Web Awesome variant (brand is the primary button). */
export type WaButtonAttributes = WaAttributes & {
  variant?: "brand" | "neutral" | "success" | "warning" | "danger";
  appearance?: "accent" | "filled" | "outlined" | "plain";
};

/** A wa-input element: a Web Awesome text field whose typed text is its value property. */
export type WaInput = HTMLElement & { value: string };

/** Props of a wa-input: the common attributes, name and placeholder, and a ref that receives the WaInput element. */
export type WaInputAttributes = Omit<WaAttributes, "ref"> &
  ClassAttributes<WaInput> & { name?: string; placeholder?: string };

// Web Awesome tags are custom elements: Preact types them here, next to the other wa-* declarations in the panel.
declare module "preact" {
  namespace JSX {
    interface IntrinsicElements {
      "wa-button": WaButtonAttributes;
      "wa-input": WaInputAttributes;
    }
  }
}
