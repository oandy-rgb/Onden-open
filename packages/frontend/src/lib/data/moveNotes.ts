// What merges did not do as one side had it, by note: the server's list, sent with every sync answer (backend services/moveNotes.ts), so showing it asks for
// nothing. Kept on the device per account, so it is still there offline. Which of them the person has read: lib/moveNotesSeen.ts.
//
// Example: const notes = useMoveNotes(noteId); // [{ key, kind: "moved_twice", preview: "Alpha talks about…" }]
import { useCallback, useSyncExternalStore } from "react";
import type { MoveNote, NoteMoveNotes } from "@onden/contract";
import { getPref, PREFS, removePref, setPref } from "../prefs";
import { registerModuleState } from "../moduleState";

type ByNote = ReadonlyMap<string, readonly MoveNote[]>;

const NONE: readonly MoveNote[] = [];
let raw: string | null = null;
let known: ByNote | null = null;
const listeners = new Set<() => void>();
const tell = () => { for (const l of listeners) l(); };

function read(text: string): ByNote {
  try {
    const rows = JSON.parse(text) as unknown;
    return new Map((Array.isArray(rows) ? rows as NoteMoveNotes[] : []).filter((r) => Array.isArray(r?.notes)).map((r) => [r.note_id, r.notes]));
  } catch { return new Map(); } // unreadable: nothing is told until the server says
}

const stored = (): string => (raw ??= getPref(PREFS.moveNotes) ?? "[]");
const current = (): ByNote => (known ??= read(stored()));

/** The server's list, from a sync answer. An answer of an older server says nothing: what was known stays. */
export function takeMoveNotes(rows: readonly NoteMoveNotes[] | undefined): void {
  if (!rows) return;
  const text = JSON.stringify(rows);
  if (text === stored()) return;
  raw = text;
  known = null;
  setPref(PREFS.moveNotes, text);
  tell();
}

/** One note's, the same array until the server says otherwise. */
export function useMoveNotes(noteId: string | undefined): readonly MoveNote[] {
  const subscribe = useCallback((l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; }, []);
  return useSyncExternalStore(subscribe, () => (noteId ? current().get(noteId) : undefined) ?? NONE, () => NONE);
}

registerModuleState({ name: "moveNotes", scope: "workspace", clear: () => { removePref(PREFS.moveNotes); raw = known = null; tell(); } });
