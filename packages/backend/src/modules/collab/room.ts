// One note's live-editing room. It holds nothing that is not also the note: the text is the note's body as the
// last save left it plus what people typed since (`segments`); a short time after typing stops, the segments are
// stored as ordinary body saves (RoomStore.write -> updateNode -> applyBodyChange), one save per author so every
// person's edits are recorded under their own name. The room lives in memory and is never the only copy of a
// fact the note has not got a moment later; if it is lost, people go back to ordinary saving and merging.
//
// Everything here is synchronous except `flush` (the store and audience check) and is driven by rooms.ts, which
// owns the permission checks, the timers' wiring and the registry. docs/architecture/realtime-collab.md.

import { ChangeSet, Text } from "@codemirror/state";
import type { LiveEdit } from "@onden/markdown/replay";
import type { CollabCursor, CollabFrame, CollabJoin, CollabParticipant } from "@onden/contract";
import { StatusError } from "../../statusError.js";
import { deriveChangeSet, verifiedEditorChanges } from "../../services/blockAnchors/index.js";
import { ROOM_LIMITS } from "./limits.js";
import { paragraphsChanged, type TypingAt } from "../../services/typingNow.js";
import { splitParagraphs } from "@onden/markdown";
import { onBeforePoolEnd } from "../../dbClose.js";
import { storedWriter, typingDay, type TypingWrite } from "../../spine/typingMarks.js";
import { createCollabEngine, EXTERNAL_CLIENT, sectionsOf, type ReceiveResult, type RoomEngine } from "./engine.js";

/** One immutable SSE packet per broadcast. JSON escapes CR and LF, so the payload is one data line.
 * The event id describes this frame even when another update arrives before a slow stream drains. */
const wires = new WeakMap<CollabFrame, Uint8Array>();
const encoder = new TextEncoder();
export function wireOf(frame: CollabFrame): Uint8Array {
  const cached = wires.get(frame);
  if (cached) return cached;
  const id = frame.kind === "updates" ? "id: " + (frame.from + frame.updates.length) + "\n" : "";
  const packet = encoder.encode("data: " + JSON.stringify(frame) + "\n" + id + "\n");
  wires.set(frame, packet);
  return packet;
}

/** The frames in what has arrived of a stream written with wireOf, each with its bytes as they came, and what is not whole yet. A block with no frame (a
 *  comment) has `frame: null`. */
export function framesOf(text: string): { blocks: { block: string; frame: CollabFrame | null }[]; rest: string } {
  const blocks = [];
  let rest = text;
  for (let end = rest.indexOf("\n\n"); end >= 0; end = rest.indexOf("\n\n")) {
    const block = rest.slice(0, end + 2);
    rest = rest.slice(end + 2);
    const data = block.split("\n").find((line) => line.startsWith("data: "))?.slice("data: ".length);
    blocks.push({ block, frame: data === undefined ? null : JSON.parse(data) as CollabFrame });
  }
  return { blocks, rest };
}

/** The time each person's typing took of this server's thread in the current second (ROOM_LIMITS.workMsPerSecond), over all their editors and rooms.
 *  Where the room's engine asks for it (`holds`), one request that took more than a whole second's share keeps its sender out for as long as that
 *  much takes to earn, so it cannot be sent again the next second. */
const workOf = new Map<string, { startedAt: number; ms: number }>();
export const collabWork = {
  spentBy(actorId: string, now = Date.now()): number {
    const w = workOf.get(actorId);
    if (!w) return 0;
    if (now - w.startedAt >= 1000) { workOf.delete(actorId); return 0; }
    return w.ms;
  },
  /** Nobody has spent anything (every room is closing; the tests start each from here). */
  clear(): void { workOf.clear(); },
  charge(actorId: string, ms: number, holds = false, now = Date.now()): void {
    let w = workOf.get(actorId);
    if (!w || now - w.startedAt >= 1000) {
      if (workOf.size > 5_000) for (const [id, other] of workOf) if (now - other.startedAt >= 1000) workOf.delete(id);
      workOf.set(actorId, (w = { startedAt: now, ms: 0 }));
    }
    w.ms += ms;
    // the window of an over-large request ends `ms / share` seconds from now
    if (holds && ms > ROOM_LIMITS.workMsPerSecond) w.startedAt = Math.max(w.startedAt, now + (ms / ROOM_LIMITS.workMsPerSecond - 1) * 1000);
  },
};

export type Person = { actorId: string; name: string; /** Set when the member is a delegated token's actor: its access is looked up as that token's, never as a person's; undefined for a person. */ tokenId: string | undefined;
  /** Set when the member is one of the owner's devices typing with its credential (its node id): its saves are recorded as that device's. */
  peerNode?: string };

/** What the room asks of the outside: store this text as this person's save of the note. The text is `changes`
 *  applied to `base`; the answer is the body the note holds afterwards (a save that met another writer's change
 *  comes back merged) and the event it wrote (null when nothing changed). Throws when the person may no longer write. */
export interface RoomStore {
  write(save: { author: Person; base: string; text: string; changes: ChangeSet; typing: readonly TypingWrite[] }): Promise<{ markdown: string; eventId: string | null }>;
}

export type RoomTiming = {
  /** Typing stopped this long ago: store it. */
  idleFlushMs: number;
  /** Typing never stops: store at least this often. */
  maxFlushMs: number;
};
export const ROOM_TIMING: RoomTiming = { idleFlushMs: 1500, maxFlushMs: 5000 };


type Segment = { author: Person; changes: ChangeSet; /** Room version after its last update. */ upTo: number; /** Being stored: later typing starts a new segment. */ sealed: boolean; /** Engine B: the last edit of each editor in it. */ typed: Map<string, number> };

type Member = {
  clientId: string;
  person: Person;
  slot: number;
  canEdit: boolean;
  /** Whether the others are shown this editor's name and caret (`setShown`). */
  shown: boolean;
  /** Its stream ended and none has come back (`detach`). */
  dropped: boolean;
  /** Where the member's caret is, in the room's text at the room's current version (moved over every update since). */
  cursor: { anchor: number; head: number } | null;
  push: (frame: CollabFrame) => void;
  /** Ends the stream that `push` writes to (null: none open). A member has at most one stream: a new one ends the old. */
  endStream: (() => void) | null;
  window: { startedAt: number; updates: number; cursor: number };
};

/** An AI whose save the room just took: shown among the participants, its caret where it wrote, until it writes nothing for a while. */
type Writer = { clientId: string; name: string; slot: number; at: number; timer: ReturnType<typeof setTimeout> };

/** Every room not closed yet: what closing the database waits for. */
const openRooms = new Set<Room>();
/** Closing the database (dbClose.ts): a room's timers store its typing through updateNode, so what the open rooms hold is stored
 *  while the pool is still there (rooms.ts then closes them). */
onBeforePoolEnd("collab-room-saves", {
  pending: () => [...openRooms].filter((room) => room.hasPendingEdits()).length,
  drain: async () => { await Promise.all([...openRooms].map((room) => room.flush().catch(() => {}))); },
});

export type CloseReason = Extract<CollabFrame, { kind: "closed" }>["reason"];

export class Room {
  readonly engine: RoomEngine;
  private savedText: string;
  /** The newest event of the note this room has taken into `savedText` (domain event ids grow with commit order). */
  private savedEventId: string | null;
  private savedVersion = 0;
  private segments: Segment[] = [];
  private members = new Map<string, Member>();
  private writers = new Map<string, Writer>();
  /** Every client id this room issued, and whose: an editor that has left may still hand back what it had (`handBack`). */
  private authors = new Map<string, Person>();
  private flushing: Promise<void> | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private maxTimer: ReturnType<typeof setTimeout> | null = null;
  private closed: CloseReason | null = null;
  private nextClient = 1;
  /** Tells this room's editors and edits from those of any other room of the note. */
  private readonly epoch = Math.random().toString(36).slice(2, 10).padEnd(8, "0");
  /** The day each client id was issued (spine/typingMarks.ts `born`). */
  private born = new Map<string, string>();
  /**
   * Engine B, of each editor whose edits the note holds: `held`, how many of them its text holds as far as this room knows; `marked`, how many of
   * those a version this room wrote says it took (spine/typingMarks.ts). The one record of both: a joiner is told `marked` only, so the room never
   * says more than the database does. Edits held and not marked (their store changed nothing; a save from outside held them) are marked with the
   * next version the room's store makes.
   */
  private noted = new Map<string, { held: number; marked: number; by: string }>();
  /** The answer to each recent batch by its key: a resend after a lost reply gets the same answer. */
  private batches = new Map<string, { version: number }>();
  /** Editors that were sealed: nothing more is taken from them, a hand-back included. */
  private sealed = new Set<string>();
  /** Set by rooms.ts: the room ended (it failed, or rooms.ts closed it). */
  onClosed: (reason: CloseReason) => void = () => {};
  /** Set by rooms.ts: nobody is in the room and everything typed is stored (it may close after a grace period). */
  onEmpty: () => void = () => {};
  /** A save may return text from a concurrent writer. Check the audience again before publishing it. */
  beforeMergedText: () => Promise<void> = async () => {};
  /** The store refused or failed (the room ends, its editors keep the text): told to whoever made the room, for the log. */
  onStoreFailed: ((error: unknown) => void) | null = null;

  constructor(
    readonly noteId: string,
    markdown: string,
    eventId: string | null,
    private readonly store: RoomStore,
    private readonly timing: RoomTiming = ROOM_TIMING,
    maxLength = Number.MAX_SAFE_INTEGER,
    engine: RoomEngine = createCollabEngine(markdown, { maxLength }),
  ) {
    this.engine = engine;
    this.savedText = markdown;
    this.savedEventId = eventId;
    openRooms.add(this);
  }

  get isClosed(): boolean { return this.closed !== null; }
  get size(): number { return this.members.size; }
  get text(): string { return this.engine.doc.toString(); }
  get storedVersion(): number { return this.savedVersion; }
  /** Tells this room from any other of the note. */
  get madeAs(): string { return this.epoch; }
  get stored(): string { return this.savedText; }
  hasPendingEdits(): boolean { return this.segments.length > 0; }
  /** Under whose names what waits will be stored. */
  pendingAuthors(): Person[] { return this.segments.map((seg) => seg.author); }

  // ── members ──────────────────────────────────────────────────────────────

  join(person: Person, canEdit: boolean, push: (frame: CollabFrame) => void): { member: CollabParticipant; version: number; doc: string; participants: CollabParticipant[]; history?: unknown; typing?: CollabJoin["typing"]; typing_unstored?: CollabJoin["typing_unstored"] } {
    this.assertOpen();
    const full = () => this.members.size >= ROOM_LIMITS.members || this.editorsOf(person.actorId) >= ROOM_LIMITS.editorsPerPersonInRoom;
    if (full()) this.removeGoneEditorOf(person);
    if (full()) throw new RoomFullError();
    const clientId = `c${this.nextClient++}-${Math.random().toString(36).slice(2, 10)}`;
    const used = new Set([...this.members.values()].map((m) => m.slot));
    let slot = 0;
    while (used.has(slot) && slot < ROOM_LIMITS.colours) slot++;
    if (slot >= ROOM_LIMITS.colours) slot = this.members.size % ROOM_LIMITS.colours;
    // The same person in a second tab keeps their colour: one person, one colour.
    for (const m of this.members.values()) if (m.person.actorId === person.actorId) { slot = m.slot; break; }
    const member: Member = { clientId, person, slot, canEdit, shown: true, dropped: false, cursor: null, push, endStream: null, window: { startedAt: Date.now(), updates: 0, cursor: 0 } };
    this.members.set(clientId, member);
    this.authors.set(clientId, person);
    this.born.set(clientId, typingDay());
    const view = this.describe(member);
    this.broadcast({ kind: "participants", participants: this.participants() }, clientId);
    const history = this.engine.history();
    const typing = canEdit ? this.typingState() : undefined;
    const stored = this.segments.length === 0 && this.text === this.savedText;
    return { member: view, version: this.engine.version, doc: this.text, participants: this.participants(), ...(history ? { history } : {}), ...(typing ? (stored ? { typing } : { typing_unstored: typing }) : {}) };
  }

  /** What a joiner is told of the typing behind its text. `start` begins at a text the note holds, whether or not all of it is stored. */
  private typingState(): CollabJoin["typing"] {
    const start = this.engine.typing?.kept();
    if (!start) return undefined;
    // (every editor this room has named, the joiner with them: one that types later than the joiner's history still has its day known to it)
    const writers = this.authors.keys();
    const taken: Record<string, number> = {}, born: Record<string, string> = {};
    for (const writer of writers) {
      const day = this.born.get(writer);
      if (day === undefined) continue; // an edit the room made of a text saved outside it
      born[writer] = day;
      taken[writer] = this.noted.get(writer)?.marked ?? 0;
    }
    return { epoch: this.epoch, start, taken, born };
  }

  /** A link that drops and a page that joins again leaves the old editor holding a place (its leave did not get through). When a person needs a
   *  place, the oldest one this same person, on this same device, is gone from is given up: its stream ended, or it stopped answering. The web
   *  page's editors name no device, so they all count as one. An editor that comes back after all is told the room is over and hands back what it had. */
  private removeGoneEditorOf(person: Person): void {
    const gone = [...this.members.values()].find((m) => (m.dropped || !m.shown) && m.person.actorId === person.actorId && m.person.peerNode === person.peerNode);
    if (gone) this.remove(gone.clientId, "replaced");
  }

  /** Whose editor this is, or null when unknown (the room does not trust a client id from another room or a past join). */
  memberOf(clientId: string): { person: Person; canEdit: boolean } | null {
    const m = this.members.get(clientId);
    return m ? { person: m.person, canEdit: m.canEdit } : null;
  }

  leave(clientId: string): void {
    if (!this.members.delete(clientId)) return;
    if (this.closed) return;
    this.broadcast({ kind: "participants", participants: this.participants() });
    // The carets of the people who are still here stay; only the one that left goes.
    this.broadcast({ kind: "cursors", cursors: this.cursors() });
    if (this.members.size === 0) this.scheduleFlushNow();
  }

  /** Re-point a member's stream (a reconnect keeps the editor's place: same client id, no new join). */
  attach(clientId: string, push: (frame: CollabFrame) => void, endStream: (() => void) | null = null): boolean {
    const m = this.members.get(clientId);
    if (!m) return false;
    // One stream per editor: a second one for the same client id (a reconnect, or a client opening many) ends the one before,
    // so held-open connections cannot pile up behind one client id.
    const previous = m.endStream;
    m.push = push;
    m.endStream = endStream;
    m.dropped = false;
    if (previous && previous !== endStream) previous();
    return true;
  }

  /** How many open editors this person has in this room. */
  editorsOf(actorId: string): number {
    return [...this.members.values()].filter((m) => m.person.actorId === actorId).length;
  }

  /** Drop a stream's hold on its member, but only if that stream is still the member's current one: a stream that closes late,
   *  after the editor reconnected, must not silence the new one. */
  detach(clientId: string, push: (frame: CollabFrame) => void): boolean {
    const m = this.members.get(clientId);
    if (!m || m.push !== push) return false;
    m.push = () => {};
    m.endStream = null;
    m.dropped = true;
    return true;
  }

  /** Counts a request against the member's second; false when it is over its share, or (typing) when the person's typing already took its share
   *  of the server's time this second. */
  allow(clientId: string, kind: keyof typeof ROOM_LIMITS.perSecond): boolean {
    const m = this.members.get(clientId);
    if (!m) return true;
    const now = Date.now();
    if (collabWork.spentBy(m.person.actorId, now) >= ROOM_LIMITS.workMsPerSecond) return false;
    if (now - m.window.startedAt >= 1000) m.window = { startedAt: now, updates: 0, cursor: 0 };
    return ++m.window[kind] <= ROOM_LIMITS.perSecond[kind];
  }

  /** The people here, as the others are told of them. */
  participants(): CollabParticipant[] {
    return [...this.shownMembers().map((m) => this.describe(m)), ...[...this.writers.values()].map((w) => ({ client_id: w.clientId, name: w.name, slot: w.slot, can_edit: true }))];
  }

  /** The AI `actorId` wrote at `at` in the room's text: it is shown there for `forMs` from its latest write. */
  private showWriter(actor: { actorId: string; name: string }, at: number, forMs: number): void {
    const before = this.writers.get(actor.actorId);
    if (before) clearTimeout(before.timer);
    const used = new Set([...this.members.values(), ...this.writers.values()].map((m) => m.slot));
    let slot = 0;
    while (used.has(slot) && slot < ROOM_LIMITS.colours - 1) slot++;
    const timer = setTimeout(() => {
      if (!this.writers.delete(actor.actorId) || this.closed) return;
      this.broadcast({ kind: "participants", participants: this.participants() });
      this.broadcast({ kind: "cursors", cursors: this.cursors() });
    }, forMs);
    timer.unref?.();
    this.writers.set(actor.actorId, { clientId: before?.clientId ?? `ai${this.nextClient++}`, name: actor.name, slot: before?.slot ?? slot, at, timer });
    this.broadcast({ kind: "participants", participants: this.participants() });
    this.broadcast({ kind: "cursors", cursors: this.cursors() });
  }

  /** Where people are typing, for an AI about to write the note (services/typingNow.ts), as paragraphs of the text the note holds: those a
   *  shown editor's caret is in and those typed and not stored yet. The room knows exactly how its text came from the stored one, so nothing
   *  here is guessed: a paragraph of the room's that typing made of two stored ones is both. */
  typing(): TypingAt[] {
    const stored = this.savedText;
    const typed = this.segments.reduce((all, seg) => all.compose(seg.changes), ChangeSet.empty(stored.length));
    const carets = this.shownMembers().flatMap((m) => (m.canEdit && !m.dropped && m.cursor ? [m.cursor] : []));
    const here: [from: number, to: number][] = carets.map((c) => [Math.min(c.anchor, c.head), Math.max(c.anchor, c.head)]);
    typed.iterChangedRanges((_a, _b, from, to) => { here.push([from, to]); });
    if (here.length === 0) return [];
    const back = typed.invertedDesc, paragraphs = splitParagraphs(this.text), held = splitParagraphs(stored);
    // each place widened to the room's whole paragraphs, then taken back to the stored text
    const ranges = paragraphs.filter((p) => here.some(([from, to]) => from <= p.end && to >= p.start))
      .map((p) => [back.mapPos(p.start, -1), back.mapPos(p.end, 1)] as const);
    const joinedAbove = held.flatMap((p, i) => { const at = typed.mapPos(p.start, 1); return paragraphs.some((q) => q.start < at && at <= q.end && this.text.slice(q.start, at).includes("\n")) ? [i] : []; });
    const within = held.flatMap((p, i) => (ranges.some(([from, to]) => p.start < to && p.end > from) ? [i] : []));
    // (words joined onto a paragraph from above stand between it and the one before: a change to that one would take their line breaks)
    return [{ text: stored, paragraphs: [...new Set([...within, ...joinedAbove.filter((i) => i > 0).map((i) => i - 1)])], joinedAbove }];
  }

  private shownMembers(): Member[] {
    return [...this.members.values()].filter((m) => m.shown);
  }

  /** Takes an editor's name and caret off the others' screens, or puts them back. It is a member all the while: it hears everything and may
   *  type, so one that was only out of reach for a while goes on as the editor it was (rooms.ts decides who is out of reach), unless the same person needed
   *  its place in a full room meanwhile (removeGoneEditorOf). */
  setShown(clientId: string, shown: boolean): void {
    const m = this.members.get(clientId);
    if (!m || m.shown === shown || this.closed) return;
    m.shown = shown;
    this.broadcast({ kind: "participants", participants: this.participants() });
    this.broadcast({ kind: "cursors", cursors: this.cursors() });
  }

  private describe(m: Member): CollabParticipant {
    return { client_id: m.clientId, name: m.person.name, slot: m.slot, can_edit: m.canEdit };
  }

  /** Members the room must check again (permissions are read by rooms.ts, not here). */
  memberIds(): string[] { return [...this.members.keys()]; }

  // ── typing ───────────────────────────────────────────────────────────────

  /** `changes` made by `clientId` against `baseVersion`. A batch with a `key` already answered gets the same answer. */
  submit(clientId: string, baseVersion: number, sent: readonly unknown[], key?: string): ReceiveResult | { ok: true; repeated: true; version: number } | { ok: false; reason: "not_a_member" | "read_only" } {
    this.assertOpen();
    const m = this.members.get(clientId);
    if (!m) return { ok: false, reason: "not_a_member" };
    if (!m.canEdit) return { ok: false, reason: "read_only" };
    const batchKey = key ? `${clientId}:${key}` : null;
    const answered = batchKey ? this.batches.get(batchKey) : undefined;
    if (answered) return { ok: true, repeated: true, version: answered.version };
    // what is not stored yet is bounded: past it typing waits for the store (the editor is told it is too far behind and saves the ordinary way)
    if (this.pendingSections() > ROOM_LIMITS.pendingSections) { void this.flush().catch(() => {}); return { ok: false, reason: "too_old" }; }
    // asked again here, where typing is placed one batch after another: requests that arrived together all passed the check at the door (allow)
    // before any of them was counted
    if (collabWork.spentBy(m.person.actorId) >= ROOM_LIMITS.workMsPerSecond) return { ok: false, reason: "too_old" };
    const started = performance.now();
    try {
      return this.place(m.person, clientId, baseVersion, sent, batchKey);
    } finally {
      collabWork.charge(m.person.actorId, performance.now() - started, this.engine.holdsDearSenders);
    }
  }

  /** Whose client id this is, also after they left. */
  authorOf(clientId: string): Person | null { return this.authors.get(clientId) ?? null; }

  /**
   * What an editor that lost the room still had when it went: its changes not confirmed to it, made against `baseVersion`.
   * Placed as its typing, so those the room had already taken are dropped, and stored; true once the note holds all of
   * them. Also after the room closed idle, whose log still says what it took. False: this room cannot tell (it failed or
   * was replaced, or `baseVersion` is older than what it keeps), and nothing of this hand-back was placed.
   */
  async handBack(clientId: string, baseVersion: number, changes: readonly unknown[]): Promise<boolean> {
    return this.takeBack(clientId, baseVersion, changes);
  }

  /**
   * The edits of one of this room's engine-B editors, sent with a save (services/typingDelivery.ts): those the room does not hold are placed as its
   * typing, made on the room version `version`, and stored. An edit is known by its id: another one under a held id is `rewritten`. `not_here`:
   * this room cannot take them (it does not number edits, did not issue the id, has trimmed too much, or one of them was made on an edit it
   * does not hold, which only the note's own judgement can place) and nothing was placed or lost.
   */
  async deliver(clientId: string, version: number, edits: readonly LiveEdit[]): Promise<"stored" | "rewritten" | "not_here"> {
    const history = this.engine.history();
    if (!history || !this.authors.has(clientId)) return "not_here";
    const held = new Map(history.edits.map((e) => [e.id, JSON.stringify(e.ops)] as const));
    const known = new Set([...held.keys(), ...history.heads, ...edits.map((e) => e.id)]);
    if (edits.some((e) => e.parents.some((p) => !known.has(p)))) return "not_here";
    if (edits.some((e) => held.has(e.id) && held.get(e.id) !== JSON.stringify(e.ops))) return "rewritten";
    return (await this.takeBack(clientId, version, edits.filter((e) => !held.has(e.id)))) ? "stored" : "not_here";
  }

  private async takeBack(clientId: string, baseVersion: number, changes: readonly unknown[]): Promise<boolean> {
    const author = this.authors.get(clientId);
    const usable = () => this.closed === null || this.closed === "idle";
    if (!author || this.sealed.has(clientId) || !usable()) return false;
    const started = performance.now();
    const placed = changes.length === 0 || this.place(author, clientId, baseVersion, changes, null).ok;
    collabWork.charge(author.actorId, performance.now() - started, this.engine.holdsDearSenders);
    // (a store already ending may not have seen what was just placed: the next turn of this loop does)
    do { await this.flush(); } while (this.segments.length > 0 && usable());
    return placed && usable() && this.segments.length === 0;
  }

  /**
   * The editor is put out for good and the answer is the text the note holds with all it had sent: nothing it sends afterwards is taken, so the answer
   * stays true of its typing. Null: the room could not store, and cannot say. May be asked again when the answer was lost.
   */
  async seal(clientId: string): Promise<string | null> {
    this.sealed.add(clientId);
    this.leave(clientId);
    const upTo = this.engine.version;
    const usable = () => this.closed === null || this.closed === "idle";
    while (this.savedVersion < upTo && this.hasPendingEdits() && usable()) await this.flush();
    return usable() ? this.savedText : null;
  }

  private place(person: Person, clientId: string, baseVersion: number, sent: readonly unknown[], batchKey: string | null): ReceiveResult {
    const result = this.engine.receive(baseVersion, clientId, sent);
    if (!result.ok) return result;
    if (batchKey) {
      this.batches.set(batchKey, { version: result.version });
      if (this.batches.size > 200) this.batches.delete(this.batches.keys().next().value!);
    }
    if (result.accepted.length === 0) return result;
    // The batch as one change (its parts follow one another): it is added to what is not stored yet once, and every caret is moved over it once.
    const whole = result.accepted.slice(1).reduce((all, u) => all.compose(u.changes), result.accepted[0]!.changes);
    const last = result.accepted.at(-1)!;
    this.record(person, whole, result.version, last.n === undefined ? undefined : [clientId, last.n]);
    // Every member's caret moves over what was typed (the sender's own too: it sends its next one after this).
    this.moveCarets(whole);
    this.broadcast({ kind: "updates", from: result.version - result.accepted.length, updates: result.accepted.map((u) => ({ client_id: u.clientID, changes: u.wire })) });
    if (!this.closed) this.armTimers();
    return result;
  }

  private record(author: Person, changes: ChangeSet, version: number, edit?: [writer: string, n: number]): void {
    const last = this.segments[this.segments.length - 1];
    // A stretch grown past what one may be kept as is left as it is: the typing starts a new one, and the room stores now instead of at its timer.
    const full = last !== undefined && sectionsOf(last.changes) > ROOM_LIMITS.segmentSections;
    if (last && !last.sealed && !full && last.author.actorId === author.actorId && last.author.peerNode === author.peerNode) {
      last.changes = last.changes.compose(changes);
      last.upTo = version;
    } else {
      this.segments.push({ author, changes, upTo: version, sealed: false, typed: new Map() });
    }
    if (edit) this.segments.at(-1)!.typed.set(...edit);
    if (full) void this.flush().catch(() => {});
  }

  /** The sections of everything typed and not stored yet. */
  private pendingSections(): number {
    return this.segments.reduce((n, seg) => n + sectionsOf(seg.changes), 0);
  }

  /** The caret of `clientId` as the editor knew it at `version`; moved over what was accepted since. */
  setCursor(clientId: string, version: number, anchor: number, head: number): boolean {
    const m = this.members.get(clientId);
    if (!m || this.closed || collabWork.spentBy(m.person.actorId) >= ROOM_LIMITS.workMsPerSecond) return false;
    const started = performance.now();
    try {
      return this.placeCursor(m, version, anchor, head);
    } finally {
      collabWork.charge(m.person.actorId, performance.now() - started, this.engine.holdsDearSenders);
    }
  }

  private placeCursor(m: Member, version: number, anchor: number, head: number): boolean {
    const since = this.engine.since(version);
    if (!since) return false;
    // The positions are the client's word: they must lie in the text at `version` before they are moved over anything.
    const length = since.length > 0 ? since[0]!.changes.length : this.engine.doc.length;
    if (anchor > length || head > length) return false;
    let cursor = { anchor, head };
    for (const u of since) cursor = mapCursor(cursor, u.changes);
    m.cursor = cursor;
    this.broadcast({ kind: "cursors", cursors: this.cursors() }, m.clientId);
    return true;
  }

  cursors(): CollabCursor[] {
    const version = this.engine.version;
    return [
      ...this.shownMembers().filter((m) => m.cursor).map((m) => ({ client_id: m.clientId, version, anchor: m.cursor!.anchor, head: m.cursor!.head })),
      ...[...this.writers.values()].map((w) => ({ client_id: w.clientId, version, anchor: w.at, head: w.at })),
    ];
  }

  private moveCarets(changes: ChangeSet): void {
    for (const m of this.members.values()) if (m.cursor) m.cursor = mapCursor(m.cursor, changes);
    for (const w of this.writers.values()) w.at = changes.mapPos(w.at, -1);
  }

  // ── a save from another path ─────────────────────────────────────────────

  /**
   * The note's body is now `markdown` because something other than this room saved it (`eventId` is that save's event).
   * It becomes one more update in the room, moved over what people typed since the last store, and the stored text
   * the next store starts from. A save the room already knows (its own, or one inside a store's merge) is ignored.
   */
  async external(markdown: string, eventId: string, changes?: { json: unknown; before: string }, ai?: { actorId: string; name: string; showMs: number; before: string | null }): Promise<void> {
    if (this.closed) return;
    // A store in flight reads the note itself; wait for it so its answer and this one are taken in commit order. Another
    // store may start as this one ends: wait until none is running, and take the change in the same turn that sees none.
    while (this.flushing) await this.flushing.catch(() => {});
    if (this.closed) return;
    // (a store of the room's own may have read this save already: it is still shown who wrote)
    if (this.savedEventId === null || BigInt(eventId) > BigInt(this.savedEventId)) {
      this.savedEventId = eventId;
      this.takeStored(markdown, changes);
    }
    if (ai && !this.closed) this.showWriter(ai, this.whereWritten(ai.before, markdown), ai.showMs);
  }

  /** Where in the room's text the save that turned `before` into `markdown` wrote: the end of the last paragraph it changed, else the end. */
  private whereWritten(before: string | null, markdown: string): number {
    const paragraphs = splitParagraphs(markdown);
    const last = before === null ? undefined : paragraphs[paragraphsChanged(before, markdown).at(-1) ?? -1];
    const text = this.text;
    const found = last ? text.indexOf(last.body) : -1;
    return found < 0 ? text.length : found + last!.body.length;
  }

  /** The marks of `segments`' typing and of the edits the note holds unmarked, as spine/typingMarks.ts writes them (one a writer, its highest). */
  private writesOf(segments: readonly Segment[]): TypingWrite[] {
    const writes = new Map<string, TypingWrite>();
    const add = (writer: string, n: number, by: string) => {
      if ((writes.get(writer)?.n ?? 0) < n) writes.set(writer, { writer, n, born: this.born.get(writer)!, by });
    };
    for (const [writer, { held, marked, by }] of this.noted) if (held > marked) add(writer, held, by);
    for (const seg of segments) for (const [writer, n] of seg.typed) add(writer, n, seg.author.actorId);
    return [...writes.values()];
  }

  /** The first segment waiting to be stored after which the room's typing reads `markdown`, or -1. */
  private segmentEndingIn(markdown: string): number {
    let text = Text.of(this.savedText.split("\n"));
    return this.segments.findIndex((seg) => {
      if (seg.changes.length !== text.length) return false; // a store that refused it is about to end the room
      text = seg.changes.apply(text);
      return text.toString() === markdown;
    });
  }

  /** The marks of the typing not marked yet that a note reading `markdown` holds: asked by a save made outside this room. */
  writesIn(markdown: string): TypingWrite[] {
    const end = this.segmentEndingIn(markdown);
    return end < 0 ? [] : this.writesOf(this.segments.slice(0, end + 1));
  }

  /** The note's text now holds `segments`' typing; `marked`: a version written with it says so (else it waits for the next one). */
  private noteHolds(segments: readonly Segment[], marked: readonly TypingWrite[] = []): void {
    for (const seg of segments) {
      for (const [writer, n] of seg.typed) {
        const was = this.noted.get(writer);
        this.noted.set(writer, { held: Math.max(was?.held ?? 0, n), marked: was?.marked ?? 0, by: seg.author.actorId });
      }
    }
    for (const w of marked) {
      const was = this.noted.get(w.writer);
      if (was) was.marked = Math.max(was.marked, w.n);
    }
  }

  /**
   * The note was read again: its body is `markdown`, and that read holds every save up to the event `eventId` (read before the row). For a change no
   * save announced (a text taken from another node). Unlike `external`, a read at the event the room already knows is taken too: the read is of the
   * note itself, so it is never older than what that event stored; only a read from before it is not.
   */
  async reread(markdown: string, eventId: string): Promise<void> {
    if (this.closed) return;
    while (this.flushing) await this.flushing.catch(() => {});
    if (this.closed) return;
    if (this.savedEventId !== null && BigInt(eventId) < BigInt(this.savedEventId)) return;
    this.savedEventId = eventId;
    this.takeStored(markdown);
  }

  /** `markdown` is the note as stored now; moves the room onto it (updates pending edits and the engine). */
  private takeStored(markdown: string, hint?: { json: unknown; before: string }): void {
    if (markdown === this.savedText) return;
    // The note now holds text the room already has: someone who left the room saved what their editor showed, which is the room's
    // text at the end of one of its pending segments. Those segments are stored; nothing is moved or duplicated.
    const end = this.segmentEndingIn(markdown);
    if (end >= 0 && this.segments.slice(0, end + 1).every((seg) => !seg.sealed)) {
      this.savedText = markdown;
      const stored = this.segments.splice(0, end + 1);
      this.noteHolds(stored);
      this.tellStored(stored.at(-1)!.upTo);
      return;
    }
    const before = this.savedText;
    const given = hint && hint.before === before ? verifiedEditorChanges(hint.json, before, markdown) : null;
    // without the edit itself, keep nearby edits apart: a joined stretch would hand untouched characters a new identity, undoing a pending deletion of them
    let outside = given ?? deriveChangeSet(before, markdown, { joinNear: false });
    // `outside` starts from the stored text; each pending segment starts from the text the one before it left.
    // Moving them over each other one at a time ends with `outside` ready to apply to the room's current text.
    // Where both add at one place, typed words stay with the paragraph they were typed in: before what is added after a line (it begins
    // with a newline: a paragraph appended to the note must not come between a person and their words), after what is put before one.
    const typedFirst = addsOnlyAfterLines(outside);
    for (const seg of this.segments) {
      const typed = seg.changes;
      seg.changes = typed.map(outside, typedFirst);
      outside = outside.map(typed, !typedFirst);
    }
    this.savedText = markdown;
    const update = this.engine.external(outside, storedWriter(this.epoch, markdown));
    this.broadcast({ kind: "updates", from: this.engine.version - 1, updates: [{ client_id: update.clientID, changes: update.wire }] });
    this.moveCarets(update.changes);
    // Nothing pending and the text is the same as the room's: the room's text is stored.
    if (this.segments.length === 0) this.tellStored();
  }

  // ── storing ──────────────────────────────────────────────────────────────

  /** Tells the editors how far the note holds the room's text: to `upTo`, or all of it when nothing waits to be stored (an
   *  outside change adds a version no stretch ends at). An editor takes nothing as saved that it was not told of here. */
  private tellStored(upTo = this.savedVersion): void {
    this.savedVersion = this.segments.length === 0 ? this.engine.version : upTo;
    // The note's text is the room's at that version unless a change from outside came after it: only then may a record start there.
    const start = this.engine.typing && this.engine.since(this.savedVersion)?.every((u) => u.clientID !== EXTERNAL_CLIENT) === true;
    if (start) this.engine.typing!.saved(this.savedVersion, this.savedText);
    this.broadcast({ kind: "saved", version: this.savedVersion, ...(start ? { start } : {}) });
  }

  private armTimers(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => { void this.flush(); }, this.timing.idleFlushMs);
    this.idleTimer.unref?.();
    if (!this.maxTimer) {
      this.maxTimer = setTimeout(() => { void this.flush(); }, this.timing.maxFlushMs);
      this.maxTimer.unref?.();
    }
  }

  private clearTimers(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.maxTimer) clearTimeout(this.maxTimer);
    this.idleTimer = this.maxTimer = null;
  }

  private scheduleFlushNow(): void {
    this.clearTimers();
    void this.flush();
  }

  /** Stores what has been typed since the last store, one save per author. Resolves when the room has nothing left to store
   *  (or closed because a save was refused). Several callers share one run. */
  flush(): Promise<void> {
    this.clearTimers();
    if (this.flushing) return this.flushing;
    const run = this.storeSegments().finally(() => { this.flushing = null; });
    this.flushing = run;
    return run;
  }

  private async storeSegments(): Promise<void> {
    let stored = false;
    // (a room closed idle still stores what is handed back to it)
    while (this.segments.length > 0 && (this.closed === null || this.closed === "idle")) {
      const seg = this.segments[0]!;
      seg.sealed = true;
      const base = this.savedText;
      if (seg.changes.length !== base.length) { this.fail("save_refused"); return; }
      const text = seg.changes.apply(Text.of(base.split("\n"))).toString();
      const typing = this.writesOf([seg]);
      let answer: { markdown: string; eventId: string | null };
      try {
        answer = text === base ? { markdown: base, eventId: null } : await this.store.write({ author: seg.author, base, text, changes: seg.changes, typing });
      } catch (error) {
        // the editors are told the room could not store (they keep the text); what refused it is for whoever runs the server
        this.onStoreFailed?.(error);
        this.fail("save_refused");
        return;
      }
      this.segments.shift();
      // a save that wrote an event made a version, marked with `typing` in its transaction (services/nodeUpdate.ts)
      this.noteHolds([seg], answer.eventId ? typing : []);
      this.savedText = text;
      if (answer.eventId) this.savedEventId = answer.eventId;
      this.savedVersion = seg.upTo;
      stored = true;
      // The note held something this room had not heard of yet and the save merged it in: that is an outside change.
      if (answer.markdown !== text) {
        try { await this.beforeMergedText(); }
        catch {
          // The save already committed. Stop distribution without treating that save as refused.
          this.close("replaced");
          return;
        }
        if (this.closed) return;
        this.takeStored(answer.markdown);
      }
    }
    if (stored && !this.closed) this.tellStored();
    if (this.members.size === 0 && this.segments.length === 0 && !this.closed) this.onEmpty();
  }

  // ── ending ───────────────────────────────────────────────────────────────

  /** A member's permission is gone: the room tells them and forgets them. */
  remove(clientId: string, reason: CloseReason = "removed"): void {
    const m = this.members.get(clientId);
    if (!m) return;
    this.members.delete(clientId);
    try { m.push({ kind: "closed", reason }); } catch { /* the stream is gone already */ }
    if (!this.closed) {
      this.broadcast({ kind: "participants", participants: this.participants() });
      if (this.members.size === 0) this.scheduleFlushNow();
    }
  }

  private fail(reason: CloseReason): void {
    this.finish(reason);
  }

  private finish(reason: CloseReason): void {
    // A room closed idle still stores what is handed back to it (storeSegments); when that store fails the room has failed:
    // it says so (handBack answers false) and stops, instead of trying the same save again forever.
    // (it has no members, timers or place in the open rooms left: only the reason changes)
    if (this.closed === "idle" && reason !== "idle") { this.closed = reason; return; }
    if (this.closed) return;
    this.closed = reason;
    openRooms.delete(this);
    this.clearTimers();
    for (const w of this.writers.values()) clearTimeout(w.timer);
    this.writers.clear();
    for (const m of this.members.values()) { try { m.push({ kind: "closed", reason }); } catch { /* gone */ } }
    this.members.clear();
    this.onClosed(reason);
  }

  /** Closes the room for good (shutdown, or the note was deleted). Unstored typing is not lost: the editors still hold it. */
  close(reason: CloseReason = "idle"): void { this.finish(reason); }

  private assertOpen(): void {
    if (this.closed) throw new RoomClosedError(this.closed);
  }

  private broadcast(frame: CollabFrame, except?: string): void {
    // written once, here, for every member's stream (and so counted in the time of whoever caused it), not once for each of them later
    if (frame.kind === "updates") wireOf(frame);
    for (const [id, m] of this.members) {
      if (id === except) continue;
      try { m.push(frame); } catch { /* a stream that cannot take a frame is dropped by its own close */ }
    }
  }
}

/** Joining a room that already has as many people as it takes (409 room_full: the editor goes back to ordinary saving). */
class RoomFullError extends StatusError {
  constructor() { super(409, "room_full"); }
}

/** Asking a room that has ended (409 room_closed): the editor goes back to ordinary saving. */
export class RoomClosedError extends StatusError {
  constructor(readonly reason: CloseReason) { super(409, "room_closed"); }
}

/** Whether every place `changes` only adds text begins that text on a new line (and there is such a place). */
function addsOnlyAfterLines(changes: ChangeSet): boolean {
  const added: boolean[] = [];
  changes.iterChanges((from, to, _a, _b, inserted) => { if (from === to) added.push(inserted.lines > 1 && inserted.line(1).length === 0); });
  return added.length > 0 && added.every(Boolean);
}

/** Where a caret goes when `changes` are made around it: it stays on the same character. */
function mapCursor(c: { anchor: number; head: number }, changes: ChangeSet): { anchor: number; head: number } {
  return { anchor: changes.mapPos(c.anchor, -1), head: changes.mapPos(c.head, -1) };
}

export { EXTERNAL_CLIENT };
