// The merge engine of the editor's side of a live-editing room: how this editor's own changes and the room's updates are put together. The session
// (session.ts) talks only to `CollabClientEngine` and never reads what travels, so it does not know which engine runs: the room says at join
// (`clientEngineFor`). The server has the mirror image (backend modules/collab/engine.ts).
//
// Engine A is @codemirror/collab: the editor keeps what the room has not seen yet as "unconfirmed" changes, moves them over each update the room
// sends, and takes the room's copy of its own updates as the confirmation. The rule of that protocol: the room's updates are taken ONE AT A TIME
// (see `receive`); the server rebases the same way.
//
// Engine B is Eg-walker (the server's default, engineEgWalker.ts).

import { collab, getSyncedVersion, receiveUpdates, sendableUpdates } from "@codemirror/collab";
import { ChangeSet, type EditorState, type Extension, type Transaction } from "@codemirror/state";
import type { CollabJoin, RoomUpdate } from "@onden/contract";
import type { ListGraph, LiveEdit, ReplicaSnapshot } from "@onden/markdown/replay";

/** The engines besides A this page can follow: said when joining. */
export const FOLLOWED_ENGINES: readonly NonNullable<CollabJoin["engine"]>[] = ["eg-walker"];

/** The room's edits since a text the note holds: what this editor's typing record starts from if the room is lost
 *  (lib/data/typingRecord.ts). Engine B only. */
export interface TypingWindow {
  /** One update of the room, in its order, at `version`. */
  took(version: number, edit: unknown): void;
  /** The note holds `text`, the room's at `version`. */
  saved(version: number, text: string): void;
  /** A start that `unsent` (what `unconfirmed` gives) can be added to as well. Undefined: no record can be started from this room. */
  snapshot(unsent: readonly LiveEdit[]): ReplicaSnapshot | undefined;
}

export interface CollabClientEngine {
  /** An editor stays in the room through a broken connection: what it typed meanwhile is placed when it is back, and is on the device as a
   *  record in case it is not. Absent: the session ends and the text goes back to ordinary saving. */
  readonly staysThroughBreaks?: true;
  /** Each of `unconfirmed` says what it was made on, so a list can go up in several requests without the room's answer between them. */
  readonly splits?: true;
  /** `start` is the join's (CollabJoin `typing`, `typing_unstored`); `stored` is given only where the note holds the join's `doc`. */
  typingWindow?(join: { start: unknown; stored?: { text: string; version: number } }): TypingWindow;
  /** What a leave record needs besides `unconfirmed` where that list is not changes of text; undefined where it is (lib/data/roomLeave.ts). */
  leaveGraph(state: EditorState): ListGraph | undefined;
  /** What the editor state needs to follow a room joined like this (the editor's text is the room's text at that version). */
  extension(join: { version: number; clientID: string; history?: unknown }): Extension;
  /** The room version this editor has taken in. */
  confirmedVersion(state: EditorState): number;
  /** What this editor changed that the room does not have yet, one per change and in order, as it is sent (made against
   *  `confirmedVersion`); null when nothing. */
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

export const positions = (mine: ChangeSet | null, length: number) => (pos: number) => (pos > length ? null : mine ? mine.mapPos(pos, -1) : pos);
export const composed = (changes: readonly ChangeSet[]) => (changes.length === 0 ? null : changes.reduce((all, c) => all.compose(c)));

/** Engine A. */
const collabEngineA: CollabClientEngine = {
  leaveGraph: () => undefined,
  extension: ({ version, clientID }) => collab({ startVersion: version, clientID }),
  confirmedVersion: (state) => getSyncedVersion(state),
  unconfirmed(state) {
    const sendable = sendableUpdates(state);
    return sendable.length === 0 ? null : sendable.map((u) => u.changes.toJSON());
  },
  unconfirmedChanges: (state) => sendableUpdates(state).map((u) => u.changes),
  fromRoom(state) {
    const mine = composed(collabEngineA.unconfirmedChanges(state));
    return positions(mine, mine ? mine.length : state.doc.length);
  },
  receive(state, update) {
    const changes = ChangeSet.fromJSON(update.changes);
    return { transaction: receiveUpdates(state, [{ clientID: update.clientID, changes }]), changes };
  },
};

/** The engine a room said it runs. Engine B's code (and the replay it uses) is downloaded when a room asks for it, so a page in an engine A room
 *  does not carry it. */
export const clientEngineFor = async (engine: CollabJoin["engine"]): Promise<CollabClientEngine> =>
  (engine === "eg-walker" ? (await import("./engineEgWalker.js")).collabEngineB : collabEngineA);
