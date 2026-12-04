/** Every scope under root: root itself and each open shadow root below it, nested ones included. */
function scopesOf(root: ParentNode): ParentNode[] {
  const scopes: ParentNode[] = [root];
  for (const el of Array.from(root.querySelectorAll("*"))) {
    if (el.shadowRoot !== null) scopes.push(...scopesOf(el.shadowRoot));
  }
  return scopes;
}

/** All elements matching selector under root, piercing open shadow roots. */
export function queryAllDeep(root: ParentNode, selector: string): Element[] {
  return scopesOf(root).flatMap((scope) => Array.from(scope.querySelectorAll(selector)));
}

/** First element matching selector under root, piercing open shadow roots, or null. */
export function queryDeep(root: ParentNode, selector: string): Element | null {
  return queryAllDeep(root, selector)[0] ?? null;
}
