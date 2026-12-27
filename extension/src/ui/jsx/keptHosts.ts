import { render } from "preact";

/**
 * Draw scope of one panel root. Inside a scope, mountPreact and mountPreactRoot render each component
 * into the host it got from the last draw of the same screen, so Preact updates the nodes that changed
 * and keeps the state of the rest (typed text, focus, busy flags). Outside a scope every mount makes a new host.
 */

/** The hosts of one draw by component; a component drawn twice in a draw gets one host per draw slot. */
type HostsByComponent = Map<unknown, HTMLElement[]>;

/** The kept state of one panel root: the hosts and wrapper elements drawn last, with the screen they were drawn for. */
interface LastDraw {
  screen: string;
  hosts: HostsByComponent;
  elements: Map<string, HTMLElement>;
}

const lastDraws = new WeakMap<HTMLElement, LastDraw>();

/** The scope of the draw in progress: kept nodes still free to reuse, and the ones this draw has used. */
let active: {
  free: HostsByComponent;
  used: HostsByComponent;
  freeElements: Map<string, HTMLElement>;
  usedElements: Map<string, HTMLElement>;
} | null = null;

function copyHosts(hosts: HostsByComponent): HostsByComponent {
  return new Map(Array.from(hosts, ([component, list]) => [component, [...list]]));
}

/**
 * Runs `draw` in the scope of root. The nodes of the last draw are reused only when the screen key is unchanged;
 * a new screen starts with no kept nodes. The nodes this draw used become the kept set for the next draw.
 */
export function drawInScope<T>(root: HTMLElement, screen: string, draw: () => T): T {
  const last = lastDraws.get(root);
  const outer = active;
  const reuse = last?.screen === screen;
  const used: HostsByComponent = new Map();
  const usedElements: Map<string, HTMLElement> = new Map();
  active = {
    free: reuse ? copyHosts(last.hosts) : new Map(),
    used,
    freeElements: reuse ? new Map(last.elements) : new Map(),
    usedElements,
  };
  try {
    return draw();
  } finally {
    active = outer;
    unmountDropped(last, used);
    lastDraws.set(root, { screen, hosts: used, elements: usedElements });
  }
}

/** The root element a mountPreactRoot caller moved out of its host, per host. */
const movedRoots = new WeakMap<HTMLElement, HTMLElement>();

/** Records `root` as the element a caller moved out of `host`, so the host stays unmounted-eligible only while the root is gone. */
export function noteMovedRoot(host: HTMLElement, root: HTMLElement): void {
  movedRoots.set(host, root);
}

/** The root element a caller moved out of `host`, if any. */
export function movedRootOf(host: HTMLElement): HTMLElement | undefined {
  return movedRoots.get(host);
}

/** True while a ref or effect callback runs (see runInCallback): a host made then is marked as a callback host. */
let inCallback = false;

/** The hosts made inside a ref or effect callback. */
const callbackHosts = new WeakSet<HTMLElement>();

/**
 * Runs a ref or effect callback. A host that mountPreact makes inside it is marked at creation: the callback
 * mounts it again on each render, so it is kept alive across panel redraws while it stays connected.
 */
export function runInCallback<T>(run: () => T): T {
  const outer = inCallback;
  inCallback = true;
  try {
    return run();
  } finally {
    inCallback = outer;
  }
}

/**
 * Unmounts the hosts of the last draw that this draw did not reuse: their DOM nodes are gone, and without
 * the unmount Preact would keep the components alive, so their effects (polls, timers) would never stop.
 * A host stays mounted only while its root is connected: a callback host (see runInCallback) that is still
 * connected, or a host whose root the caller moved out and that is still in the document.
 */
function unmountDropped(last: LastDraw | undefined, used: HostsByComponent): void {
  if (last === undefined) return;
  const drawn = new Set<HTMLElement>();
  for (const list of used.values()) {
    for (const host of list) drawn.add(host);
  }
  for (const list of last.hosts.values()) {
    for (const host of list) {
      if (!drawn.has(host) && !isKeptAlive(host)) render(null, host);
    }
  }
}

function isKeptAlive(host: HTMLElement): boolean {
  if (movedRootOf(host)?.isConnected === true) return true;
  return callbackHosts.has(host) && host.isConnected;
}

/**
 * The wrapper element for `key` in this draw: the element kept from the last draw of the same screen,
 * else `make()`. A wrapper kept across draws keeps the kept hosts placed inside it from being moved.
 * Outside a draw scope every call makes a new element.
 */
export function keptElement<T extends HTMLElement>(key: string, make: () => T): T {
  if (active === null) return make();
  const kept = active.freeElements.get(key);
  if (kept !== undefined) {
    active.freeElements.delete(key);
    active.usedElements.set(key, kept);
    return kept as T;
  }
  const made = make();
  active.usedElements.set(key, made);
  return made;
}

/**
 * Makes the children of root the nodes, in order. A node already in place is not moved, so a kept
 * node keeps its focus, caret and scroll position; only stale nodes are removed.
 */
export function syncChildren(root: HTMLElement, nodes: readonly HTMLElement[]): void {
  const wanted = new Set<Element>(nodes);
  for (const child of Array.from(root.children)) {
    if (!wanted.has(child)) child.remove();
  }
  let next: Element | null = root.firstElementChild;
  for (const node of nodes) {
    if (node === next) {
      next = next.nextElementSibling;
      continue;
    }
    root.insertBefore(node, next);
  }
}

/**
 * The host for `component` in this draw: the host given, else the next kept host of the component,
 * else a new one. Outside a draw scope the host is always new.
 */
export function hostForComponent(component: unknown, host?: HTMLElement): HTMLElement {
  if (host !== undefined) return host;
  const kept = active?.free.get(component)?.shift();
  const target = kept ?? document.createElement("div");
  if (kept === undefined && inCallback) callbackHosts.add(target);
  if (active !== null) {
    const list = active.used.get(component) ?? [];
    list.push(target);
    active.used.set(component, list);
  }
  return target;
}
