/**
 * Applies a panel change and draws it, then runs the optional reload and draws its result. A reload that
 * resolves false or throws runs the optional revert and draws again; with no revert the applied change stays.
 */
export async function applyThenReload(
  draw: () => void,
  apply: () => void,
  reload?: () => Promise<boolean>,
  revert?: () => void,
): Promise<void> {
  apply();
  draw();
  if (reload === undefined) return;
  let ok: boolean;
  try {
    ok = await reload();
  } catch {
    ok = false;
  }
  if (!ok && revert !== undefined) revert();
  draw();
}
