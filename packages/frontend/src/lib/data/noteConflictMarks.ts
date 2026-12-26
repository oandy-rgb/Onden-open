// Which notes hold two versions nobody has chosen between, as the line above a note reads it: a set of ids the server sends with every sync answer
// (backend services/noteConflictMarks.ts), so showing it asks for nothing. Kept on the device per account, so it is still there offline.
// Everything else about the versions (reading them, choosing) is lib/data/noteConflicts.ts.
//
// Example: const two = useHasTwoVersions(noteId);
import { useCallback, useSyncExternalStore } from "react";
import { getPref, PREFS, removePref, setPref } from "../prefs";
import { registerModuleState } from "../moduleState";

let marked: ReadonlySet<string> | null = null;
const listeners = new Set<() => void>();

function stored(): ReadonlySet<string> {
  try {
    const ids = JSON.parse(getPref(PREFS.noteConflictMarks) ?? "[]") as unknown;
    return new Set(Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : []);
  } catch { return new Set(); } // unreadable: nothing is marked until the server says
}

const current = (): ReadonlySet<string> => (marked ??= stored());

/** The server's list, from a sync answer. An answer of an older server says nothing: what was known stays. */
export function takeNoteConflictMarks(ids: readonly string[] | undefined): void {
  if (!ids) return;
  const known = current();
  if (ids.length === known.size && ids.every((id) => known.has(id))) return;
  marked = new Set(ids);
  setPref(PREFS.noteConflictMarks, JSON.stringify(ids));
  for (const l of listeners) l();
}

export function useHasTwoVersions(noteId: string): boolean {
  const subscribe = useCallback((l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; }, []);
  return useSyncExternalStore(subscribe, () => current().has(noteId), () => false);
}

registerModuleState({ name: "noteConflictMarks", scope: "workspace", clear: () => { removePref(PREFS.noteConflictMarks); marked = null; for (const l of listeners) l(); } });
