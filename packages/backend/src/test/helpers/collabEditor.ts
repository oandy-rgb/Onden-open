// A browser editor as the tests need it: a real CodeMirror state with @codemirror/collab, fed by frames and sending
// batches the way the browser does (one in flight, resent with the same key after a lost answer).
// Used by the room tests and the randomized convergence test; not shipped code.

import { ChangeSet, EditorState, Text } from "@codemirror/state";
import { collab, getSyncedVersion, receiveUpdates, sendableUpdates } from "@codemirror/collab";
import type { CollabFrame } from "@onden/contract";
import type { Room } from "../../modules/collab/room.js";

export class CollabEditorSim {
  state: EditorState;
  clientId: string;
  /** Frames from the room, in the order the stream delivers them. */
  inbox: CollabFrame[] = [];
  /** The batch this client has sent and not yet seen answered, with its key. */
  inFlight: { version: number; changes: ChangeSet[]; key: string } | null = null;
  private keyCount = 0;
  saved = -1;
  closed: string | null = null;

  constructor(readonly name: string, readonly room: Room, canEdit = true) {
    const joined = room.join({ actorId: name, name }, canEdit, (frame) => { this.inbox.push(frame); });
    this.clientId = joined.member.client_id;
    this.state = EditorState.create({ doc: joined.doc, extensions: [collab({ startVersion: joined.version, clientID: this.clientId })] });
  }

  get text(): string { return this.state.doc.toString(); }

  type(at: number, insert: string, remove = 0): void {
    const from = Math.min(at, this.state.doc.length);
    const to = Math.min(from + remove, this.state.doc.length);
    this.state = this.state.update({ changes: { from, to, insert } }).state;
  }

  /** Takes the next frame from the stream, if any. */
  deliver(): boolean {
    const frame = this.inbox.shift();
    if (!frame) return false;
    if (frame.kind === "updates") {
      const have = getSyncedVersion(this.state);
      // A stream frame starting before what this client has seen (a replay) is trimmed to what is new.
      if (have < frame.from) throw new Error(`gap: client at ${have}, frame from ${frame.from}`);
      const skip = Math.max(0, have - frame.from);
      // One update at a time: the room rebases the same way (engine.ts rebase).
      for (const u of frame.updates.slice(skip)) {
        this.state = this.state.update(receiveUpdates(this.state, [{ clientID: u.client_id, changes: ChangeSet.fromJSON(u.changes) }])).state;
      }
    } else if (frame.kind === "saved") {
      this.saved = frame.version;
    } else if (frame.kind === "closed") {
      this.closed = frame.reason;
    }
    return true;
  }

  /** What the client would send now (null when one is in flight or nothing is waiting). */
  nextBatch(): { version: number; changes: ChangeSet[]; key: string } | null {
    if (this.inFlight) return null;
    const sendable = sendableUpdates(this.state);
    if (sendable.length === 0) return null;
    this.inFlight = { version: getSyncedVersion(this.state), changes: sendable.map((u) => u.changes), key: `${this.name}-${this.keyCount++}` };
    return this.inFlight;
  }

  /** The room answered the in-flight batch. */
  answered(): void { this.inFlight = null; }

  /** The batch again, as after a lost answer (same key). */
  resend(): { version: number; changes: ChangeSet[]; key: string } | null { return this.inFlight; }
}

export const docOf = (text: string): Text => Text.of(text.split("\n"));
