// The door's checks of what a package's stamps say of their write: its count of parts (migration 260) and its generations (migration 262). Pure, over the package alone, shared by a snapshot page and a change bundle
// (spine/stampedImport.ts calls it before anything is written).
import { GENESIS_STAMP_ORIGIN, notesHungOn, sameGeneration } from "./stampedMerge/index.js";
import type { WireStamp } from "./snapshotSql.js";

/**
 * The count of parts every stamp carries (migration 260; stampedMerge/unit.ts `parts`; permanent-delete redesign §2.8 「一個號碼收齊才算握有」), checked at the door of a
 * snapshot page and a change bundle alike, over every stamp and head of the package:
 *   - a write that is not genesis says a whole number ≥ 1, genesis says none                       → "shape"
 *   - every stamp and head of one (origin, seq) says the same number                              → "clash"  (one write, two contents)
 *   - the package holds no more different units of one (origin, seq) than it says it wrote        → "shape"
 * A unit is (table, row, unit name). Not counted: a field's stamp that only copies its row's creation (no `saw`, no `meta`, the dot of a `*` of the same row in the
 * package; a row's stamps are never split between two packages: a row item carries them all, and a snapshot page does not end between the stamps of a row that is
 * not in its table, services/stampedSnapshot.ts readStampedPages): a node keeps such a copy beside a head (dbUnits.ts storeUnit) and the creation counts once. A field written in the creation's transaction looks the same
 * and is not counted either, so the count can only say too few, never refuse an honest package. The count is a column of type integer: above its range is "shape",
 * not the database's own error at the write.
 * Nor is a copy whose creation a `*` of another generation of its row in the package has seen: the merge of a row that hangs on two notes used to drop such a
 * creation and keep its copies, and a node that stored them sends them still; refusing its package would stop everything it writes afterwards. This is only for what is already stored: no write stores a copy without its creation (merge: rows.ts copyEnded; local writes: migration 355). What this node already holds of the same write, in any unit, is stampedImport.ts `storedPartsClash`.
 */
/** The largest count of parts a stamp can store (the column of the count, migration 260, is a PostgreSQL integer). */
const MAX_PARTS = 2_147_483_647;
export function partsProblem(stamps: Iterable<WireStamp>): { kind: "shape" | "clash"; why: string } | null {
  const said = new Map<string, number>();
  const units = new Map<string, Set<string>>();
  const stars = new Set<string>();
  const starsOfRow = new Map<string, WireStamp["heads"][number][]>();
  const all = [...stamps];
  for (const s of all) for (const w of [s, ...s.heads]) if (s.field === "*") {
    if (w.origin !== GENESIS_STAMP_ORIGIN) stars.add(`${w.origin}:${w.seq}|${s.label}|${s.rowKey}`);
    const row = `${s.label}|${s.rowKey}`;
    (starsOfRow.get(row) ?? starsOfRow.set(row, []).get(row)!).push(w as WireStamp["heads"][number]);
  }
  const generationsOf = (w: unknown) => { const { gen, gen_other: other } = w as { gen?: number; gen_other?: number | null }; return { gen, genOther: other ?? undefined }; };
  for (const s of all) for (const w of [s, ...s.heads]) {
    const parts = (w as { parts?: unknown }).parts;
    if (w.origin === GENESIS_STAMP_ORIGIN) {
      if (parts !== undefined && parts !== null) return { kind: "shape", why: "a value from before stamps says how many parts it wrote" };
      continue;
    }
    if (!Number.isSafeInteger(parts) || (parts as number) < 1 || (parts as number) > MAX_PARTS) return { kind: "shape", why: "a write does not say how many parts it wrote as a whole number from 1 to 2147483647" };
    const dot = `${w.origin}:${w.seq}`;
    const was = said.get(dot);
    if (was !== undefined && was !== parts) return { kind: "clash", why: `one write (${dot}) says it wrote ${was} parts and ${String(parts)} parts` };
    said.set(dot, parts as number);
    const copy = s.field !== "*" && Object.keys(w.saw ?? {}).length === 0 && (w.meta === null || w.meta === undefined) && (stars.has(`${dot}|${s.label}|${s.rowKey}`)
      || (starsOfRow.get(`${s.label}|${s.rowKey}`) ?? []).some((star) => !sameGeneration(generationsOf(star), generationsOf(w)) && ((star.saw ?? {})[w.origin] ?? -1) >= w.seq));
    if (!copy) (units.get(dot) ?? units.set(dot, new Set()).get(dot)!).add(`${s.label}\u0001${s.rowKey}\u0001${s.field}`);
  }
  for (const [dot, set] of units) if (set.size > said.get(dot)!) return { kind: "shape", why: `one write (${dot}) says it wrote ${said.get(dot)!} parts and the package holds ${set.size}` };
  return null;
}

/**
 * The generations every stamp carries (migration 262; stampedMerge/unit.ts `gen`, `genOther`; permanent-delete redesign §2.2, the owner's Q10), checked at the door
 * of a snapshot page and a change bundle alike, over every stamp and head: `gen` a whole number ≥ 1; `gen_other` a whole number ≥ 1 on a row that hangs on two
 * notes (dbUnits.ts `notesHungOn`) and null on every other. Only the form: a generation the receiver has not reached yet is kept and waits (§2.2 rule 2), never refused.
 */
/** Whether all that `genProblem` finds in `stamps` is what a file made before migration 324 says: a value from before stamps on a row of two notes without
 *  the second note's generation. Such a file is refused as older, not as damaged: making it again on an updated device gives one that is taken. */
export function madeBeforeSecondGeneration(stamps: WireStamp[]): boolean {
  const lacks = (s: WireStamp) => s.origin === GENESIS_STAMP_ORIGIN && notesHungOn(s.label) === 2 && (s as { gen_other?: unknown }).gen_other === null;
  return stamps.some(lacks) && genProblem(stamps.filter((s) => !lacks(s))) === null;
}

export function genProblem(stamps: Iterable<WireStamp>): string | null {
  for (const s of stamps) {
    const two = notesHungOn(s.label) === 2;
    for (const w of [s, ...s.heads]) {
      const { gen, gen_other: other } = w as { gen?: unknown; gen_other?: unknown };
      if (!Number.isSafeInteger(gen) || (gen as number) < 1) return "a write does not say which generation of its row it was made in";
      if (two ? !Number.isSafeInteger(other) || (other as number) < 1 : other !== null && other !== undefined)
        return two ? "a write of a row that hangs on two notes does not say the second note's generation" : "a write says the generation of a second note its row does not hang on";
    }
  }
  return null;
}
