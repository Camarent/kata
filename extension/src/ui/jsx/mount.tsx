import { h, render, type ComponentType } from "preact";

/**
 * Renders `component` with `props` into a new host element and returns the host, not yet attached.
 * A caller that draws again calls this with the new props and replaces the old host.
 */
export function mountPreact<TProps extends object>(component: ComponentType<TProps>, props: TProps): HTMLElement {
  const host = document.createElement("div");
  render(h(component, props), host);
  return host;
}
