// A model of the contract in docs/architecture/proposals/offline-typing-one-record-2026-12-28.md (§2): the receipt marks, the gate and the steps of a
// PATCH that carries `typing`, as small functions named as in the document, around the REAL live-editing room (engine B) and the REAL save merge
// (mergeSavedText). Not product code: the batches that build the contract are checked against it.
//
//   const world = new TypingWorld(seed);                 // one note, a few people's pages, at most one open room
//   await world.run(25); await world.drain();      // random actions, then everything still pending is delivered
//   world.broken()                                 // null, or what the contract lost, doubled or garbled
//
// Every word is typed once, in four characters no other word has, so "written twice", "gone" and "cut in half" can be read off the note (and the
// room's character diff of an outside save cannot find a piece of one word in another). `rules` turns one rule of the
// contract off, for the fixed cases that show what it is for. What is not modelled: PostgreSQL and transactions (one action is atomic, which is what
// the gate is for), two heads of a note (the contract keeps "fetch first" there), permissions, engine A rooms. A random run never shows a page with no
// room other people's changes (the contract keeps them off its screen while it has something to deliver); `shown` does it in the fixed orders.
//
// What a run never does, and why it cannot happen:
//   - a member's record loses nothing: it is only taken from the editor when the page leaves (it can lose any tail right after that)
//   - no typing into a record that lost edits, on the same page: the page numbers from memory, which is whole; only a reload shows the loss
//   - a write lost never takes the screen with it: what never reached the device cannot be delivered by anybody
//   - a record another page holds is not damaged again: nothing writes into it any more
//   - an unanswered record leaves the device only when another one follows it (the page rule for that is what is tried); what it showed counts
//     as kept, the device lost it
//   - a closed room takes nothing, and a full room lets nobody in

import { Text } from "@codemirror/state";
import { addDays } from "@onden/markdown";
import { judgeTyping, storedTextHash } from "../../spine/typingMarks.js";
import { sha256Hex } from "../../utils.js";
import { UNFIT, Walker, type LiveEdit, type Step } from "@onden/markdown/replay";
import { collabWork, Room, type Person, type RoomStore } from "../../modules/collab/room.js";
import { createRoomEngine } from "../../modules/collab/engine.js";
import { mergeSavedText } from "../../services/noteMerge/index.js";
import { CollabEditorSim } from "./collabEditor.js";

export type Rules = {
  /** "Was another writer's edit received" reads every writer's marks, not only the deliverer's. */
  allWritersForOthers: boolean;
  /** Deleting, or typing right after, somebody else's unsaved characters refuses the whole delivery. */
  touchesUncovered: boolean;
  /** `asToday` only for a record that follows none, of a writer with nothing known received. */
  asTodayStrict: boolean;
  /** `asToday` never for a record that came out of a room. */
  roomNeverWhole: boolean;
  /** Every writer in `after` has a mark, however many of its edits the record still has. */
  afterMarked: boolean;
  /** A page told to wait for a record that is nowhere on the device any more puts its own into the recovery panel. */
  lostParentToRecovery: boolean;
  /** `asToday` moves the mark to the record's last edit and stops the writer. */
  asTodayStops: boolean;
  /** A record waits for the ones it follows. */
  parentOrder: boolean;
  /** An open room stores what it holds before the marks are read, and takes its own writers' unsent edits itself. */
  roomFirst: boolean;
  /** A stopped writer anywhere in the record or `after` refuses the delivery. */
  stoppedAnywhere: boolean;
  /** Only the room a record came out of is handed its edits. */
  sameRoomOnly: boolean;
  /** A writer whose words were saved past an open room is put out of that room. */
  sealOnBypass: boolean;
  /** A device that holds only the current version still has the marks of the earlier ones. */
  cumulativeMarks: boolean;
  /** A room that finds a save is the text it was holding marks those edits received. */
  markRecognised: boolean;
  /** A mark past the last edit the record holds of its writer, or of one it took over, makes the delivery "unknown". */
  markPastRecord: boolean;
  /** A new page claims as its own the words the old record does not draw only when that record never had anything to do with a room. */
  roomTailNotClaimed: boolean;
  /** A writer another one has taken over (`after`) takes nothing new: the open room seals it, and a later save of it cannot bring more. */
  sealFollowed: boolean;
  /** A page with no room and a record still to deliver is not shown other people's words. */
  othersKeptOff: boolean;
  /** A record whose writer, or one it took over, is marked under another login is refused, by the room's way too. */
  ownWritersOnly: boolean;
};

export const CONTRACT: Rules = {
  allWritersForOthers: true, touchesUncovered: true, asTodayStrict: true, asTodayStops: true, parentOrder: true, roomFirst: true,
  stoppedAnywhere: true, sameRoomOnly: true, sealOnBypass: true, cumulativeMarks: true, markRecognised: true,
  roomNeverWhole: true, afterMarked: true, lostParentToRecovery: true, markPastRecord: true, roomTailNotClaimed: true, sealFollowed: true,
  othersKeptOff: true, ownWritersOnly: true,
};

/** What a page holds and may send: `{ writer, record, after }` of the request, with the room it came out of. */
export type Typing = {
  writer: string;
  base: string;
  heads: string[];
  edits: LiveEdit[];
  after: string[];
  /** The room this writer is a member of, by its random name for that run, and what a hand-back needs; null for a writer no room issued. */
  room: { epoch: string; version: number; unsent: LiveEdit[] } | null;
};

export type Answer = { status: "saved"; typingTaken: number | null } | { status: "unusable" } | { status: "out_of_order"; waiting: string[] };

const WRITER_DAYS = 30;
const writerOf = (id: string) => id.slice(0, id.lastIndexOf(":"));
const numberOf = (id: string) => Number(id.slice(id.lastIndexOf(":") + 1));
const FIRST = 0x4e00;
export const wordOf = (n: number) => String.fromCharCode(FIRST + n * 4, FIRST + n * 4 + 1, FIRST + n * 4 + 2, FIRST + n * 4 + 3);
const WORD = /[\u4e00-\u9fff]+/g;
/** The whole words in `text`; `cut` is told of characters that are no whole word. */
export function typedWords(text: string, cut?: () => void): string[] {
  const found: string[] = [];
  for (const [run] of text.matchAll(WORD)) {
    for (let i = 0; i < run.length;) {
      const n = (run.charCodeAt(i) - FIRST) / 4;
      if (Number.isInteger(n) && run.startsWith(wordOf(n), i)) { found.push(wordOf(n)); i += 4; }
      else { cut?.(); i++; }
    }
  }
  return found;
}
const wordsAt = (text: string) => [...text.matchAll(WORD)].flatMap(({ 0: run, index }) =>
  Array.from({ length: run.length / 4 }, (_, i) => ({ word: run.slice(i * 4, i * 4 + 4), index: index + i * 4 })));
const lastOf = (typing: Typing, writer: string) => typing.edits.reduce((n, e) => (writerOf(e.id) === writer ? Math.max(n, numberOf(e.id)) : n), 0);
const headsOf = (typing: Typing): string[] => {
  const used = new Set(typing.edits.flatMap((e) => e.parents));
  const free = [...typing.heads, ...typing.edits.map((e) => e.id)].filter((id) => !used.has(id));
  return free.length > 0 ? free : typing.heads;
};

// ── render and touchesUncovered ─────────────────────────────────────────────
// Read off the walker's own items, so the order of concurrent inserts is the room's. (Batch 0 builds these for real.)

type Item = { lv: number; length: number; text: string };
type Inside = {
  sequence: { chunks: { runs: Item[] }[]; holding(lv: number): Item };
  done: { inserted: [number, number][]; deleted: [number, number][] }[];
  stepOf(lv: number): number;
};

function replay(typing: Pick<Typing, "base" | "edits">): Inside {
  const walker = new Walker(typing.base);
  const at = new Map<string, number>();
  for (const edit of typing.edits) {
    const step: Step = {
      identity: { origin: writerOf(edit.id), seq: numberOf(edit.id), ordinal: 0 },
      parents: edit.parents.flatMap((p) => at.get(p) ?? []),
      ops: edit.ops,
    };
    walker.add(step);
    at.set(edit.id, at.size);
  }
  return walker as unknown as Inside;
}

/** The text with only the edits `painted` says yes to: their inserts are written and their deletes applied, the others' neither. */
export function renderRecord(typing: Pick<Typing, "base" | "edits">, painted: (edit: LiveEdit) => boolean): string {
  const inside = replay(typing);
  const gone = typing.edits.flatMap((edit, i) => (painted(edit) ? inside.done[i]!.deleted : []));
  let out = "";
  for (const chunk of inside.sequence.chunks) {
    for (const run of chunk.runs) {
      // the base's characters are numbered below zero; a run is cut finer than any span that covers it
      if (run.lv >= 0 && !painted(typing.edits[inside.stepOf(run.lv)]!)) continue;
      for (let i = 0; i < run.length; i++) if (!gone.some(([lv, length]) => run.lv + i >= lv && run.lv + i < lv + length)) out += run.text[i];
    }
  }
  return out;
}

/** What the whole record draws, or null when its edits do not fit its text (a record that lost a part of itself). */
export function drawn(typing: Pick<Typing, "base" | "edits">): string | null {
  try {
    return renderRecord(typing, () => true);
  } catch (error) {
    if (error === UNFIT) return null;
    throw error;
  }
}

/** The words that `writer`'s edits up to the `upTo`th take out, leaving out the edits in `skip`. */
export function wordsDeletedBy(typing: Pick<Typing, "base" | "edits">, writer: string, upTo: number, skip?: ReadonlySet<string>): string[] {
  if (drawn(typing) === null) return [];
  const inside = replay(typing);
  return typing.edits.flatMap((edit, i) => (writerOf(edit.id) !== writer || numberOf(edit.id) > upTo || skip?.has(edit.id) ? [] : inside.done[i]!.deleted.flatMap(([lv, length]) => {
    const run = inside.sequence.holding(lv);
    return typedWords(run.text.slice(lv - run.lv, lv - run.lv + length));
  })));
}

/** Whether one of `own`'s uncovered edits typed or deleted on a line of the screen that holds words (or a line break at either end) of an edit
 *  that is neither covered nor its own, or deletes a character of such an edit. */
export function touchesUncovered(typing: Pick<Typing, "base" | "edits">, covered: (e: LiveEdit) => boolean, own: (e: LiveEdit) => boolean): boolean {
  const inside = replay(typing);
  const walker = inside as unknown as Walker;
  const pending = (i: number) => own(typing.edits[i]!) && !covered(typing.edits[i]!);
  const foreign = (i: number) => !covered(typing.edits[i]!) && !own(typing.edits[i]!);
  return walker.shareALine(pending, foreign) || typing.edits.some((_, i) => pending(i)
    && inside.done[i]!.deleted.some(([lv]) => lv >= 0 && foreign(inside.stepOf(lv))));
}

// ── the server ──────────────────────────────────────────────────────────────

type Mark = { n: number; actor: string; day: number };

type Open = { room: Room; epoch: string; marked: number };

export class TypingServer {
  current: string;
  /** Every text tied to the note (`baseTiedSql`): versions and shown texts. */
  readonly tied = new Set<string>();
  private eventId = 100;
  private marks = new Map<string, Mark>();
  /** The writers whose mark the newest version itself added (all a version holds without the sum of the earlier ones). */
  private newest = new Set<string>();
  readonly stopped = new Set<string>();
  /** Writers a saved record listed in `after`: what was received of them stays received, nothing more is taken. */
  private readonly followed = new Set<string>();
  /** `born` of every writer, as the record carries it. */
  readonly born = new Map<string, number>();
  private purgedDay = -1;
  day = 0;
  /** This device is still receiving the note's history. */
  receiving = false;
  readonly conflicts: string[] = [];
  /** Whether the last refusal was about what the record holds (not a stopped or unknown writer): delivered in another order it might have saved. */
  refusedContent = false;
  /** Extra copies of a word that the paragraph merge itself made, by word: only that many are not the contract's. */
  readonly doubledByMerge = new Map<string, number>();
  /** The words the merges of the request being answered doubled, or kept although the sent text had deleted them. */
  private mergedAnyway = new Set<string>();
  /** Words whose removal was answered as received by the save merge. */
  readonly removed = new Set<string>();
  /** The edits the open room placed. */
  private readonly placedByRoom = new Set<string>();
  open: Open | null = null;
  /** The runs of the room that have trimmed their history: too old to take a record's edits back. */
  readonly trimmed = new Set<string>();
  private rooms = 0;

  constructor(initial: string, readonly rules: Rules) {
    this.current = initial;
    this.tied.add(initial);
  }

  // ── the note ──

  private commit(text: string): string {
    this.current = text;
    this.tied.add(text);
    this.newest = new Set();
    return String(++this.eventId);
  }

  private merge(base: string, sent: string): string {
    if (base === this.current) return sent;
    const { merged, conflicts } = mergeSavedText(base, sent, this.current, { by: "person" });
    for (const conflict of conflicts) this.conflicts.push(JSON.stringify(conflict));
    // A word that `base` had and the answer has twice is the paragraph merge's own doing (one side split the paragraph, the other edited it), as it
    // is for a save today: not the contract's. A word `base` did NOT have, written twice, is the contract's (the wrong base was chosen).
    const copies = (text: string) => typedWords(text).reduce((n, w) => n.set(w, (n.get(w) ?? 0) + 1), new Map<string, number>());
    const [had, mine, theirs] = [copies(base), copies(sent), copies(this.current)];
    for (const [w, n] of copies(merged)) {
      // The merge itself kept a word the sent text took out of its base (another save had moved it): not the contract's, whose part is the base.
      if (had.has(w) && !mine.has(w)) this.mergedAnyway.add(w);
      const extra = n - Math.max(1, mine.get(w) ?? 0, theirs.get(w) ?? 0);
      if (!had.has(w) || extra <= 0) continue;
      this.doubledByMerge.set(w, (this.doubledByMerge.get(w) ?? 0) + extra);
      // (a copy this merge made of a word that was deleted before is not a deletion coming back)
      this.removed.delete(w);
      this.mergedAnyway.add(w);
    }
    this.tied.add(sent);
    return merged;
  }

  private mark(writer: string, n: number, actor: string): void {
    const had = this.marks.get(writer);
    if (had && had.n >= n) return;
    this.marks.set(writer, { n, actor, day: Math.max(this.day, this.born.get(writer) ?? 0) });
    this.newest.add(writer);
  }

  /** Days go by and the old writers' marks are no longer counted. */
  purge(days: number): void {
    this.day += days;
    this.purgedDay = this.day - WRITER_DAYS;
    for (const [writer, mark] of this.marks) if (mark.day < this.purgedDay) this.marks.delete(writer);
  }

  /** A save by another path (an AI edit, a ticked task): into the note, then into the open room. */
  async external(text: string): Promise<void> {
    const eventId = this.commit(text);
    await this.open?.room.external(text, eventId);
    this.settle();
  }

  // ── the room ──

  /** The room of the note, made from it when there is none. */
  roomOpen(): Open {
    if (this.open && !this.open.room.isClosed) return this.open;
    const epoch = `r${++this.rooms}`;
    const store: RoomStore = {
      write: async ({ author, base, text }) => {
        const merged = this.merge(base, text);
        const eventId = this.commit(merged);
        this.tied.add(text);
        // the marks of the stretch being stored go with this version
        const upTo = (room as unknown as { segments: { upTo: number }[] }).segments[0]!.upTo;
        this.markRoom(open, upTo, author.actorId);
        return { markdown: merged, eventId };
      },
    };
    const slow = { idleFlushMs: 3_600_000, maxFlushMs: 3_600_000 };
    const room = new Room("n", this.current, String(this.eventId), store, slow, Number.MAX_SAFE_INTEGER,
      createRoomEngine("eg-walker", this.current, { maxLength: Number.MAX_SAFE_INTEGER }));
    const open: Open = { room, epoch, marked: 0 };
    this.open = open;
    return open;
  }

  /** Each stored stretch is marked once, with the version that stores it: marking it again would bring back marks that were cleared as old. */
  private markRoom(open: Open, upTo: number, actor: string): void {
    const updates = open.room.engine.since(0)!.slice(open.marked, upTo);
    open.marked = Math.max(open.marked, upTo);
    for (const update of updates) {
      if (update.clientID === "external") continue;
      const id = (update.wire as LiveEdit).id;
      this.mark(update.clientID, numberOf(id), open.room.authorOf(update.clientID)?.actorId ?? actor);
      this.placedByRoom.add(id);
    }
  }

  /** After anything the room did: what it now says is stored is marked. */
  settle(): void {
    const open = this.open;
    if (!open) return;
    if (this.rules.markRecognised) this.markRoom(open, open.room.storedVersion, "");
  }

  async roomFlush(): Promise<void> {
    await this.open?.room.flush();
    this.settle();
  }

  /** `idle`: stored first and closed. Otherwise the server is gone with what it had in memory. */
  async roomEnd(how: "idle" | "lost"): Promise<void> {
    if (!this.open) return;
    if (how === "idle") await this.roomFlush();
    this.open.room.close(how === "idle" ? "idle" : "replaced");
    this.open = null;
  }

  // ── PATCH with `typing` ──

  /** The deliverer's own writer: only marks made under their login count. */
  private mine(writer: string, actor: string): number {
    const mark = this.visible(writer);
    return mark && mark.actor === actor ? mark.n : 0;
  }

  /** A record this one follows that the server has not all of yet (and could still get). */
  waitsFor(typing: Typing, writer: string): boolean {
    return (this.visible(writer)?.n ?? -1) < lastOf(typing, writer);
  }

  private visible(writer: string): Mark | undefined {
    return this.rules.cumulativeMarks || this.newest.has(writer) ? this.marks.get(writer) : undefined;
  }

  /** "Unknown": this device cannot say whether that writer's edits were received. */
  private unknown(writer: string): boolean {
    return this.receiving || (!this.visible(writer) && (this.born.get(writer) ?? 0) <= this.purgedDay);
  }

  /** The whole request, under the note's gate. `screen` is what the page shows. */
  async patch(actor: Person, typing: Typing, screen: string): Promise<Answer> {
    this.mergedAnyway = new Set();
    this.refusedContent = false;
    const answer = await this.receive(actor, typing, screen);
    // A deletion is promised only for a word gone from the page's own screen: an outside save that moved a word (a character diff) can keep it
    // there although the page deleted it. What the open room placed merged the same way, with text the page may not have seen.
    if (answer.status === "saved" && this.rules.sealFollowed) for (const w of typing.after) this.followed.add(w);
    if (answer.status === "saved" && answer.typingTaken !== null) {
      const seen = new Set(typedWords(screen));
      for (const w of wordsDeletedBy(typing, typing.writer, answer.typingTaken, this.placedByRoom)) {
        if (!seen.has(w) && !this.mergedAnyway.has(w)) this.removed.add(w);
      }
    }
    return answer;
  }

  private async receive(actor: Person, typing: Typing, screen: string): Promise<Answer> {
    const own = (e: LiveEdit) => writerOf(e.id) === typing.writer;
    const last = lastOf(typing, typing.writer);
    const writers = new Set([typing.writer, ...typing.after, ...typing.edits.map((e) => writerOf(e.id)).filter((w) => storedTextHash(w) === null)]);
    const painted = drawn(typing);
    // before anything is read: the writers this one took over are done (only the deliverer's own)
    if (this.open && this.rules.sealFollowed) {
      for (const w of typing.after) if (this.open.room.authorOf(w)?.actorId === actor.actorId) await this.open.room.seal(w);
      this.settle();
    }
    if (this.open && this.rules.roomFirst) await this.roomFlush();

    if (this.rules.ownWritersOnly && [typing.writer, ...typing.after].some((w) => (this.visible(w)?.actor ?? actor.actorId) !== actor.actorId)) {
      this.compare(actor, typing, screen, "unusable");
      return { status: "unusable" };
    }

    const stoppedOf = this.rules.stoppedAnywhere ? [...writers] : [typing.writer];
    // a mark past the record's last edit: the server holds words of this page (or one it took over from) this record does not say it has, and they
    // may be on its screen
    const past = this.rules.markPastRecord && [typing.writer, ...typing.after].some((w) => (this.visible(w)?.n ?? 0) > lastOf(typing, w));
    const reopened = this.followed.has(typing.writer) && last > this.mine(typing.writer, actor.actorId);
    if (stoppedOf.some((w) => this.stopped.has(w)) || past || reopened || [...writers].some((w) => this.unknown(w))) return { status: "unusable" };
    // the order: a writer in `after` with no mark, or with less than the record has of it, is delivered first
    const waiting = typing.after.filter((w) => {
      const mark = this.visible(w);
      return mark ? this.rules.parentOrder && mark.n < lastOf(typing, w) : this.rules.afterMarked;
    });
    if (waiting.length > 0) return { status: "out_of_order", waiting };

    const handed = await this.handToRoom(actor, typing, painted === screen);
    if (handed !== null) return { status: "saved", typingTaken: handed };

    this.refusedContent = true;
    if (!this.tied.has(typing.base)) { this.compare(actor, typing, screen, "unusable"); return { status: "unusable" }; }
    const mine = this.mine(typing.writer, actor.actorId);
    if (painted !== screen) {
      // decided by what the server knows, not by what is left in the record: the record is here because a part of it is missing
      if (mine !== 0 || (this.rules.roomNeverWhole && typing.room) || (this.rules.asTodayStrict && typing.after.length > 0)) {
        this.compare(actor, typing, screen, "unusable");
        return { status: "unusable" };
      }
      this.compare(actor, typing, screen, `save ${JSON.stringify([typing.base, screen])}`);
      await this.asToday(actor, typing, screen, last);
      return { status: "saved", typingTaken: null };
    }

    let unrecognised = false;
    const covered = (e: LiveEdit): boolean => {
      const writer = writerOf(e.id);
      // an outside save taken into a room: the writer says which text it was (the product's naming)
      const hash = storedTextHash(writer);
      if (hash !== null) {
        if (this.tiedHash(hash)) return true;
        unrecognised = true;
        return false;
      }
      if (writer === typing.writer) return numberOf(e.id) <= mine;
      const mark = this.rules.allWritersForOthers ? this.visible(writer) : undefined;
      return numberOf(e.id) <= (mark?.n ?? this.mine(writer, actor.actorId));
    };
    if (painted === null) return { status: "unusable" };
    const base = renderRecord(typing, covered);
    const incoming = renderRecord(typing, (e) => covered(e) || own(e));
    const refuse = unrecognised || (this.rules.touchesUncovered && touchesUncovered(typing, covered, own));
    this.compare(actor, typing, screen, refuse ? "unusable" : `save ${JSON.stringify([base, incoming])}`);
    if (refuse) return { status: "unusable" };
    await this.saveHere(base, incoming, () => this.mark(typing.writer, last, actor.actorId), typing.writer);
    return { status: "saved", typingTaken: last };
  }

  private tiedHash(hash: string): boolean {
    return [...this.tied].some((text) => sha256Hex(text) === hash);
  }

  /** Where the product's judgement (spine/typingMarks.ts judgeTyping) of a delivery differed from the model's, under the whole contract. */
  readonly disagreed: string[] = [];

  /** Asks the product what it would do with what no room took, on this model's marks, and notes a difference from `model`. */
  private compare(actor: Person, typing: Typing, screen: string, model: string): void {
    if (this.rules !== CONTRACT || drawn(typing) === null) return;
    const day = (n: number) => addDays("2026-01-01", n);
    const writers = [typing.writer, ...typing.after, ...typing.edits.map((e) => writerOf(e.id))];
    const born = Object.fromEntries(writers.map((w) => [w, day(this.born.get(w) ?? 0)]));
    const judged = judgeTyping(
      { writer: typing.writer, after: typing.after, record: { base: typing.base, heads: typing.heads, edits: typing.edits, born },
        room: typing.room ? { epoch: typing.room.epoch, version: typing.room.version } : undefined },
      screen, actor.actorId,
      (writer) => {
        if (this.unknown(writer)) return "unknown";
        const mark = this.visible(writer);
        const end = this.stopped.has(writer) ? "stopped" as const : this.followed.has(writer) ? "followed" as const : undefined;
        return mark ? { n: mark.n, by: mark.actor, ...(end ? { end } : {}) } : null;
      },
      (hash) => this.tiedHash(hash), day(this.day),
    );
    const product = judged.kind === "save" ? `save ${JSON.stringify([judged.base, judged.text])}` : judged.kind;
    if (product !== model) this.disagreed.push(`${typing.writer}: model ${model}, product ${product}`);
  }

  /** The room's run a record's outside edits were made in, for a record that follows another (it has no room of its own). */
  readonly epochOf = new WeakMap<Typing, string>();

  /** The open room takes the record's own unsent edits and stores them: the last number taken, or null when the room is not the one to do it. */
  private async handToRoom(actor: Person, typing: Typing, drawsTheScreen: boolean): Promise<number | null> {
    const open = this.open;
    if (!open || !this.rules.roomFirst || typing.after.length > 0 || !drawsTheScreen || this.trimmed.has(open.epoch)) return null;
    const own = typing.room?.epoch === open.epoch;
    if (!own && this.rules.sameRoomOnly) return null;
    const unsent = own ? typing.room!.unsent : typing.edits.filter((e) => writerOf(e.id) === typing.writer);
    if (unsent.length === 0) return null;
    // without the rule, the room is made to believe the writer is its own (what trying the edits out on any room would do)
    if (!own) (open.room as unknown as { authors: Map<string, Person> }).authors.set(typing.writer, actor);
    const placed = await open.room.handBack(typing.writer, own ? typing.room!.version : 0, unsent);
    this.settle();
    const last = lastOf(typing, typing.writer);
    return placed && (!own || this.mine(typing.writer, actor.actorId) >= last) ? last : null;
  }

  private async asToday(actor: Person, typing: Typing, screen: string, last: number): Promise<void> {
    await this.saveHere(typing.base, screen, () => {
      if (!this.rules.asTodayStops) return;
      this.mark(typing.writer, last, actor.actorId);
      this.stopped.add(typing.writer);
    }, typing.writer);
    this.tied.add(screen);
  }

  /** A save past the room: version and marks together, then the writer is put out of the room, which hears of the save. */
  private async saveHere(base: string, sent: string, marks: () => void, writer: string): Promise<void> {
    const merged = this.merge(base, sent);
    const eventId = this.commit(merged);
    marks();
    const open = this.open;
    if (!open) return;
    if (this.rules.sealOnBypass) await open.room.seal(writer);
    await open.room.external(merged, eventId);
    this.settle();
  }
}

// ── the pages ───────────────────────────────────────────────────────────────

/** A page in the room: the browser's own editor, and the updates it has been delivered. */
type Member = { sim: CollabEditorSim; open: Open; joined: { base: string; heads: string[]; edits: LiveEdit[] }; seen: LiveEdit[] };

export type Page = {
  person: Person;
  member: Member | null;
  /** While the page is not a member: what it has typed (and seen) and not been told is saved, with what it shows. */
  typing: Typing;
  screen: string;
  /** Records of earlier pages of this tab, not yet answered, with what each showed. */
  queue: { typing: Typing; screen: string }[];
};

export type Outcome = { recovery: number; delivered: number };

export class TypingWorld {
  private state: number;
  readonly server: TypingServer;
  readonly pages: Page[];
  private words = 0;
  private writers = 0;
  readonly typed = new Set<string>();
  readonly deleted = new Set<string>();
  readonly recovery: string[] = [];
  /** Records refused for what they hold while a record they follow was still waiting on the page: the other order was never tried. */
  hasty = 0;
  delivered = 0;
  /** What the records showed that the device lost before they were answered. */
  private readonly vanished: string[] = [];
  private late: { open: Open; clientId: string; batch: { version: number; changes: unknown[]; key: string } }[] = [];
  readonly log: string[] = [];
  /** PATCH requests still on their way: they arrive whenever, after their page has given up on the answer. */
  private onTheWay: { person: Person; typing: Typing; screen: string }[] = [];

  constructor(seed: number, readonly rules: Rules = CONTRACT, people = ["ada", "bob", "cid"]) {
    this.state = seed >>> 0 || 1;
    collabWork.clear();
    this.server = new TypingServer(`${this.word()}\n\n${this.word()}`, rules);
    this.pages = people.map((name) => {
      const person = { actorId: name, name, tokenId: undefined };
      return { person, member: null, typing: this.freshTyping(), screen: this.server.current, queue: [] };
    });
  }

  /** A number below `n`, from the seed. */
  pick(n: number): number {
    // mulberry32
    let t = (this.state = (this.state + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (((t ^ (t >>> 14)) >>> 0) / 4294967296 * n) | 0;
  }
  private chance(percent: number): boolean { return this.pick(100) < percent; }

  word(): string {
    const w = wordOf(++this.words);
    this.typed.add(w);
    return w;
  }

  private writer(): string {
    // the order of concurrent inserts goes by writer name, so the names are not in the order they were made
    const name = `w${String(this.pick(1_000_000)).padStart(6, "0")}-${++this.writers}`;
    this.server.born.set(name, this.server.day);
    return name;
  }

  private freshTyping(): Typing {
    return { writer: this.writer(), base: this.server.current, heads: [], edits: [], after: [], room: null };
  }

  // ── typing ──

  /** One word typed or one word taken out, somewhere in `text`. */
  editOf(text: string, how?: { delete?: string; after?: string; line?: boolean }): [pos: number, del: number, ins: string] {
    const at = wordsAt(text);
    // a run (no `how`) often goes for what was typed last, somebody else's or its own: that is where two people's edits meet
    const any = () => (this.weights && this.chance(50) ? at.reduce((a, b) => (b.word > a.word ? b : a)) : at[this.pick(at.length)]!);
    if (at.length > 0 && (how?.delete || (!how && this.chance(this.deleting)))) {
      const found = how?.delete ? at.find((m) => m.word === how.delete)! : any();
      this.deleted.add(found.word);
      // with the space or blank line that set it apart
      const before = /[ \n]+$/.exec(text.slice(0, found.index))?.[0].length ?? 0;
      const after = before > 0 ? 0 : /^[ \n]+/.exec(text.slice(found.index + 4))?.[0].length ?? 0;
      return [found.index - before, before + 4 + after, ""];
    }
    const word = this.word();
    if (at.length === 0) return [text.length, 0, text === "" ? word : ` ${word}`];
    const found = how?.after ? at.find((m) => m.word === how.after)! : how ? at[this.pick(at.length)]! : any();
    const line = how?.line ?? this.chance(35);
    return [found.index + 4, 0, `${line ? "\n\n" : " "}${word}`];
  }

  type(page: Page, how?: { delete?: string; after?: string; line?: boolean }): string {
    const text = page.member ? page.member.sim.text : page.screen;
    const [pos, del, ins] = this.editOf(text, how);
    if (page.member) page.member.sim.type(pos, ins, del);
    else {
      const { typing } = page;
      const edit: LiveEdit = { id: `${typing.writer}:${lastOf(typing, typing.writer) + 1}`, parents: headsOf(typing), ops: [[pos, del, ins]] };
      typing.edits.push(edit);
      typing.room?.unsent.push(edit);
      page.screen = text.slice(0, pos) + ins + text.slice(pos + del);
    }
    return ins.trim();
  }

  /** The page is about to be shown `word`, saved by somebody else, after `after`. Without the rule it goes onto the screen; the write of it to the
   *  record is the one that does not happen, so the screen holds a word that nothing says is somebody else's. */
  shown(page: Page, word: string, after: string): void {
    if (this.rules.othersKeptOff && this.pending(page)) return;
    page.screen = page.screen.replace(after, `${after}\n\n${word}`);
  }

  // ── the room ──

  /** The record loses its last `lost` edits, whoever made them, up to all of it (writes to the device that did not happen): the screen still shows them. */
  damage(page: Page, lost = 1): void {
    const { typing } = page;
    // (a member's record is only made when it leaves the room: there is nothing on the device to lose yet)
    if (page.member || typing.edits.length === 0) return;
    this.damaged.add(typing);
    const gone = new Set(typing.edits.splice(Math.max(0, typing.edits.length - lost)).map((e) => e.id));
    if (typing.room) typing.room.unsent = typing.room.unsent.filter((e) => !gone.has(e.id));
  }

  /** A queued record that another one follows is gone from the device before any answer to it was heard. */
  vanish(page: Page): void {
    const followed = page.queue.filter((q) => [page.typing, ...page.queue.map((o) => o.typing)].some((t) => t.after.includes(q.typing.writer)));
    if (followed.length === 0) return;
    const gone = followed[this.pick(followed.length)]!;
    this.vanished.push(gone.screen);
    page.queue.splice(page.queue.indexOf(gone), 1);
  }

  /** Joins: what the room holds is stored first, so the record starts from saved text. */
  async join(page: Page): Promise<void> {
    if (page.member) return;
    if (this.pending(page)) page.queue.push({ typing: page.typing, screen: page.screen });
    await this.server.roomFlush();
    const open = this.server.roomOpen();
    let sim: CollabEditorSim;
    try { sim = new CollabEditorSim(page.person.actorId, open.room); }
    catch (error) {
      // pages that dropped out unnoticed have filled the room: this one stays out
      if ((error as Error).message === "room_full") return;
      throw error;
    }
    const history = open.room.engine.history()!;
    this.server.born.set(sim.clientId, this.server.day);
    page.member = { sim, open, joined: structuredClone(history), seen: [] };
  }

  send(page: Page, lost = false): void {
    const m = page.member;
    if (!m || m.open.room.isClosed) return;
    const batch = m.sim.inFlight ?? m.sim.nextBatch();
    if (!batch) return;
    m.open.room.submit(m.sim.clientId, batch.version, batch.changes, batch.key);
    if (!lost) m.sim.answered();
    this.server.settle();
  }

  deliver(page: Page, frames = 1): void {
    const m = page.member;
    for (let i = 0; m && i < frames; i++) {
      const next = m.sim.inbox[0];
      if (!next) return;
      if (next.kind === "updates") for (const u of next.updates) m.seen.push(u.changes as LiveEdit);
      m.sim.deliver();
    }
  }

  /** The page is out of touch with the room: what it has becomes its record. `stays`: the room has not noticed yet. */
  disconnect(page: Page, stays = false, holdBatch?: boolean): void {
    const m = page.member;
    if (!m) return;
    const state = m.sim.state;
    const engine = (m.sim as unknown as { engine: { unconfirmed(s: unknown): readonly LiveEdit[] | null; confirmedVersion(s: unknown): number } }).engine;
    const unsent = structuredClone([...(engine.unconfirmed(state) ?? [])]);
    const edits = new Map<string, LiveEdit>();
    for (const e of [...m.joined.edits, ...m.seen, ...unsent]) if (!edits.has(e.id)) edits.set(e.id, e);
    page.typing = {
      writer: m.sim.clientId, base: m.joined.base, heads: [...m.joined.heads], edits: structuredClone([...edits.values()]), after: [],
      room: { epoch: m.open.epoch, version: engine.confirmedVersion(state), unsent },
    };
    page.screen = m.sim.text;
    // a batch that was on its way may still reach the room
    if (m.sim.inFlight) this.late.push({ open: m.open, clientId: m.sim.clientId, batch: m.sim.inFlight });
    else if (unsent.length > 0 && (holdBatch ?? this.chance(30))) this.late.push({ open: m.open, clientId: m.sim.clientId, batch: m.sim.nextBatch()! });
    if (!stays) m.open.room.leave(m.sim.clientId);
    page.member = null;
    this.server.settle();
  }

  lateArrives(): boolean {
    const one = this.late.splice(this.pick(this.late.length), 1)[0];
    if (!one || one.open.room.isClosed) return false;
    const answer = one.open.room.submit(one.clientId, one.batch.version, one.batch.changes, one.batch.key);
    this.server.settle();
    return answer.ok;
  }

  async roomEnd(how: "idle" | "lost"): Promise<void> {
    for (const page of this.pages) if (page.member) this.disconnect(page, true);
    await this.server.roomEnd(how);
  }

  // ── delivering records ──

  /** Whether the page has something not answered: typing of its own, or a screen its record does not draw (the record lost a part). */
  pending(page: Page): boolean {
    return lastOf(page.typing, page.typing.writer) > 0 || drawn(page.typing) !== page.screen;
  }

  /** A new page of the same tab: the old record is sent as it is, and what is typed from now on follows it under a new writer. */
  reload(page: Page): void {
    if (page.member) this.disconnect(page);
    if (!this.pending(page)) return;
    page.queue.push({ typing: page.typing, screen: page.screen });
    // a record with a room behind it that lost a part: the words it does not draw may be anybody's, so nothing follows it. The new page starts
    // from the note, and the old record goes in as it is (the server refuses it, to the recovery panel)
    const roomBehind = page.typing.room !== null || this.server.epochOf.has(page.typing);
    if (this.rules.roomTailNotClaimed && roomBehind && drawn(page.typing) !== page.screen) {
      page.typing = this.freshTyping();
      page.screen = this.server.current;
      return;
    }
    page.typing = this.following(page.typing);
    const was = drawn(page.typing);
    if (was === null || was === page.screen) return;
    // the words on screen that the record has not got become one edit of the new writer's
    let head = 0;
    while (head < was.length && was[head] === page.screen[head]) head++;
    let tail = 0;
    while (tail < was.length - head && tail < page.screen.length - head && was[was.length - 1 - tail] === page.screen[page.screen.length - 1 - tail]) tail++;
    page.typing.edits.push({ id: `${page.typing.writer}:1`, parents: headsOf(page.typing), ops: [[head, was.length - head - tail, page.screen.slice(head, page.screen.length - tail)]] });
  }

  private following(old: Typing): Typing {
    const next: Typing = {
      writer: this.writer(), base: old.base, heads: old.heads, edits: structuredClone(old.edits), after: [...old.after, old.writer], room: null,
    };
    const epoch = old.room?.epoch ?? this.server.epochOf.get(old);
    if (epoch) this.server.epochOf.set(next, epoch);
    return next;
  }

  /** Sends one record of the page: the queued one `queued`, or the page's current one. `lost`: the answer does not arrive.
   *  `meanwhile`: the person goes on typing while the request is on its way. */
  async patch(page: Page, { queued = -1, lost = false, meanwhile = 0 }: { queued?: number; lost?: boolean; meanwhile?: number } = {}): Promise<Answer | null> {
    if (queued < 0 && page.member) this.disconnect(page, this.chance(50));
    const item = queued >= 0 ? page.queue[queued] : this.pending(page) ? { typing: page.typing, screen: page.screen } : undefined;
    if (!item) return null;
    const sent: Typing = structuredClone(item.typing);
    const epoch = this.server.epochOf.get(item.typing);
    if (epoch) this.server.epochOf.set(sent, epoch);
    const sentScreen = item.screen;
    const answer = await this.server.patch(page.person, sent, sentScreen);
    this.delivered++;
    if (queued < 0 && meanwhile > 0 && !lost) for (let i = 0; i < meanwhile && this.canType(page); i++) this.type(page);
    if (lost) return answer;
    if (answer.status === "out_of_order") {
      // nothing on this device can send what the server is waiting for: waiting longer would be waiting for ever
      const held = [page.typing, ...page.queue.map((q) => q.typing)].map((t) => t.writer);
      if (this.rules.lostParentToRecovery && answer.waiting.some((w) => !held.includes(w))) this.toRecovery(page, item);
      return answer;
    }
    if (answer.status === "unusable") {
      // (read after the answer: an open room stores what it holds, and marks it, as part of the request)
      if (this.server.refusedContent && sent.after.some((w) => page.queue.some((q) => q.typing.writer === w) && this.server.waitsFor(sent, w))) this.hasty++;
      this.toRecovery(page, item);
      return answer;
    }
    if (queued >= 0) page.queue.splice(queued, 1);
    else this.answered(page, sent, sentScreen, answer.status === "saved" ? answer.typingTaken : null);
    return answer;
  }

  /** The request leaves and no answer is heard; it reaches the server later. */
  dispatch(page: Page): void {
    if (page.member) this.disconnect(page, this.chance(50));
    if (!this.pending(page)) return;
    const typing = structuredClone(page.typing);
    const epoch = this.server.epochOf.get(page.typing);
    if (epoch) this.server.epochOf.set(typing, epoch);
    this.onTheWay.push({ person: page.person, typing, screen: page.screen });
  }

  async arrives(): Promise<void> {
    const [one] = this.onTheWay.splice(this.pick(this.onTheWay.length), 1);
    if (!one) return;
    await this.server.patch(one.person, one.typing, one.screen);
    this.delivered++;
  }

  /** The record goes to the recovery panel, and every record that follows it with it. */
  private toRecovery(page: Page, item: { typing: Typing; screen: string }): void {
    const gone = item.typing.writer;
    const follows = (t: Typing) => t.writer === gone || t.after.includes(gone);
    for (const entry of page.queue.filter((q) => follows(q.typing))) this.recovery.push(entry.screen);
    page.queue = page.queue.filter((q) => !follows(q.typing));
    if (follows(page.typing)) {
      this.recovery.push(page.screen);
      page.typing = this.freshTyping();
      page.screen = this.server.current;
    }
  }

  /** The page's own record was saved. */
  private answered(page: Page, sent: Typing, sentScreen: string, taken: number | null): void {
    const newer = page.typing.edits.filter((e) => writerOf(e.id) === sent.writer && numberOf(e.id) > lastOf(sent, sent.writer));
    if (newer.length === 0) {
      page.typing = this.freshTyping();
      page.screen = this.server.current;
    } else if (taken === null) {
      // the sent screen is the new start
      const writer = this.writer();
      let parents: string[] = [];
      const edits = newer.map((e, i) => {
        const edit = { id: `${writer}:${i + 1}`, parents, ops: e.ops };
        parents = [edit.id];
        return edit;
      });
      page.typing = { writer, base: sentScreen, heads: [], edits, after: [], room: null };
    }
    // (with `taken` and without the rule, the same record goes on: the marks say what of it was received)
  }

  // ── a run ──

  /** What a run does, and how often it usually does it. */
  private static readonly ACTIONS: readonly [name: string, weight: number][] = [
    ["type", 24], ["live", 8], ["send", 10], ["deliver", 8], ["join", 8], ["disconnect", 6], ["patch", 14], ["patchQueued", 6], ["reload", 3], ["late", 3],
    ["flush", 5], ["roomIdle", 2], ["roomLost", 3], ["roomOpen", 1], ["external", 3], ["olderPage", 2], ["damage", 2], ["crash", 3], ["purge", 1], ["receiving", 1], ["trim", 1], ["dispatch", 3], ["arrives", 3], ["vanish", 1],
  ];
  private weights: number[] | null = null;
  /** The people who act in this run. */
  private acting = 0;
  /** How often a run's typing takes a word out, in percent. */
  private deleting = 20;
  /** Records that lost an edit. A live page still has all of them, so only a reload shows the loss: a run types no more into such a record,
   *  which would number a new edit like one already sent. */
  private readonly damaged = new WeakSet<Typing>();
  private canType = (page: Page) => page.member !== null || !this.damaged.has(page.typing);

  /** Each run leans its own way (some actions left out, some three times as often, two people or three): one mix for all runs seldom gets the
   *  long orders some rules are for. Chosen at the first step, so a fixed case is not moved by it. */
  private mix(): number[] {
    if (this.weights) return this.weights;
    this.acting = 2 + this.pick(this.pages.length - 1);
    this.deleting = [20, 40][this.pick(2)]!;
    return (this.weights = TypingWorld.ACTIONS.map(([name, weight]) => weight * (name === "type" ? [1, 2][this.pick(2)]! : [0, 1, 1, 3][this.pick(4)]!)));
  }

  async step(): Promise<void> {
    const weights = this.mix();
    const page = this.pages[this.pick(this.acting)]!;
    let roll = this.pick(weights.reduce((a, b) => a + b, 0));
    const action = TypingWorld.ACTIONS[weights.findIndex((w) => (roll -= w) < 0)]![0];
    this.log.push(`${page.person.actorId}:${action}`);
    // (the history arrives before long: left on, every delivery after it would be "unknown")
    if (this.server.receiving && this.chance(40)) this.server.receiving = false;
    // a few words in a row, as people type
    if (action === "type") { for (let n = 1 + this.pick(3); n > 0 && this.canType(page); n--) this.type(page); }
    // one beat of live editing: typed, sent, and seen by everyone in the room
    else if (action === "live") {
      if (page.member) {
        this.type(page);
        this.send(page);
        for (const other of this.pages) this.deliver(other, 50);
      }
    }
    else if (action === "send") this.send(page, this.chance(15));
    else if (action === "deliver") this.deliver(page, 1 + this.pick(6));
    else if (action === "join") await this.join(page);
    else if (action === "disconnect") this.disconnect(page, this.chance(40));
    else if (action === "patch") await this.patch(page, { lost: this.chance(25), meanwhile: this.chance(20) ? 1 + this.pick(2) : 0 });
    else if (action === "patchQueued") { if (page.queue.length > 0) await this.patch(page, { queued: this.pick(page.queue.length), lost: this.chance(15) }); }
    else if (action === "reload") this.reload(page);
    else if (action === "late") { if (this.late.length > 0) this.lateArrives(); }
    else if (action === "flush") await this.server.roomFlush();
    else if (action === "roomIdle") await this.roomEnd("idle");
    else if (action === "roomLost") await this.roomEnd("lost");
    else if (action === "roomOpen") this.server.roomOpen();
    else if (action === "external") await this.externalEdit();
    // a page without `typing` saves the text it shows, which is what the open room holds
    else if (action === "olderPage") { if (this.server.open && !this.server.open.room.isClosed) await this.server.external(this.server.open.room.text); }
    else if (action === "damage") this.damage(page, this.lost(page));
    // the tab dies: a batch may still be on its way, the last write to the device did not happen, and the next page takes over
    else if (action === "crash") {
      if (page.member) this.disconnect(page, this.chance(50), true);
      this.damage(page, this.lost(page));
      this.reload(page);
    }
    else if (action === "purge") this.server.purge(this.chance(50) ? 1 : 40);
    else if (action === "vanish") this.vanish(page);
    else if (action === "dispatch") this.dispatch(page);
    else if (action === "arrives") { if (this.onTheWay.length > 0) await this.arrives(); }
    else if (action === "trim") { if (this.server.open) this.server.trimmed.add(this.server.open.epoch); }
    else this.server.receiving = true;
  }

  /** How much a failed write loses: mostly the last edit, sometimes a longer tail or the whole record. */
  private lost(page: Page): number {
    return this.chance(60) ? 1 : 1 + this.pick(Math.max(1, page.typing.edits.length));
  }

  async externalEdit(how?: { delete?: string; after?: string; line?: boolean }): Promise<string> {
    const text = this.server.current;
    const [pos, del, ins] = this.editOf(text, how);
    await this.server.external(Text.of(text.split("\n")).replace(pos, pos + del, Text.of(ins.split("\n"))).toString());
    return ins.trim();
  }

  async run(steps: number): Promise<void> {
    for (let i = 0; i < steps; i++) await this.step();
  }

  /** Everything still held anywhere is delivered. */
  async drain(): Promise<void> {
    this.server.receiving = false;
    for (const page of this.pages) if (page.member) this.disconnect(page, this.chance(50));
    while (this.late.length > 0 && this.chance(40)) this.lateArrives();
    for (let round = 0; this.pages.some((p) => p.queue.length > 0 || this.pending(p)); round++) {
      if (round > 20) throw new Error("records that can never be delivered");
      for (const page of this.pages) {
        for (let i = page.queue.length - 1; i >= 0; i--) if (i < page.queue.length) await this.patch(page, { queued: i });
        if (this.pending(page)) await this.patch(page);
      }
    }
    // and what was on its way may also arrive only now, after the records
    while (this.onTheWay.length > 0 && this.chance(70)) await this.arrives();
    this.onTheWay = [];
    while (this.late.length > 0 && this.chance(70)) this.lateArrives();
    await this.roomEnd("idle");
    this.late = [];
  }

  /** What the contract lost, doubled or cut, or null. */
  broken(): string | null {
    if (this.hasty > 0) return `${this.hasty} records went to the recovery panel before what they follow was delivered`;
    if (this.server.disagreed.length > 0) return `the product judges otherwise: ${this.server.disagreed[0]}`;
    const note = this.server.current;
    let cut = false;
    const found = typedWords(note, () => { cut = true; });
    if (cut) return `words cut apart: ${JSON.stringify(note)}`;
    const twice = found.find((w) => found.filter((o) => o === w).length > 1 + (this.server.doubledByMerge.get(w) ?? 0));
    if (twice) return `${twice} is in the note twice: ${JSON.stringify(note)}`;
    const kept = new Set([note, ...this.server.conflicts, ...this.recovery, ...this.vanished].flatMap((text) => typedWords(text)));
    const back = found.find((w) => this.server.removed.has(w) && !this.server.conflicts.some((c) => c.includes(w)));
    if (back) return `${back} was deleted and is back: ${JSON.stringify(note)}`;
    const lost = [...this.typed].filter((w) => !kept.has(w) && !this.deleted.has(w));
    return lost.length > 0 ? `${lost.join(" ")} gone, nobody deleted it: ${JSON.stringify(note)}` : null;
  }
}
