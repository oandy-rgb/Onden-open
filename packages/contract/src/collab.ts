// The live-editing channel (experiment, off by default): what the browser and the server say to each other
// about one note's room. Pure types, like the rest of this package. docs/architecture/realtime-collab.md.
//
// `changes` is the engine's own form, read only by the two sides of that engine. Engine A (the default): a CodeMirror ChangeSet as `toJSON()`
// gives it. Engine B: one edit, `{ id, parents, ops }` (@onden/markdown/replay LiveEdit).
// The browser takes the room's updates ONE AT A TIME (the room rebases the same way, modules/collab/engine.ts), never a frame
// folded into one change: that is part of the protocol, not a detail.
// A `client_id` is issued by the server at join and tells one open editor from another: the server maps it to the
// signed-in person, so an update can never be written under someone else's name.

/** One update in the room's order, whatever type the side keeps its changes in (a ChangeSet in the editor and the room). `clientID`
 *  is the editor that made it, or `external` for a save that came from another path. */
export type RoomUpdate<Changes> = { clientID: string; changes: Changes };

type CollabUpdate = { client_id: string; changes: unknown };

/** The person at the other end, as the others see them: a name and one of a few colour slots (0–5), never an id. */
export type CollabParticipant = { client_id: string; name: string; slot: number; can_edit: boolean };

/** Where a person's caret and selection are, in the room's text at `version`. */
export type CollabCursor = { client_id: string; version: number; anchor: number; head: number };

export type CollabJoin = {
  client_id: string;
  /** The room's version and its whole text at that version. */
  version: number;
  doc: string;
  /** False for a person who may read but not edit the note: they see everything and send nothing. */
  can_edit: boolean;
  participants: CollabParticipant[];
  /** Absent: engine A. `eg-walker` (engine B): the room's updates carry each edit with the ids it was made on, and `history` is what the room
   *  holds of them (the engine's own form). Sent only to a page that listed it in the join's `engines`. */
  engine?: "eg-walker";
  history?: unknown;
  /** Engine B: `doc` is a text the note holds, and this is what it holds of each writer in `history` and of this editor. `epoch`: this one
   *  making of the room. `taken`: how many of the writer's edits the note's versions record. A later one may
   *  be in the note's text already, or not be stored yet, so `taken` alone does not decide whether to send one again: a save that carries `typing`
   *  (backend services/typingDelivery.ts) leaves that to the server. `born`: the day the
   *  writer was made (backend spine/typingMarks.ts). `start`: where a record of this editor's typing begins (the engine's own form, as
   *  `history`): a text the note holds and the room's edits since, going back at least as far as the room still takes a new edit from.
   *  Absent: not to be used as the start of a record of this editor's typing. */
  typing?: CollabTypingStart;
  /** Engine B: the same where `doc` is NOT yet a text the note holds (typing waits to be stored). `start` still begins at one, so a page that
   *  loses this room can record the words it was given under the writers who typed them. A field of its own: a page that takes `typing`
   *  takes `doc` for stored. */
  typing_unstored?: CollabTypingStart;
  /** The page's own backend keeps a copy of the note apart from the server whose room this is (one of the owner's joined devices,
   *  modules/collab/hubForward.ts): what the page may write into that copy after leaving is stricter (frontend lib/data/roomLeave.ts). */
  own_copy?: true;
};

type CollabTypingStart = { epoch: string; start: unknown; taken: Record<string, number>; born: Record<string, string> };

export type CollabSubmit = {
  client_id: string;
  /** The room version the updates were made against. */
  version: number;
  updates: { changes: unknown }[];
};

/** `version` is the room's version after the accepted updates. `behind`: the room could not place them (too old, or the
 *  room is gone); the editor then goes back to ordinary saving and merging. */
export type CollabSubmitResult = { version: number };

/** What the stream says, one JSON object per frame. */
export type CollabFrame =
  | { kind: "updates"; from: number; updates: CollabUpdate[] }
  | { kind: "cursors"; cursors: CollabCursor[] }
  | { kind: "participants"; participants: CollabParticipant[] }
  /** The room's text up to `version` is stored in the note (the editor may say "saved" once its own edits are inside). `start`: the note's
   *  text is exactly the room's at that version (no change from outside came after it), so a record of typing may start there. */
  | { kind: "saved"; version: number; start?: boolean }
  /** The room is over for this editor: carry on with ordinary saving. `reason` is a code the client words in its own language;
   *  `gone`: the note was moved to the trash, and whatever was not stored yet stays in the editor. */
  | { kind: "closed"; reason: "idle" | "removed" | "save_refused" | "replaced" | "gone" }
  | { kind: "heartbeat" };
