// The note editors that are open register how to insert text at their caret, so an action started from a menu
// or dialog (a citation, a link, 「放進筆記」) lands where the writer was, not at the end of the note. Side by
// side, two editors can be open: the one in use is asked first, then any other that shows the same note.

/** `endIfNoCaret`: the writer never put the caret in the text (it is still at the very start), so the text goes at the end. */
export type InsertOptions = { endIfNoCaret?: boolean };
/** True only when the text went into the editor: a side that is reading the note, or whose editor has not loaded, has no caret. */
type Inserter = (text: string, options?: InsertOptions) => boolean;
type Entry = { nodeId: string; insert: Inserter; inUse: boolean };
const open = new Set<Entry>();

/** Called by an open editor (`inUse`: it is the side commands go to); returns the unregister function. */
export function registerNoteEditor(nodeId: string, insert: Inserter, inUse: boolean): () => void {
  const entry = { nodeId, insert, inUse };
  open.add(entry);
  return () => { open.delete(entry); };
}

/** Insert at the caret of `nodeId`'s open editor. False when no editor of it took the text. */
export function insertIntoNoteEditor(nodeId: string, text: string, options?: InsertOptions): boolean {
  const mine = [...open].filter((entry) => entry.nodeId === nodeId);
  return [...mine.filter((entry) => entry.inUse), ...mine.filter((entry) => !entry.inUse)]
    .some((entry) => entry.insert(text, options));
}
