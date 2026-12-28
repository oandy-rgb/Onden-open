// Which paragraph ids something coming in (a backup, a folder of files) may keep. A workspace holds one anchor of
// an id (the anchor table's key), and what comes in can bring an id twice (a `^id` typed in two notes) or one a note here
// already has (a copy beside its original). The later one gets another id; the caller then renames what names it
// (@onden/markdown renameBlockIds) before writing, so the paragraph keeps an anchor and its links, task and cards.

import { anchorHolders } from "./blockAnchors/index.js";
import { derivedId } from "./derivedIds.js";

/** The ids one incoming note brings. `key` names it for the caller; `own` is the note here that it is written
 *  onto (whose own ids stay), or null for a note being made. `left`: nothing is written onto `own`, so the note
 *  claims no id; an id of it reads as the one `own` already holds that paragraph under. */
export type WantedBlockIds = { key: string; own: string | null; left?: boolean; ids: readonly string[] };

/** The ids to change, by key (old → new); a key that keeps every id is not listed. Earlier entries claim first, so
 *  a caller lists first the ids it least wants changed. A replacement is made from `seed`, the key and the old id,
 *  so the same things coming in again get the same one (12 hex characters, as @onden/markdown newBlockId). */
export async function claimBlockIds(
  workspaceId: string, wanted: readonly WantedBlockIds[], seed: string,
): Promise<Map<string, Map<string, string>>> {
  const holders = await anchorHolders(workspaceId, [...new Set(wanted.flatMap((w) => w.ids))]);
  const claimed = new Map<string, string>();
  const renames = new Map<string, Map<string, string>>();
  const rename = (key: string, id: string, next: string) => renames.set(key, (renames.get(key) ?? new Map<string, string>()).set(id, next));
  for (const { key, own, left, ids } of wanted) {
    for (const id of ids) {
      if (claimed.get(id) === key || renames.get(key)?.has(id)) continue;
      const holder = holders.get(id);
      if (left ? holder === own : !claimed.has(id) && (holder === undefined || holder === own)) {
        if (!left) claimed.set(id, key);
        continue;
      }
      // The first of the made ids that is free, or already `own`'s.
      for (let n = 0; ; n++) {
        const next = derivedId(JSON.stringify(["block-id", seed, key, id, n])).split("-")[4]!;
        const held = (await anchorHolders(workspaceId, [next])).get(next);
        if (held !== undefined && held !== own) continue;
        if (!left || held === own) rename(key, id, next);
        if (!left) claimed.set(next, key);
        break;
      }
    }
  }
  return renames;
}
