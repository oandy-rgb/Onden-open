// The notes two devices changed without seeing each other (backend services/noteConflicts.ts), and keeping the version this device shows. Settings › 資料與備份 lists
// them only while there is one (settings/NoteConflictsSetting.tsx reads the list when it is drawn, and draws nothing while it is empty).
//
// Keeping is online only and never queued: it is a person's choice about what the server shows now, and a queued one could run after the conflict changed. A retry
// after a lost response sends the same key (the server answers it once). The list is read again after every keep, whatever the answer.
//
// Example: const { notes } = useNoteConflicts(); await noteConflicts.keepShown(notes[0].note_id);
import { useEffect, useSyncExternalStore } from "react";
import { randomUUID } from "../uuid";
import { sendWrite } from "./onlineWrite";
import { reads } from "./reads";
import { registerModuleState } from "../moduleState";
import type { NoteConflict } from "@onden/contract";

type State = { notes: readonly NoteConflict[]; loaded: boolean };
let state: State = { notes: [], loaded: false };
let inFlight: Promise<void> | null = null;
const listeners = new Set<() => void>();
const keys = new Map<string, string>();

function set(next: State): void {
  state = next;
  for (const l of listeners) l();
}

/** Read the list again from the server. A failed read keeps what was known (the row stays as it was). */
function refresh(): Promise<void> {
  // started inside a promise: a read that throws before it is sent is a failed read like any other
  inFlight ??= Promise.resolve().then(() => reads.workspace.noteConflicts<NoteConflict>())
    // an answer that is not a list (a server too old to have the route, a stubbed one) lists nothing: the row stays hidden
    .then((notes) => set({ notes: Array.isArray(notes) ? notes : [], loaded: true }), () => undefined)
    .finally(() => { inFlight = null; });
  return inFlight;
}

registerModuleState({
  name: "noteConflicts", scope: "workspace",
  clear: () => { inFlight = null; keys.clear(); set({ notes: [], loaded: false }); },
});

export const noteConflicts = {
  refresh,
  /** Keep the version of `noteId` this device shows (a person's write; the server records it in the note's history). Resolves with how many parts were kept
   *  (0: nothing left to choose); rejects as any online write does (writeErrors). */
  async keepShown(noteId: string): Promise<number> {
    const key = keys.get(noteId) ?? randomUUID();
    keys.set(noteId, key);
    try {
      const result = await sendWrite<{ kept: number } | { deduped: true }>("POST", `/api/sync/conflicts/${encodeURIComponent(noteId)}/keep-shown`, { shown: state.notes.find((n) => n.note_id === noteId)?.shown }, key);
      keys.delete(noteId);
      return "kept" in result ? result.kept : 0;
    } finally {
      await refresh();
    }
  },
};

/** The list, read once when first used (and when `online` turns on). */
export function useNoteConflicts(online = true): State {
  const snapshot = useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, () => state, () => state);
  useEffect(() => { if (online) void refresh(); }, [online]);
  return snapshot;
}
