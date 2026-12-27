import { h, render, type ClassAttributes, type ComponentType, type HTMLAttributes } from "preact";
import { hostForComponent } from "./keptHosts";

/** A Web Awesome form control: a custom element whose value and checked state are properties, not attributes. */
type WaControl = HTMLElement & { value: string; checked: boolean };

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
 * Renders `component` with `props` into a host element and returns the host, not yet attached.
 * With no `host` the render goes into a new host; a caller passes the host it kept from an earlier
 * draw to re-render into it, so Preact keeps the component's state (inputs, messages, busy flags).
 * The returned host is a wrapper div with no class: the component's root element is its first child,
 * so a caller that styles, selects or replaces the screen uses `host.firstElementChild`.
 */
export function mountPreact<TProps extends object>(
  component: ComponentType<TProps>,
  props: TProps,
  host?: HTMLElement,
): HTMLElement {
  const target = hostForComponent(component, host);
  render(h(component, props), target);
  return target;
}

/** The root mountPreactRoot returned for each host, kept for a host whose root the caller moved out. */
const rootOfHost = new WeakMap<HTMLElement, HTMLElement>();

/**
 * Like mountPreact, but returns the component's single root element (the section or form it renders)
 * instead of the host. The root stays a child of the host until the caller moves it.
 */
export function mountPreactRoot<TProps extends object>(component: ComponentType<TProps>, props: TProps): HTMLElement {
  const host = mountPreact(component, props);
  // A caller moves the root out of its host, so a kept host may have no element child: use the root it had.
  const root = host.firstElementChild ?? rootOfHost.get(host);
  if (!(root instanceof HTMLElement)) throw new Error("mountPreactRoot: the component must render one HTML element");
  rootOfHost.set(host, root);
  return root;
}
