import type { JSX } from "preact";

/** Smallest Preact component: proves the JSX build path. Reached by its test only. */
export function Hello({ name }: { readonly name: string }): JSX.Element {
  return <p>Hello, {name}</p>;
}
