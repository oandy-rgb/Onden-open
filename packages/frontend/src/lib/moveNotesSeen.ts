// Which merge notes (lib/data moveNotes) this account has read, kept per account (lib/accountPrefStore, pref key "moveNotesSeen"), so one read on the phone is
// gone on the desktop. The newest MAX_KEYS are kept: the server tells of a merge for 30 days only. Two devices' lists are joined, never replaced.
//
// Example: const unread = useUnreadMoveNotes(noteId); markMoveNotesRead(unread);
import { useMemo } from "react";
import type { MoveNote } from "@onden/contract";
import { createAccountPref } from "./accountPrefStore";
import { useMoveNotes } from "./data";
import { PREFS } from "./prefs";
import { useSyncedPref } from "./syncedPrefStore";

/** The server's bound too (backend services/actorPrefs.ts, which alone says how long a key may be: the keys come from the server). */
const MAX_KEYS = 500;

function parseMoveNotesSeen(value: unknown): readonly string[] | null {
  return Array.isArray(value) && value.every((key) => typeof key === "string" && key.length > 0) ? (value as string[]).slice(-MAX_KEYS) : null;
}

const seen = createAccountPref<readonly string[]>({
  serverKey: "moveNotesSeen",
  follows: "account", // read once, on whichever screen
  copy: PREFS.moveNotesSeen,
  parse: parseMoveNotesSeen,
  merge: (theirs, mine) => [...new Set([...(theirs ?? []), ...mine])].slice(-MAX_KEYS),
});

export function markMoveNotesRead(notes: readonly MoveNote[]): void {
  seen.store.save([...new Set([...(seen.store.get().value ?? []), ...notes.map((n) => n.key)])].slice(-MAX_KEYS));
}

/** The note's merge notes this account has not read, the same array until one of the two lists changes. */
export function useUnreadMoveNotes(noteId: string | undefined): readonly MoveNote[] {
  const notes = useMoveNotes(noteId);
  const { value } = useSyncedPref(seen.store, seen.bound);
  return useMemo(() => notes.filter((n) => !value?.includes(n.key)), [notes, value]);
}
