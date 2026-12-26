// A browser editor as the tests need it: a real CodeMirror state with the browser's own merge engine (frontend modules/collab/engine.ts, the one
// the room's kind asks for), fed by frames and sending batches the way the browser does (one in flight, resent with the same key after a lost
// answer). What crosses between it and the room goes through JSON, as on the wire.
// Used by the room tests and the randomized convergence test; not shipped code.

import { EditorState, Text } from "@codemirror/state";
import type { CollabFrame } from "@onden/contract";
import type { Room } from "../../modules/collab/room.js";
import { clientEngineFor, type CollabClientEngine } from "../../../../frontend/src/modules/collab/engine.js";

const ENGINE_A = await clientEngineFor(undefined), ENGINE_B = await clientEngineFor("eg-walker");

const wire = <T,>(value: T): T => (value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T));

export class CollabEditorSim {
  state: EditorState;
  clientId: string;
  private readonly engine: CollabClientEngine;
  /** Frames from the room, in the order the stream delivers them. */
  inbox: CollabFrame[] = [];
  /** The batch this client has sent and not yet seen answered, with its key. */
  inFlight: { version: number; changes: unknown[]; key: string } | null = null;
  private keyCount = 0;
  saved = -1;
  closed: string | null = null;

  constructor(readonly name: string, readonly room: Room, canEdit = true) {
    const joined = room.join({ actorId: name, name, tokenId: undefined }, canEdit, (frame) => { this.inbox.push(wire(frame)); });
    this.clientId = joined.member.client_id;
    this.engine = room.engine.follows ? ENGINE_B : ENGINE_A;
    this.state = EditorState.create({ doc: joined.doc, extensions: [this.engine.extension({ version: joined.version, clientID: this.clientId, history: wire(joined.history) })] });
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
      const have = this.engine.confirmedVersion(this.state);
      // A stream frame starting before what this client has seen (a replay) is trimmed to what is new.
      if (have < frame.from) throw new Error(`gap: client at ${have}, frame from ${frame.from}`);
      const skip = Math.max(0, have - frame.from);
      // One update at a time: engine A's room rebases the same way (engine.ts rebase).
      for (const u of frame.updates.slice(skip)) {
        this.state = this.engine.receive(this.state, { clientID: u.client_id, changes: u.changes }).transaction.state;
      }
    } else if (frame.kind === "saved") {
      this.saved = frame.version;
    } else if (frame.kind === "closed") {
      this.closed = frame.reason;
    }
    return true;
  }

  /** What the client would send now (null when one is in flight or nothing is waiting). */
  nextBatch(): { version: number; changes: unknown[]; key: string } | null {
    if (this.inFlight) return null;
    const unconfirmed = this.engine.unconfirmed(this.state);
    if (!unconfirmed) return null;
    this.inFlight = { version: this.engine.confirmedVersion(this.state), changes: wire([...unconfirmed]), key: `${this.name}-${this.keyCount++}` };
    return this.inFlight;
  }

  /** The room answered the in-flight batch. */
  answered(): void { this.inFlight = null; }

  /** The batch again, as after a lost answer (same key). */
  resend(): { version: number; changes: unknown[]; key: string } | null { return this.inFlight; }
}

export const docOf = (text: string): Text => Text.of(text.split("\n"));
