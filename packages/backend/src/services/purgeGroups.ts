// The batches of deleting a space's notes for good (services/nodeTrash.ts purgeSpaceDeletedBatch): which notes must go in one transaction, and in what order.
// Pure, so the rule is tested on its own (test/spacePurgeBatches.integration.test.ts); the database half reads the ties and takes the first batch.

/** The batches of a space's permanent delete (pure). `ids` in the order they go; `ties` pairs of notes that go in one batch (a note and its parent, shown or
 *  named, the note the trash keeps it with, a trash group's root and member; a pair naming a note outside `ids` ties nothing). Notes tied directly or through
 *  others are one GROUP and go in one transaction, as nodeTrash.ts purgeDeleted takes a deleted note with its whole subtree: split, a note gone for good before its deleted
 *  children would leave them at the top of the space between two batches (migration 297), and a note the trash keeps with a purged one would be seen again
 *  (nodeTrash.ts purgeRows: notesTrashedWith, showTrashViewUnder) and refuse the next batch as live. Groups come in the order of their first note, packed
 *  into batches of at most `limit` notes; a larger group is a batch of its own. Within a batch, notes keep the order of `ids`. */
export function purgeGroups(ids: readonly string[], ties: ReadonlyArray<readonly [string, string]>, limit: number): string[][] {
  const index = new Map(ids.map((id, i) => [id, i] as const));
  const up = ids.map((_, i) => i);
  const root = (i: number): number => { while (up[i] !== i) { up[i] = up[up[i]!]!; i = up[i]!; } return i; };
  for (const [a, b] of ties) {
    const ia = index.get(a), ib = index.get(b);
    if (ia === undefined || ib === undefined) continue;
    const [ra, rb] = [root(ia), root(ib)];
    if (ra !== rb) up[Math.max(ra, rb)] = Math.min(ra, rb); // the root of a group is its first note
  }
  const groups = new Map<number, string[]>();
  ids.forEach((id, i) => { const r = root(i); groups.set(r, [...(groups.get(r) ?? []), id]); });
  const batches: string[][] = [];
  let current: string[] = [];
  for (const group of [...groups.entries()].sort(([a], [b]) => a - b).map(([, g]) => g)) {
    if (current.length > 0 && current.length + group.length > limit) { batches.push(current); current = []; }
    current = [...current, ...group];
  }
  if (current.length > 0) batches.push(current);
  return batches.map((batch) => batch.sort((a, b) => index.get(a)! - index.get(b)!));
}
