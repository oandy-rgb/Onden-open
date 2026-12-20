// The merge engine of the editor's side of a live-editing room: how this editor's own changes and the room's updates
// are put in one order. The session (session.ts) talks only to this interface, so another engine can replace the one below
// without touching the channel, permissions, saving or the cursors. The server has the mirror image
// (backend modules/collab/engine.ts).
//
// Engine A is @codemirror/collab: the editor keeps what the room has not seen yet as "unconfirmed" changes, moves them over each
// update the room sends, and takes the room's copy of its own updates as the confirmation. The rule of the protocol: the room's
// updates are taken ONE AT A TIME (see `receive`); the server rebases the same way. Engine B (an Eg-walker prototype,
// docs/research/eg-walker-bench/report.md) is a later change: it only has to answer the same four questions.

import { collab, getSyncedVersion, receiveUpdates, sendableUpdates } from "@codemirror/collab";
import type { ChangeSet, EditorState, Extension, Transaction } from "@codemirror/state";
import type { RoomUpdate } from "@onden/contract";


export interface CollabClientEngine {
  /** What the editor state needs to follow a room that is at `version` (the editor's text is the room's text at that version). */
  extension(start: { version: number; clientID: string }): Extension;
  /** The room version this editor has taken in. */
  confirmedVersion(state: EditorState): number;
  /** What this editor changed that the room does not have yet, in order, made against `confirmedVersion`; null when nothing. */
  unconfirmed(state: EditorState): readonly ChangeSet[] | null;
  /** The transaction that brings ONE update of the room into the editor: the room's change moved over this editor's
   *  unconfirmed ones (so a remote edit never moves what the person is typing or selecting), or, for the editor's own
   *  update, its confirmation. Dispatch it as is. */
  receive(state: EditorState, update: RoomUpdate<ChangeSet>): Transaction;
}

/** Engine A. */
export const collabEngineA: CollabClientEngine = {
  extension: ({ version, clientID }) => collab({ startVersion: version, clientID }),
  confirmedVersion: (state) => getSyncedVersion(state),
  unconfirmed(state) {
    const sendable = sendableUpdates(state);
    return sendable.length === 0 ? null : sendable.map((u) => u.changes);
  },
  receive: (state, update) => receiveUpdates(state, [update]),
};
