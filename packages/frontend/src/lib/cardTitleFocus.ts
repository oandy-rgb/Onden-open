// A card created by clicking the board opens with its title ready for typing.
// The creator names the card before it exists on the board; the card claims
// the request when it mounts (or right away if it is already there).
// A note created from a note's menu (「在裡面新增」) does the same with the
// editor's title field: one request channel per surface, so a board card and
// the editor never claim each other's request. A note made with a title or a
// body already is typed into at the end of its body: a third channel.
// Putting the focus in a title field and keeping it there: lib/titleFieldFocus.ts, loaded with the fields.

function titleFocusChannel(event: string) {
  let pending: string | null = null;
  return {
    request(nodeId: string): void {
      pending = nodeId;
      window.dispatchEvent(new CustomEvent(event, { detail: nodeId }));
    },
    /** A request for `nodeId` is waiting to be claimed. */
    waiting: (nodeId: string): boolean => pending === nodeId,
    /** True once for the node that was asked for; later calls return false. */
    claim(nodeId: string): boolean {
      if (pending !== nodeId) return false;
      pending = null;
      return true;
    },
    onRequest(listener: (nodeId: string) => void): () => void {
      const handler = (e: Event) => listener((e as CustomEvent<string>).detail);
      window.addEventListener(event, handler);
      return () => window.removeEventListener(event, handler);
    },
  };
}

const card = titleFocusChannel("onden-focus-card-title");
const note = titleFocusChannel("onden-focus-note-title");
const body = titleFocusChannel("onden-focus-note-body");

export const requestCardTitleFocus = card.request;
export const claimCardTitleFocus = card.claim;
export const onCardTitleFocusRequest = card.onRequest;

/** The editor's title field takes focus when it shows `nodeId` next. */
export const requestNoteTitleFocus = note.request;
export const claimNoteTitleFocus = note.claim;
export const onNoteTitleFocusRequest = note.onRequest;

/** The editor takes focus at the end of `nodeId`'s body when it shows it next. */
export const requestNoteBodyFocus = body.request;
export const claimNoteBodyFocus = body.claim;
export const noteBodyFocusWaiting = body.waiting;
export const onNoteBodyFocusRequest = body.onRequest;
