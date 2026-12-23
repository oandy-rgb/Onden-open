// 「沒設就往上找」, written once. A look (the slides, later a blog or a board)
// stores only what its owner changed; every other item is its parent's, as the
// parent is now. Nothing is copied down, so taking a choice back is deleting it.

/** `parent`, with the items `own` sets. Only the parent's items exist, so a stored extra is ignored.
 *  Chain by nesting: `inherit(inherit(app, site), slides)`. */
export function inherit<T extends object>(parent: T, own: Partial<NoInfer<T>> | null | undefined): T {
  const out = { ...parent };
  for (const key of Object.keys(parent) as Array<keyof T>) {
    const value = own?.[key];
    if (value !== undefined) out[key] = value;
  }
  return out;
}
