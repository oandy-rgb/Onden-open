// The open note's draft, as one name for everything outside the data layer
// (A2): reading it, typing, saving and flushing it, sessions, remote changes
// and rewrites. The work is in draftActions.ts; the getters read its exports
// when used (so a test that fakes part of draftActions loads fine).
import type { ContentNode } from "../api";
import * as actions from "./draftActions";

const rewriting = () => import("./draftRewrite");
/** Fetched ahead for offline (lib/offlineWarmup.ts): a split made offline rewrites the note. */
export const loadDraftRewrite = (): Promise<unknown> => rewriting();

export const drafts = {
  get useSnapshot() { return actions.useDraftSnapshot; },
  /** Join a loaded note; release the returned lease on unmount. */
  get join() { return actions.joinDraft; },
  /** The editor's unsaved title and text for `nodeId`, or null when it isn't open. */
  get read() { return actions.readOverviewDraft; },
  /** The newest body this page has for `nodeId`, an open editor's or a live-editing room's still being left; null for none. */
  get body() { return actions.bodyOnThisPage; },
  /** Start editing a note: its draft session. */
  get beginSession() { return actions.beginNoteSession; },
  get type() { return actions.typeIntoDraft; },
  get save() { return actions.saveDraft; },
  get saveBody() { return actions.saveNoteBody; },
  /** Send the pending save now; resolves false if it could not be saved. */
  get flush() { return actions.flushPendingSave; },
  /** Typed words of `nodeId` the server has not taken: no room takes the note meanwhile. Right after `typingOpened` and `flush`. */
  get unsentTyping() { return actions.roomSeam.unsentTyping; },
  get typingOpened() { return actions.roomSeam.typingOpened; },
  /** Before reading the server's copy of the note `nodeId`: its edits are sent and answered; false when one was refused. */
  get settle() { return actions.settleNoteSaves; },
  /** Before deleting the note `nodeId`: its unsent edits enter the write order now, ahead of the delete (no waiting). */
  get sendEditsNow() { return actions.sendNoteEditsNow; },
  /** Change the saved body of a note (open or not) through one edit function. */
  get editText() { return actions.editNoteText; },
  beginRewrite: (node: ContentNode) => rewriting().then((m) => m.beginBodyRewrite(node)),
  /** The newest body this tab had the server accept for `nodeId` (undefined: never saved here). */
  get acceptedBody() { return actions.ownAcceptedBody; },
  get applyRemote() { return actions.applyRemoteNode; },
  /** The editor opened or closed an IME composition: outside text waits for its end. */
  get composing() { return actions.setEditorComposing; },
  get queuedOutcome() { return actions.queuedDraftOutcome; },
  get reset() { return actions.resetDraftForNode; },
  restore: (nodeId: string, run: () => Promise<ContentNode | void>) => rewriting().then((m) => m.restoreOverviewDraft(nodeId, run)),
  get prepareExit() { return actions.prepareEditorForExit; },
  /** The sign-out is granted: a shared note's text leaves this device, unless it holds unstored words of this person. */
  get signedOut() { return actions.forgetStoredRoomText; },
  /** Before a page reload that is not a sign-out: only text that lives in memory alone blocks it. */
  get prepareReload() { return actions.prepareEditorForReload; },
};
