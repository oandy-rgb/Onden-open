// The queue's part of sending recorded typing (typingSender.ts): whether this page has typing records at all, and the row that says
// "this note has typing to send". The row holds no request made in advance: what to send is asked of the typing record when the row's turn
// comes, so it goes after the note's create and whatever else was queued for it before. Loaded with the write queue: it imports
// only what the boot JS already has.

import { isTemporarySession } from "../temporarySession";

/** Whether an open note's words are kept in a typing record: wherever the browser has a database to keep it in, and never in a
 *  temporary session (it keeps nothing, even where `indexedDB` could not be taken away: lib/temporaryStorage.ts). The draft's own
 *  saves keep the words otherwise. */
export const RECORDS_TYPING: boolean = typeof indexedDB !== "undefined" && !isTemporarySession();

/** A note's text as an editor counts it: "\n" line breaks. Every typing record and its editors compare text this way. */
export const lines = (text: string): string => text.replaceAll("\r\n", "\n");

// (a PATCH naming no field of the note: a build that does not know the row sends it, the server changes nothing, and the record
// stays on the device until a page that does know it marks the note again)
const BODY = '{"typing_due":true}';

export const typingDueRequest = (noteId: string) => ({ method: "PATCH" as const, path: `/api/nodes/${noteId}`, body: BODY });

/** The note a queued write is such a row of; null for any other write. */
export function typingDueNote(write: { method: string; path: string; body?: string | null }): string | null {
  return write.method === "PATCH" && write.body === BODY ? write.path.slice(write.path.lastIndexOf("/") + 1) : null;
}
