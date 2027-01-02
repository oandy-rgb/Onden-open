// A room for the tests of the editor's side: the real server engine (backend modules/collab/engine.ts) behind the transport the
// session talks to, with the delivery of frames and answers in the test's hands. Not shipped code.

import { ChangeSet } from "@codemirror/state";
import type { CollabFrame, CollabJoin, CollabParticipant } from "@onden/contract";
import { createRoomEngine } from "../../../../backend/src/modules/collab/engine";
import type { CollabEngineKind } from "../../../../backend/src/services/collabFlag";
import { editsOfChanges } from "@onden/markdown/replay";
import { TYPING_MAX_UPDATES } from "@onden/markdown/contract";
import type { CollabTransport } from "../../modules/collab/session";

type Handlers = { frame: (frame: CollabFrame) => void; down: () => void; up: () => void };

export class TestRoom {
  readonly engine;
  /** Frames not yet delivered, per stream (delivery is the test's to hold back or release). */
  held = false;
  streams = new Map<string, { handlers: Handlers; pending: CollabFrame[] }>();
  sends: { clientId: string; version: number; key: string; changes: unknown[] }[] = [];
  leaves: string[] = [];
  /** The editors that answered a heartbeat, one entry each time. */
  answers: string[] = [];
  /** Make the next calls fail like this. */
  failSend: "offline" | "behind" | "refused" | "gone" | null = null;
  /** The same for the answer to "still here?". */
  failHere: "offline" | "behind" | "refused" | "gone" | null = null;
  failJoin = false;
  private stored = 0;
  private clients = 0;
  private seenKeys = new Map<string, number>();

  private typed = new Map<string, number>();
  private heads: string[] = [];

  constructor(text: string, kind: CollabEngineKind = "ot") {
    this.engine = createRoomEngine(kind, text, { maxLength: 1e6 });
  }

  private emit(frame: CollabFrame, only?: string): void {
    for (const [id, s] of this.streams) {
      if (only && id !== only) continue;
      if (this.held) s.pending.push(frame); else s.handlers.frame(frame);
    }
  }

  /** Let held frames through, in order. */
  release(): void {
    this.held = false;
    for (const s of this.streams.values()) for (const f of s.pending.splice(0)) s.handlers.frame(f);
  }

  /** Someone else types. */
  type(clientId: string, at: number, insert: string, remove = 0): void {
    const length = this.engine.doc.length;
    const changes = ChangeSet.of({ from: at, to: at + remove, insert }, length);
    let sent: unknown = changes.toJSON();
    const history = this.engine.history();
    if (history) {
      const n = (this.typed.get(clientId) ?? 0) + 1;
      this.typed.set(clientId, n);
      // made on everything the room holds now
      this.heads = history.edits.length ? [history.edits.at(-1)!.id] : history.heads;
      sent = { id: `${clientId}:${n}`, parents: this.heads, ops: editsOfChanges([{ from: at, to: at + remove, insert }], this.engine.doc) };
    }
    const r = this.engine.receive(this.engine.version, clientId, [sent]);
    if (!r.ok) throw new Error(r.reason);
    this.emit({ kind: "updates", from: r.version - r.accepted.length, updates: r.accepted.map((u) => ({ client_id: u.clientID, changes: u.wire })) });
  }

  /** The note is stored up to the room's current version. */
  saved(): void { this.stored = this.engine.version; this.emit({ kind: "saved", version: this.stored }); }

  participants(): CollabParticipant[] {
    return [...this.streams.keys()].map((id, i) => ({ client_id: id, name: id, slot: i, can_edit: true }));
  }

  /** The transport a session uses. */
  transport(): CollabTransport {
    let keys = 0;
    return {
      join: async () => {
        if (this.failJoin) throw new Error("no");
        const client_id = `c${++this.clients}`;
        const history = this.engine.history();
        const join: CollabJoin = { client_id, version: this.engine.version, doc: this.engine.doc.toString(), can_edit: true, participants: [{ client_id, name: "me", slot: 0, can_edit: true }], ...(history ? { engine: "eg-walker" as const, history: structuredClone(history) } : {}) };
        return join;
      },
      send: async (_note, clientId, version, changes, key) => {
        this.sends.push({ clientId, version, key, changes });
        // (as the route reads it: routes.ts typingBody)
        if (changes.length > TYPING_MAX_UPDATES) throw Object.assign(new Error("invalid_body"), { collab: "behind" });
        if (this.failSend === "offline") throw new Error("offline");
        if (this.failSend) throw Object.assign(new Error(this.failSend), { collab: this.failSend });
        const repeated = this.seenKeys.get(key);
        if (repeated !== undefined) return { version: repeated };
        const r = this.engine.receive(version, clientId, changes);
        if (!r.ok) throw Object.assign(new Error(r.reason), { collab: "behind" });
        this.seenKeys.set(key, r.version);
        if (r.accepted.length > 0) {
          this.emit({ kind: "updates", from: r.version - r.accepted.length, updates: r.accepted.map((u) => ({ client_id: u.clientID, changes: u.wire })) });
        }
        return { version: r.version };
      },
      cursor: async () => ({ placed: true }),
      here: async (_note, clientId) => {
        if (this.failHere === "offline") throw new Error("offline");
        if (this.failHere) throw Object.assign(new Error(this.failHere), { collab: this.failHere });
        this.answers.push(clientId);
      },
      leave: (_note, clientId) => { this.leaves.push(clientId); this.streams.delete(clientId); },
      openStream: (_note, clientId, since, handlers) => {
        const stream = { handlers, pending: [] as CollabFrame[] };
        this.streams.set(clientId, stream);
        const missed = this.engine.since(since) ?? [];
        if (missed.length > 0) {
          const frame: CollabFrame = { kind: "updates", from: since, updates: missed.map((u) => ({ client_id: u.clientID, changes: u.wire })) };
          if (this.held) stream.pending.push(frame); else handlers.frame(frame);
        }
        // as the server does when a stream opens (rooms.ts attachStream)
        if (this.stored > 0) this.emit({ kind: "saved", version: this.stored }, clientId);
        return () => { if (this.streams.get(clientId) === stream) this.streams.delete(clientId); };
      },
      newBatchKey: () => `key-${++keys}`,
      failure: (error) => (error as { collab?: "behind" | "refused" | "gone" }).collab ?? "offline",
    };
  }
}
