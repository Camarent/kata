import { h, render, type ClassAttributes, type ComponentType, type HTMLAttributes } from "preact";

/** A Web Awesome form control: a custom element whose value and checked state are properties, not attributes. */
export type WaControl = HTMLElement & { value: string; checked: boolean };

/** Props of a Web Awesome element in Preact JSX: the common HTML attributes plus the ones the panel sets. */
type WaElementProps<TElement extends EventTarget> = HTMLAttributes<TElement> &
  ClassAttributes<TElement> & {
    type?: string;
    name?: string;
    placeholder?: string;
    value?: string;
    checked?: boolean;
    disabled?: boolean;
  };

// Web Awesome custom elements in Preact JSX: the library itself is loaded by ui/jsx/webAwesome.
declare module "preact" {
  namespace JSX {
    interface IntrinsicElements {
      "wa-switch": WaElementProps<WaControl>;
      "wa-badge": WaElementProps<HTMLElement>;
    }
  }
}

/**
 * Renders `component` with `props` into a new host element and returns the host, not yet attached.
 * A caller that draws again calls this with the new props and replaces the old host.
 * The returned host is a wrapper div with no class: the component's root element is its first child,
 * so a caller that styles, selects or replaces the screen uses `host.firstElementChild`.
 */
export function mountPreact<TProps extends object>(component: ComponentType<TProps>, props: TProps): HTMLElement {
  const host = document.createElement("div");
  render(h(component, props), host);
  return host;
}
