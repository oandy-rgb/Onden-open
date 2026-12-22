import { useSyncExternalStore } from "react";
import { addToast } from "./appStore";
import { noteBodyEdits, writeErrors } from "./data";
import { registerModuleState } from "./moduleState";

// The lines typed in 「記一下」 and not yet in their note, one per note. The box beside the pane changes notes and closes
// with it (a link, back, ⇄, the note deleted), so the box does not own the text: a line stays with the note it was typed
// for, is there again when that note is, and goes nowhere else. In memory only: a reload empties it.

type QuickLine = { text: string; sending: boolean };
const EMPTY: QuickLine = { text: "", sending: false };

const lines = new Map<string, QuickLine>();
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };

function set(noteId: string, line: QuickLine): void {
  if (line.text === "" && !line.sending) lines.delete(noteId); else lines.set(noteId, line);
  for (const fn of listeners) fn();
}

export const useQuickLine = (noteId: string): QuickLine => useSyncExternalStore(subscribe, () => lines.get(noteId) ?? EMPTY);

export const typeQuickLine = (noteId: string, text: string): void => set(noteId, { text, sending: false });

/** Appends the note's line to its end through the normal note writer (optimistic, sent or durably queued, merged with
 *  edits made elsewhere). The line is let go only once the write is accepted or queued; a refusal is reported and keeps it. */
export async function sendQuickLine(noteId: string): Promise<void> {
  const { text, sending } = lines.get(noteId) ?? EMPTY;
  const line = text.trim();
  if (!line || sending) return;
  set(noteId, { text, sending: true });
  try {
    const result = await noteBodyEdits.appendToNote(noteId, line);
    set(noteId, EMPTY);
    if (result.status === "queued") addToast(writeErrors.queuedMessage(), "info");
  } catch (error) {
    // Emptied meanwhile (access to the workspace ended): the line is not brought back.
    if (lines.has(noteId)) set(noteId, { text, sending: false });
    writeErrors.report(error, addToast);
  }
}

registerModuleState({ name: "quickLines", scope: "workspace", clear: () => { lines.clear(); for (const fn of listeners) fn(); } });
