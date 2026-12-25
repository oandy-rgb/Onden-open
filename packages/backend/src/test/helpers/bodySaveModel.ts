// What a save of a note's body ends (spine/stampedMerge/README 「一次存檔結束哪些版本」), without a database: for the model (noteNodesModel.ts). The product
// does this in the database for every write of a body (migration 325: sync_body_unshown in sync_stamp_put_over);
// src/test/saveKeepsUndecidedVersion.integration.test.ts compares `wordsIn` with the SQL.
import { type Cell, type Json, type Stamp, type Unit, compareStamps, inWinnerOrder, isGenesis, sawHolds, sawOf } from "../../spine/stampedMerge/unit.js";
import type { BodyResolution } from "../../spine/stampedMerge/body.js";

/** Whether every line of `version` that is not blank is a line of `text`, in order (ends of lines trimmed): what `sync_words_in` answers. */
export function wordsIn(version: string, text: string): boolean {
  const lines = (t: string) => t.split("\n").map((l) => l.replace(/[ \t\r]+$/, ""));
  const hay = lines(text);
  let at = 0;
  for (const line of lines(version)) {
    if (line === "") continue;
    const found = hay.indexOf(line, at);
    if (found < 0) return false;
    at = found + 1;
  }
  return true;
}

/**
 * A save of `text` on a node that holds `local` and shows `view` of it (a person's write of the body unit). A view that merged the heads holds every version,
 * so they all end; otherwise a head stays unless its words are in the view or in `text`. `saw` counts per origin, so a kept head the new write's `saw` would
 * reach is written again with a new number of the writer (`nextSeq`, above every number given before) and a `saw` that replaces its old self.
 */
export function writeBody(local: Unit, stamp: Stamp, value: string, meta: Json, view: BodyResolution, nextSeq: () => number): Unit {
  // one head per text, the largest stamp: copies two nodes each wrote again come together
  const texts = new Map<string, Cell>();
  for (const c of local.slice(1)) {
    if (c.deleted || c.valueless || typeof c.value !== "string") continue;
    const held = texts.get(c.value);
    if (!held || compareStamps(c.stamp, held.stamp) > 0) texts.set(c.value, c);
  }
  // in the order the database writes them again (origin, then number)
  const stays = view.kind === "merged" ? [] : [...texts.values()].filter((c) => !wordsIn(c.value as string, view.text) && !wordsIn(c.value as string, value))
    .sort((a, b) => (a.stamp.origin === b.stamp.origin ? a.stamp.seq - b.stamp.seq : a.stamp.origin < b.stamp.origin ? -1 : 1));
  const replaced = local.filter((c) => !stays.includes(c));
  const write: Cell = { stamp, saw: sawOf(replaced), deleted: false, value, meta };
  // what the write and the heads written again replace: a kept head in its reach is written again in turn, until none is left
  const kept = [...stays];
  for (;;) {
    const i = kept.findIndex((c, n) => c === stays[n] && !isGenesis(c) && sawHolds(sawOf(replaced), c));
    if (i < 0) break;
    const old = stays[i]!;
    replaced.push(old);
    kept[i] = { ...old, stamp: { ...old.stamp, origin: stamp.origin, seq: nextSeq() }, saw: sawOf([old]) };
  }
  return inWinnerOrder([write, ...kept]);
}
