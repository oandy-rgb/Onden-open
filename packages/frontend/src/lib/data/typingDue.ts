// The queue's part of sending recorded typing (typingSender.ts): the build constant that turns it on, and the row that says "this
// note has typing to send". The row holds no request made in advance: what to send is asked of the typing record when the row's turn
// comes, so it goes after the note's create and whatever else was queued for it before. Loaded with the write queue: no imports.

/** Whether recorded typing is sent. Off: nothing makes such a row and the sender is not in the build. */
export const SENDS_TYPING: boolean = false;

// (a PATCH naming no field of the note: a build that does not know the row sends it, the server changes nothing, and the record
// stays on the device until a page that does know it marks the note again)
const BODY = '{"typing_due":true}';

export const typingDueRequest = (noteId: string) => ({ method: "PATCH" as const, path: `/api/nodes/${noteId}`, body: BODY });

/** The note a queued write is such a row of; null for any other write. */
export function typingDueNote(write: { method: string; path: string; body?: string | null }): string | null {
  return write.method === "PATCH" && write.body === BODY ? write.path.slice(write.path.lastIndexOf("/") + 1) : null;
}
