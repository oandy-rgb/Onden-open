// THE entry for "which versions does this note have, and how is it settled" (backend services/noteConflicts.ts). A screen reads a view and hands back the
// view it showed with a choice; which writes the versions are, how they merge and what ends the mark are the server's. The mark itself is
// noteConflictMarks.ts. Settings › 資料與備份 also lists the notes (settings/NoteConflictsSetting.tsx).
//
// Choosing is online only and never queued: it is a choice about what the server holds now. Text not saved yet is saved first, before a view is read and
// before a choice is sent, so a view includes it; a choice over a view that is no longer true writes nothing and answers "changed".
//
// Example: const view = await noteConflicts.read(id); const done = await noteConflicts.resolve(view, "keep");
import { useEffect, useSyncExternalStore } from "react";
import { randomUUID } from "../uuid";
import { sendWrite } from "./onlineWrite";
import { reads } from "./reads";
import { drafts } from "./drafts";
import { syncForChange } from "./syncEngine";
import { hasPendingWrite } from "./writeQueue";
import { ApiError } from "../api";
import { targetIds, type TargetedWrite } from "../pendingWriteTargets";
import { t } from "../i18n";
import { WriteActionError } from "./writeErrors";
import { registerModuleState } from "../moduleState";
import type { NoteConflict, NoteConflictChoice, NoteConflictResolved, NoteConflictView } from "@onden/contract";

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

/** Save what is typed and not sent yet; refuses when the server does not have it (a choice made then could not include it). */
async function saveTyped(noteId: string): Promise<void> {
  if (!(await drafts.flush()) || (await hasPendingWrite((write: TargetedWrite) => targetIds(write, "node").includes(noteId)))) throw new WriteActionError(t("Your latest text has not reached the server yet. Try again in a moment."));
}

/** What the server holds after a write of ours: pulled now (its own echo is not announced), and the Settings list read again if it is on screen. */
function afterWrite(): void {
  syncForChange();
  if (state.loaded) void refresh();
}

export const noteConflicts = {
  refresh,
  /** The versions of `noteId` now, what is typed included. */
  async read(noteId: string): Promise<NoteConflictView> {
    await saveTyped(noteId);
    return reads.workspace.noteConflict(noteId);
  },
  /** Settle `view` (the one the person was shown). "changed": the note or its versions are no longer what it showed, so nothing was written. */
  async resolve(view: NoteConflictView, choice: NoteConflictChoice): Promise<NoteConflictResolved | "changed"> {
    await saveTyped(view.note_id);
    // the same choice over the same view is one operation: a retry after a lost answer is answered once
    const operation = `${view.note_id}:${view.token}:${JSON.stringify(choice)}`;
    const key = keys.get(operation) ?? randomUUID();
    keys.set(operation, key);
    try {
      const result = await sendWrite<NoteConflictResolved | { deduped: true }>("POST", `/api/sync/conflicts/${encodeURIComponent(view.note_id)}/resolve`, { token: view.token, choice }, key);
      keys.delete(operation);
      afterWrite();
      return "resolved" in result ? result : { resolved: true, undo_event_id: null };
    } catch (error) {
      if (error instanceof ApiError && error.code === "conflict_changed") { keys.delete(operation); return "changed"; }
      throw error;
    }
  },
  /** Take back the text and title a choice wrote (an ordinary undo: what was written since stays, or it is refused). */
  async undo(noteId: string, eventId: string): Promise<void> {
    await saveTyped(noteId);
    await sendWrite("POST", `/api/events/${encodeURIComponent(eventId)}/restore`, {});
    afterWrite();
  },
};

/** The list, read once when first used (and when `online` turns on). */
export function useNoteConflicts(online = true): State {
  const snapshot = useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, () => state, () => state);
  useEffect(() => { if (online) void refresh(); }, [online]);
  return snapshot;
}
