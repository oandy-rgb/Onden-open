/** Keep only explicit choices about branches in this public tree. The server
 *  opens the path to the current article, which is never itself a preference. */
export function rememberBranches(tree: Element | null, saved: string | null, write: (value: string | null) => void): void {
  let ids: unknown;
  try { ids = saved && JSON.parse(saved); } catch { /* Discard malformed preferences. */ }
  const wanted = new Set(Array.isArray(ids) ? ids : []);
  const open = new Set<string>();
  const value = () => open.size ? JSON.stringify([...open]) : null;
  for (const branch of tree?.querySelectorAll<HTMLDetailsElement>("details[data-branch]") ?? []) {
    const id = branch.dataset.branch!;
    if (wanted.has(id)) {
      open.add(id);
      branch.open = true;
    }
  }
  // A removed note or a parent with no remaining public children drops out.
  if (saved !== value()) write(value());
  if (!tree) return;

  // Start after restoration. Native toggle events for initial open attributes
  // can arrive late, so observe subsequent attribute changes only.
  new MutationObserver(changes => {
    for (const { target } of changes) {
      const branch = target as HTMLDetailsElement;
      const id = branch.dataset.branch;
      if (!id) continue;
      if (branch.open) open.add(id);
      else open.delete(id);
    }
    write(value());
  }).observe(tree, { subtree: true, attributeFilter: ["open"] });
}
