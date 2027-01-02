// The editor's side of the merge engine (engine.ts has the interface): Eg-walker. Each change goes up as an edit that says which edits it was made
// on, the room forwards it, and every copy merges the same edits into the same text (@onden/markdown/replay, the same code the server runs).
// Loaded only when a room is joined.

import { ChangeSet, StateEffect, StateField, Text, Transaction, type EditorState } from "@codemirror/state";
import { liveEditOf, Replica, StoredWindow, type EditOp, type LiveEdit, type ReplicaSnapshot } from "@onden/markdown/replay";
import type { CollabClientEngine, TypingWindow } from "./engine.js";

type Walked = {
  clientID: string;
  version: number;
  /** The room's edits and nothing else, as the room holds them; `length` is its text's. */
  room: Replica;
  length: number;
  /** The room's edits and this editor's pending ones: kept only while something is pending and the room has said something else meanwhile.
   *  `inMine`: how many of `pending` it holds. */
  mine: Replica | null;
  inMine: number;
  /** This editor's edits the room has not given back. */
  pending: readonly LiveEdit[];
  /** What the next edit made here is made on. */
  heads: readonly string[];
  /** This editor's edits are numbered from 1. */
  made: number;
};

const taken = StateEffect.define<Walked>();

const walked = StateField.define<Walked | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(taken)) return effect.value;
    if (!value || !tr.docChanged) return value;
    const made = value.made + 1;
    const edit = liveEditOf(value.clientID, made, value.heads, tr.changes, tr.startState.doc);
    return { ...value, made, heads: [edit.id], pending: [...value.pending, edit] };
  },
});

const followed = (state: EditorState): Walked => {
  const value = state.field(walked);
  if (!value) throw new Error("not in a room");
  return value;
};

const changeSetOf = (ops: readonly EditOp[], length: number): ChangeSet =>
  ChangeSet.of(ops.map(([pos, del, ins]) => ({ from: pos, to: pos + del, insert: Text.of(ins.split("\n")) })), length);

function take(replica: Replica, edit: LiveEdit): EditOp[] {
  const result = replica.add([edit]);
  if (!result.ok) throw new RangeError(result.reason);
  return result.ops[0]!;
}

/** The editor's record of typing starts where the room says: a stored text and the edits since (`start`). `stored`: the text after the
 *  last of them, where the note holds that one too. */
const typingWindow = ({ start, stored }: { start: unknown; stored?: { text: string; version: number } }): TypingWindow =>
  new StoredWindow(start as ReplicaSnapshot, stored);

const positions = (mine: ChangeSet | null, length: number) => (pos: number) => (pos > length ? null : mine ? mine.mapPos(pos, -1) : pos);
const composed = (changes: readonly ChangeSet[]) => (changes.length === 0 ? null : changes.reduce((all, c) => all.compose(c)));

export const collabEngine: CollabClientEngine = {
  typingWindow,
  leaveGraph(state) {
    const { made, heads } = followed(state);
    return { shown: collabEngine.unconfirmedChanges(state).map((c) => c.toJSON()), made, heads: [...heads] };
  },
  extension: ({ version, clientID, history }) =>
    walked.init((state) => {
      const room = new Replica(history as ReplicaSnapshot, { follower: true });
      return { clientID, version, room, length: state.doc.length, mine: null, inMine: 0, pending: [], heads: room.heads, made: 0 };
    }),
  confirmedVersion: (state) => followed(state).version,
  unconfirmed(state) {
    const { pending } = followed(state);
    return pending.length === 0 ? null : pending;
  },
  unconfirmedChanges(state) {
    const { room, pending, length } = followed(state);
    if (pending.length === 0) return [];
    // What the pending edits do on top of the room's text is the replica's to say: moving the typed changes over the room's
    // would not place two inserts at one point as the replica does.
    const copy = new Replica(room.snapshot(), { follower: true, moves: false });
    let at = length;
    return pending.map((edit) => {
      const change = changeSetOf(take(copy, edit), at);
      at = change.newLength;
      return change;
    });
  },
  fromRoom(state) {
    return positions(composed(collabEngine.unconfirmedChanges(state)), followed(state).length);
  },
  receive(state, update) {
    const value = followed(state);
    const edit = update.changes as LiveEdit;
    const own = update.clientID === value.clientID;
    let { mine, inMine, pending, heads } = value;
    let here: ChangeSet | null = null;
    if (own && pending[0]?.id !== edit.id) throw new RangeError("an edit of this editor that it is not waiting for");
    // The copy with this editor's edits starts from the room's before this one goes into it.
    if (!own && pending.length > 0) {
      if (!mine) { mine = new Replica(value.room.snapshot(), { follower: true, moves: false }); inMine = 0; }
      while (inMine < pending.length) take(mine, pending[inMine++]!);
    }
    const changes = changeSetOf(take(value.room, edit), value.length);
    if (own) {
      if (mine) { if (inMine > 0) inMine--; else take(mine, edit); }
      pending = pending.slice(1);
    } else {
      here = mine ? changeSetOf(take(mine, edit), state.doc.length) : changes;
      heads = [...heads.filter((h) => !edit.parents.includes(h)), edit.id];
    }
    if (pending.length === 0) { mine = null; inMine = 0; }
    const next: Walked = { ...value, version: value.version + 1, length: changes.newLength, mine, inMine, pending, heads };
    const transaction = state.update({
      ...(here ? { changes: here, selection: state.selection.map(here, -1) } : {}),
      effects: taken.of(next),
      annotations: [Transaction.addToHistory.of(false), Transaction.remote.of(true)],
      filter: false,
    });
    return { transaction, changes };
  },
};
