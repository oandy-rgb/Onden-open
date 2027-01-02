// The merge engine of the editor's side of a live-editing room: how this editor's own changes and the room's updates are put together. The session
// (session.ts) talks only to `CollabClientEngine` and never reads what travels. The server has the mirror image (backend modules/collab/engine.ts).
// The engine is Eg-walker (engineEgWalker.ts).

import type { ChangeSet, EditorState, Extension, Transaction } from "@codemirror/state";
import type { CollabJoin, RoomUpdate } from "@onden/contract";
import type { ListGraph, LiveEdit, ReplicaSnapshot } from "@onden/markdown/replay";

/** The engines this page can follow: said when joining. */
export const FOLLOWED_ENGINES: readonly NonNullable<CollabJoin["engine"]>[] = ["eg-walker"];

/** The room's edits since a text the note holds: what this editor's typing record starts from if the room is lost
 *  (lib/data/typingRecord.ts). */
export interface TypingWindow {
  /** One update of the room, in its order, at `version`. */
  took(version: number, edit: unknown): void;
  /** The note holds `text`, the room's at `version`. */
  saved(version: number, text: string): void;
  /** A start that `unsent` (what `unconfirmed` gives) can be added to as well. Undefined: no record can be started from this room. */
  snapshot(unsent: readonly LiveEdit[]): ReplicaSnapshot | undefined;
}

export interface CollabClientEngine {
  /** `start` is the join's (CollabJoin `typing`, `typing_unstored`); `stored` is given only where the note holds the join's `doc`. */
  typingWindow(join: { start: unknown; stored?: { text: string; version: number } }): TypingWindow;
  /** What a leave record needs besides `unconfirmed`, which is not changes of text (lib/data/roomLeave.ts). */
  leaveGraph(state: EditorState): ListGraph;
  /** What the editor state needs to follow a room joined like this (the editor's text is the room's text at that version). */
  extension(join: { version: number; clientID: string; history?: unknown }): Extension;
  /** The room version this editor has taken in. */
  confirmedVersion(state: EditorState): number;
  /** What this editor changed that the room does not have yet, one per change and in order, as it is sent (made against
   *  `confirmedVersion`); null when nothing. Each says what it was made on, so a list can go up in several requests without the room's answer
   *  between them. */
  unconfirmed(state: EditorState): readonly unknown[] | null;
  /** The same changes as changes of text, one after another from the room's text at `confirmedVersion`: the form to compare texts with or to put
   *  positions through. What `unconfirmed` gives is only for sending, keeping as it is and counting: nothing but an engine and the room reads it.
   *  Empty when there are none. */
  unconfirmedChanges(state: EditorState): readonly ChangeSet[];
  /** Where a position of the room's text (at `confirmedVersion`) is in the editor's; null when it is not a position of that text. */
  fromRoom(state: EditorState): (pos: number) => number | null;
  /** Takes ONE update of the room. `transaction` brings it into the editor (dispatch it as is): the room's change placed around this editor's
   *  unconfirmed ones (so a remote edit never moves what the person is typing or selecting), or, for the editor's own update, its
   *  confirmation. `changes` is what the update did to the room's text. Throws when it cannot be taken: the editor leaves the room. */
  receive(state: EditorState, update: RoomUpdate<unknown>): { transaction: Transaction; changes: ChangeSet };
}

/** The engine a room said it runs. Its code (and the replay it uses) is downloaded when a room asks for it. Throws for a room that names none
 *  (CollabJoin `engine`). */
export const clientEngineFor = async (engine: CollabJoin["engine"]): Promise<CollabClientEngine> => {
  if (engine !== "eg-walker") throw new Error("the room runs an engine this page does not follow");
  return (await import("./engineEgWalker.js")).collabEngine;
};
