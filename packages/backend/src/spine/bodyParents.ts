// What the parents of a version of a note's text are (note_body_edits.parent_keys, migration 307). The one place that knows the layout; a reader that wants
// the common version of two texts asks services/bodyLineage.ts and never looks at it.
//
//   parent_keys = [edit]                the version the edit's ops are made on; how far it can be trusted is the row's `parent_by` and `lands`.
//   parent_keys = [edit, ended, …]      besides: every version the save that made this one ENDED (their words were all on the writer's screen, or the
//                                       server merged them in whole; migration 325 decides which). Certain.
//                                       Which those are has one answer: services/bodyLineage.ts watchHeldVersions.
//   parent_keys = [edit, ended, …, INCOMPLETE_HOLD]
//                                       the same, and the saved text ALSO carries words only a version the save left standing has (typed on a view of two
//                                       versions). True ancestry, not the whole of it: for comparing and choosing only, never for an automatic merge.
//                                       Said by this entry, never worked out from `parent_by` or how many parents there are.
//
// The first element keeps the meaning it had when a row only had one, so the ops still replay on it and every reader of `parent_keys[1]` reads what it read.
// THE WIRE (spine/historyLayer.ts): an edit still travels with the first element only, in the form an earlier build takes; the others travel beside it in the
// page's `seenParents`, which a build without them ignores. So it syncs as before and only answers "no common version" more often. INCOMPLETE_HOLD travels
// as one of those others: it has the form of a version key and names no version, so a build that knows the parents and not this mark finds a parent it
// does not hold and follows none of the record.
import { UUID_SOURCE, isUuid } from "@onden/markdown";

/** The most versions one version can say it holds (a note with more heads than this records none). */
const MAX_SEEN_PARENTS = 32;
/** The most entries one page carries: past it they are left out (the receiver then finds no common version there, as before). */
export const MAX_SEEN_PER_PAGE = 5_000;

/** The versions a version of a note's text also holds, as it travels beside the pages of a transfer. */
export type SeenParents = { noteId: string; key: string; parents: string[] };

/** The entry that says a record is incomplete (the header). No text hashes to it, so no version is ever named so. */
const INCOMPLETE_HOLD = `b:${"0".repeat(64)}`;

/** What a save's version holds besides the one it was made on: the versions the save ended, and whether that is all it was made of. */
export type Holds = { versions: readonly string[]; incomplete: boolean };

/** The stored `parent_keys` of an edit made on `edit`, holding `holds` too. */
export function parentKeys(edit: string, holds?: Holds): string[] {
  const others = holds?.versions.length ? [...holds.versions, ...(holds.incomplete ? [INCOMPLETE_HOLD] : [])] : [];
  return others.length > MAX_SEEN_PARENTS ? [edit] : [edit, ...others];
}

/** The versions a row's version is known to come from: those it says it holds, else the one its ops are made on. `certain`: whether they can be believed
 *  (`guessed`: a parent found by its text while an earlier version holds the same text). `partial`: they can, but are not all it comes from. */
export function parentsOfRow(row: { parent_keys: readonly string[]; parent_by: string; lands: string; guessed: boolean }): { keys: string[]; certain: boolean; partial?: true } {
  const [edit, ...others] = row.parent_keys;
  const seen = others.filter((key) => key !== INCOMPLETE_HOLD);
  if (seen.length > 0) return { keys: seen, certain: true, ...(seen.length < others.length ? { partial: true as const } : {}) };
  return { keys: edit === undefined ? [] : [edit], certain: row.lands !== "merged" && row.parent_by !== "latest" && !row.guessed };
}

/** SQL over a note_body_edits row `e`: the same keys as parentsOfRow, for a walk. */
export const PARENT_KEYS_SQL = `CASE WHEN cardinality(e.parent_keys) > 1 THEN array_remove(e.parent_keys[2:], '${INCOMPLETE_HOLD}') ELSE e.parent_keys END`;

const VERSION_KEY = new RegExp(`^(s:${UUID_SOURCE}:\\d{1,15}:\\d{1,9}|[gb]:[0-9a-f]{64})$`);

/** Whether a page's `seenParents` is in its form (a page without the field has it: absent). */
export function seenParentsAreWellFormed(list: unknown): list is SeenParents[] | undefined {
  if (list === undefined) return true;
  return Array.isArray(list) && list.length <= MAX_SEEN_PER_PAGE && list.every((e: unknown) => {
    const s = e as Partial<SeenParents> | null;
    return typeof s === "object" && s !== null && Object.keys(s).length === 3 && typeof s.noteId === "string" && isUuid(s.noteId)
      && typeof s.key === "string" && VERSION_KEY.test(s.key) && Array.isArray(s.parents) && s.parents.length > 0 && s.parents.length <= MAX_SEEN_PARENTS
      && new Set(s.parents).size === s.parents.length && s.parents.every((p) => typeof p === "string" && VERSION_KEY.test(p) && p !== s.key);
  });
}
