// What the parents of a version of a note's text are (note_body_edits.parent_keys, migration 307). The one place that knows the layout; a reader that wants
// the common version of two texts asks services/bodyLineage.ts and never looks at it.
//
//   parent_keys = [edit]                the version the edit's ops are made on; how far it can be trusted is the row's `parent_by` and `lands`.
//   parent_keys = [edit, seen, …]       besides: the versions whose whole content this one holds, as the node that minted it saw (a save over a view of two
//                                       versions: those it ended; a save the server merged cleanly: the version it was merged with). Certain.
//                                       Which those are has one answer: services/bodyLineage.ts watchHeldVersions.
//
// The first element keeps the meaning it had when a row only had one, so the ops still replay on it and every reader of `parent_keys[1]` reads what it read.
// THE WIRE (spine/historyLayer.ts): an edit still travels with the first element only, in the form an earlier build takes; the others travel beside it in the
// page's `seenParents`, which an earlier build ignores. So a node without them syncs as before and only answers "no common version" more often.
import { UUID_SOURCE, isUuid } from "@onden/markdown";

/** The most versions one version can say it holds (a note with more heads than this records none). */
const MAX_SEEN_PARENTS = 32;
/** The most entries one page carries: past it they are left out (the receiver then finds no common version there, as before). */
export const MAX_SEEN_PER_PAGE = 5_000;

/** The versions a version of a note's text also holds, as it travels beside the pages of a transfer. */
export type SeenParents = { noteId: string; key: string; parents: string[] };

/** The stored `parent_keys` of an edit made on `edit`, holding `seen` too. */
export const parentKeys = (edit: string, seen: readonly string[]): string[] => (seen.length > MAX_SEEN_PARENTS ? [edit] : [edit, ...seen]);

/** The versions a row's version is known to come from: those it says it holds, else the one its ops are made on. `certain`: whether they can be believed
 *  (`guessed`: a parent found by its text while an earlier version holds the same text). */
export function parentsOfRow(row: { parent_keys: readonly string[]; parent_by: string; lands: string; guessed: boolean }): { keys: string[]; certain: boolean } {
  const [edit, ...seen] = row.parent_keys;
  if (seen.length > 0) return { keys: seen, certain: true };
  return { keys: edit === undefined ? [] : [edit], certain: row.lands !== "merged" && row.parent_by !== "latest" && !row.guessed };
}

/** SQL over a note_body_edits row `e`: the same keys as parentsOfRow, for a walk. */
export const PARENT_KEYS_SQL = "CASE WHEN cardinality(e.parent_keys) > 1 THEN e.parent_keys[2:] ELSE e.parent_keys END";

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
