/** Every scope under root: root itself and each open shadow root below it, nested ones included. */
function scopesOf(root: ParentNode): ParentNode[] {
  const scopes: ParentNode[] = [root];
  // root itself may be a host whose shadow root holds the content.
  const hosts = root instanceof Element ? [root, ...Array.from(root.querySelectorAll("*"))] : Array.from(root.querySelectorAll("*"));
  for (const el of hosts) {
    if (el.shadowRoot !== null) scopes.push(...scopesOf(el.shadowRoot));
  }
  return scopes;
}

/** All elements matching selector under root, piercing open shadow roots. */
// The caller names the element type it expects (for example HTMLButtonElement); the selector is not
// checked against it, so a test that names the wrong type fails at its own use site, not here.
export function queryAllDeep<TElement extends Element = Element>(root: ParentNode, selector: string): TElement[] {
  return scopesOf(root).flatMap((scope) => Array.from(scope.querySelectorAll<TElement>(selector)));
}

/** First element matching selector under root, piercing open shadow roots, or null. */
export function queryDeep<TElement extends Element = Element>(root: ParentNode, selector: string): TElement | null {
  return queryAllDeep<TElement>(root, selector)[0] ?? null;
}
