// Which notes hold two versions nobody has chosen between, as the ids a screen marks: sent with every sync answer (services/sync/delta.ts), so a note says
// so without a request of its own. The definition is spine/noteConflicts.ts; a body shown merged is none (shownBody.ts kind 'merged').
//
// Contract: noteConflictIds(ws, readable) → the ids among `readable`, sorted. Two queries when no note holds a second version; with some, each held unit is read once.
// Example: delta.note_conflicts = await noteConflictIds(workspaceId, readableSet);
import { conflictedNotes } from "../spine/noteConflicts.js";
import { shownBodyKinds } from "./shownBody.js";

/** The notes (among `noteIds`, or all) whose body heads merged cleanly: not a conflict, read here because spine may not read the projection. */
export async function mergedBodies(workspaceId: string, noteIds?: readonly string[]): Promise<Set<string>> {
  return new Set([...(await shownBodyKinds(workspaceId, noteIds))].filter(([, kind]) => kind === "merged").map(([id]) => id));
}

export async function noteConflictIds(workspaceId: string, readable: ReadonlySet<string>): Promise<string[]> {
  // every note's heads are read once: which bodies are merged is one query, asked first
  const held = await conflictedNotes(workspaceId, undefined, { mergedBodies: await mergedBodies(workspaceId) });
  return [...held.keys()].filter((id) => readable.has(id)).sort();
}
