// Which note's list is open: the line above the note and a mark beside a paragraph both open it, and they do not know each other.
import { useSyncExternalStore } from "react";

let openFor: string | null = null;
const listeners = new Set<() => void>();

export function openMoveNotes(noteId: string | null): void {
  openFor = noteId;
  for (const l of listeners) l();
}

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const useMoveNotesOpen = (noteId: string): boolean => useSyncExternalStore(subscribe, () => openFor === noteId, () => false);
