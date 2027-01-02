// Which typing a note has taken: "writer w's first n edits are in the text of this version (or listed as a conflict beside it)". The one owner of
// these marks: what is written on a version, how long it counts, what travels, and the answer to "has this been taken" (docs/architecture/
// proposals/offline-typing-one-record-2026-12-28.md §2, §3). A live room's storing and, later, a delivery of an offline record both ask here.
//
// A writer is one editor instance; it numbers its own edits 1, 2, …. A version minted here carries only the marks IT added (note_versions.typing_marks,
// migration 359); the marks of a note are those of every version of it held here, put together (typingMarksTogether: the highest n per writer). So
// they travel with the versions (spine/historyLayer.ts) and a restore of an older text never takes one away. A device that keeps only some of the
// versions it is sent gets the marks of the others on one it keeps: put together, that says the same.
//
// Forgetting old writers. A mark not renewed for TYPING_MARK_DAYS stops counting once a later write says so (`to`). Every mark's day is at least
// its writer's `born`, so a forgotten mark's writer was born before `to`: a writer born after it with no mark has had nothing taken, and any other
// writer with no mark is "unknown", never "not taken". A node with a slow clock only forgets later.
//
// A delivery of typing recorded without a room (a save that carries `typing`) is judged here too (judgeTyping): what is stored of it, and what
// is refused. The one gate of a note's room that such a save holds is offered from modules/collab/rooms.ts (withTypingGate).
//
//   const writes = [...own, ...heldTyping(workspaceId, noteId, text)];       // what a new body version with `text` holds
//   await markVersion(workspaceId, noteId, versionKey, writes);             // inside the root write that minted it
//   (await readTypingMarks(workspaceId, noteId)).taken(writer, born)        // → 0 none, 3 the first three, "unknown"
import { sql } from "kysely";
import { addDays, isCalendarDay } from "@onden/markdown";
import { Replica, type LiveEdit, type ReplicaSnapshot } from "@onden/markdown/replay";
import { db } from "../dbKysely.js";
import { localDayId } from "../localDay.js";
import { sha256Hex } from "../utils.js";

const TYPING_MARK_DAYS = 30;
/** A writer's name is at most an engine edit id's writer (modules/collab/engine.ts MAX_ID). */
const MAX_WRITER = 80;
const MAX_MARKS = 10_000;

/** Nothing more is taken of a writer: `followed`, another writer has taken over from it (what was taken stays taken); `stopped`, its record and
 *  what was stored of it do not add up, so no delivery that names it is used at all. */
type TypingEnd = "followed" | "stopped";
/** One writer's edits up to `n` are being stored (0: none, and the mark says the writer was delivered). `born`: the day this writer was made,
 *  as the server knew it; `by`: the signed-in person, or "" where another's delivery carried them in and nobody knows whose they are. */
export type TypingWrite = { writer: string; n: number; born: string; by: string; end?: TypingEnd };
type TypingMark = TypingWrite & { at: string };
/** note_versions.typing_marks. `to`: marks older than this day no longer count. */
export type TypingMarks = { to: string; of: TypingMark[] };

/** Today on this node (UTC): the day marks are dated with and a writer is born on. */
export const typingDay = (): string => localDayId(new Date(), { timeZone: "UTC", dayStartHour: 0 });

/** The name of the edit a room makes for a text saved outside it: it says which room and which text, so a reader can tell the text is the note's. */
export const storedWriter = (roomEpoch: string, markdown: string): string => `stored-${roomEpoch}-${Buffer.from(sha256Hex(markdown), "hex").toString("base64url")}`;

/** What a version made on `day` carries for `writes`; null when it adds nothing. */
function marksFor(writes: readonly TypingWrite[], day: string): TypingMarks | null {
  if (writes.length === 0) return null;
  const of = latest(writes.map((w) => ({ ...w, at: w.born > day ? w.born : day })));
  return { to: addDays(day, -TYPING_MARK_DAYS), of };
}

/** The highest mark of each writer (the latest dated of two equal ones), by writer. */
function latest(marks: readonly TypingMark[]): TypingMark[] {
  const by = new Map<string, TypingMark>();
  for (const mark of marks) {
    const held = by.get(mark.writer);
    const newer = !held || mark.n > held.n || (mark.n === held.n && mark.at > held.at) ? mark : held;
    // an end is never taken back, and `stopped` says more than `followed`
    const end = held?.end === "stopped" || mark.end === "stopped" ? "stopped" : held?.end ?? mark.end;
    by.set(mark.writer, end ? { ...newer, end } : newer);
  }
  return [...by.values()].sort((a, b) => (a.writer < b.writer ? -1 : a.writer > b.writer ? 1 : 0));
}

/** Everything that still counts among the marks of several versions, or null when nothing was ever marked. The same whatever the order, and
 *  putting the same marks in again changes nothing. */
export function typingMarksTogether(marks: readonly TypingMarks[]): TypingMarks | null {
  if (marks.length === 0) return null;
  const to = marks.reduce((max, m) => (m.to > max ? m.to : max), "");
  return { to, of: latest(marks.flatMap((m) => m.of).filter((m) => m.at >= to)) };
}

/** Write what `writes` adds on the version `versionKey` of a note's text, in the transaction that minted it. */
export async function markVersion(workspaceId: string, noteId: string, versionKey: string, writes: readonly TypingWrite[]): Promise<void> {
  const marks = marksFor(writes, typingDay());
  if (!marks) return;
  await sql`UPDATE note_versions SET typing_marks = ${JSON.stringify(marks)}::jsonb
     WHERE note_id = ${noteId}::uuid AND unit = 'body' AND version_key = ${versionKey} AND workspace_id = ${workspaceId}::uuid`.execute(db);
}

/** What a note holds of one writer. */
type TakenMark = { n: number; by: string; end?: TypingEnd };
/** A writer's mark; null: nothing of it was ever delivered; "unknown": it may have been forgotten, or the earlier versions are still arriving. */
type MarkRead = (writer: string, born: string) => TakenMark | null | "unknown";

/**
 * What the note has taken, read once. `taken(writer, born)`: how many of this writer's edits (0: none), or "unknown": it may have been forgotten,
 * or the earlier versions are still arriving here (their marks with them). `mark` also says whose they are and whether the writer has ended.
 */
export async function readTypingMarks(workspaceId: string, noteId: string): Promise<{ taken(writer: string, born: string): number | "unknown"; mark: MarkRead }> {
  const arriving = (await sql`SELECT 1 FROM sync_join WHERE workspace_id = ${workspaceId}::uuid AND history_state = 'arriving'`.execute(db)).rows.length > 0;
  const rows = arriving ? [] : (await sql<{ typing_marks: TypingMarks }>`
    SELECT typing_marks FROM note_versions WHERE note_id = ${noteId}::uuid AND unit = 'body' AND typing_marks IS NOT NULL AND workspace_id = ${workspaceId}::uuid`.execute(db)).rows;
  const all = typingMarksTogether(rows.map((r) => r.typing_marks));
  const marks = new Map((all?.of ?? []).map((m) => [m.writer, m]));
  const mark: MarkRead = (writer, born) => (arriving ? "unknown" : marks.get(writer) ?? (!all || born > all.to ? null : "unknown"));
  return {
    mark,
    taken: (writer, born) => { const read = mark(writer, born); return read === "unknown" ? read : read?.n ?? 0; },
  };
}

// ── a delivery of recorded typing ───────────────────────────────────────────

/** What a page recorded of its typing without a room (or since it left one): a text the note holds (`base`, its edits `heads`), the edits made on
 *  it, and the day each writer in it was made. */
type TypingRecord = ReplicaSnapshot & { born: Record<string, string> };
/** `typing` of a save: the writer delivering, its record, the writers it took over (each delivered first), and the room it came out of.
 *  `carry`: the edits of other editors in the record (a lost room's, which the note may never have had) are saved too, and marked as theirs,
 *  so that their own delivery adds nothing and their words stay if they never come back. */
export type TypingDelivery = { writer: string; record: TypingRecord; after: string[]; room?: { epoch: string; version: number } | undefined; carry?: boolean | undefined };

type TypingVerdict =
  /** Nothing is written: the page keeps the record for the person (the recovery panel). */
  | { kind: "unusable" }
  /** Nothing is written: the records of `waiting` are delivered first. */
  | { kind: "out_of_order"; waiting: string[] }
  /** Save `text` merged from `base`, and mark `writes` in the same transaction. `base`: what of the record the note had taken already. */
  | { kind: "save"; base: string; text: string; writes: TypingWrite[] };

const writerOfEdit = (id: string): string => id.slice(0, id.lastIndexOf(":"));
/** The number of the last edit of `writer` in the record (0: none). */
export const lastOfWriter = (edits: readonly LiveEdit[], writer: string): number =>
  edits.reduce((n, e) => (writerOfEdit(e.id) === writer ? Math.max(n, Number(e.id.slice(writer.length + 1))) : n), 0);

/** The sha256 (hex) of the text an outside save's edit stands for, or null for a writer that is a person's editor (`storedWriter`). */
export function storedTextHash(writer: string): string | null {
  const named = /^stored-[a-z0-9]+-([A-Za-z0-9_-]{43})$/.exec(writer);
  return named ? Buffer.from(named[1]!, "base64url").toString("hex") : null;
}

/** Whether the note marks the delivering writer, or one it takes over, under another login: the record is not this person's to deliver. What it
 *  holds may be in the note already, edited since, and marks of another login say nothing about what this person typed. */
const anothersTyping = ({ writer, record, after }: TypingDelivery, by: string, mark: MarkRead): boolean => [writer, ...after].some((w) => {
  const held = mark(w, record.born[w] ?? "");
  return held !== null && held !== "unknown" && held.by !== "" && held.by !== by;
});

/**
 * What to do with `delivery` of the signed-in person `by`, who shows `screen`. `mark`: what the note has taken (readTypingMarks). `tied`: whether
 * the text with this sha256 is one the note holds or showed here. Reads nothing and writes nothing.
 */
export function judgeTyping(delivery: TypingDelivery, screen: string, by: string, mark: MarkRead, tied: (hash: string) => boolean, today = typingDay()): TypingVerdict {
  const { writer, record, after, room } = delivery;
  const unusable = { kind: "unusable" } as const;
  // a day later than today would never be forgotten; a writer whose day the record does not say may have been forgotten already
  const bornOf = (w: string): string => { const day = record.born[w]!; return day > today ? today : day; };
  const named = new Set([writer, ...after, ...record.edits.map((e) => writerOfEdit(e.id)).filter((w) => storedTextHash(w) === null)]);
  if ([...named].some((w) => record.born[w] === undefined)) return unusable;
  const marks = new Map([...named].map((w) => [w, mark(w, bornOf(w))] as const));
  const known = (w: string): TakenMark | null => marks.get(w) as TakenMark | null;
  // a room's record starts on a stored text that holds every earlier edit of its editor: one with none of theirs after it lacks nothing of them
  const earlierInBase = (w: string): boolean => w === writer && !!delivery.carry && room !== undefined && lastOfWriter(record.edits, w) === 0;
  // `past`: the note holds words of this page, or of one it took over from, that the record does not say it has: this page may have put them in again
  // as its own. Another editor's are only words this page never saw: they were never on its screen, or the record would not draw it.
  const past = (w: string, read: TakenMark): boolean => (w === writer || after.includes(w)) && read.n > lastOfWriter(record.edits, w) && !earlierInBase(w);
  for (const [w, read] of marks) {
    if (read === "unknown" || read?.end === "stopped" || (read !== null && past(w, read))) return unusable;
  }
  if (anothersTyping(delivery, by, mark)) return unusable;
  const own = known(writer);
  const mine = own?.n ?? 0;
  const last = lastOfWriter(record.edits, writer);
  if (own?.end === "followed" && last > mine) return unusable;
  const waiting = after.filter((w) => { const read = known(w); return read === null || read.n < lastOfWriter(record.edits, w); });
  if (waiting.length > 0) return { kind: "out_of_order", waiting };
  if (!tied(sha256Hex(record.base))) return unusable;

  let unrecognised = false;
  const covered = (edit: LiveEdit): boolean => {
    const w = writerOfEdit(edit.id);
    const hash = storedTextHash(w);
    if (hash !== null) {
      if (tied(hash)) return true;
      unrecognised = true;
      return false;
    }
    return Number(edit.id.slice(w.length + 1)) <= (w === writer ? mine : known(w)?.n ?? 0);
  };
  const read = Replica.render(record, covered, delivery.carry ? () => true : (edit) => writerOfEdit(edit.id) === writer);
  if (!read.ok) return unusable;
  const write = (w: string, n: number, who: string, end?: TypingEnd): TypingWrite => ({ writer: w, n, born: bornOf(w), by: who, ...(end ? { end } : {}) });
  if (read.screen !== screen) {
    // The record is missing a part of what is on the screen. Saved whole only where nothing of it can be in the note already: it came out of
    // no room, follows no record, and none of this writer's edits was taken. The writer ends with it: its record and the note do not add up.
    if (room !== undefined || after.length > 0 || mine !== 0) return unusable;
    return { kind: "save", base: record.base, text: screen, writes: [write(writer, last, by, "stopped")] };
  }
  if (unrecognised || read.touchesUncovered) return unusable;
  const others = !delivery.carry ? [] : [...named].filter((w) => w !== writer && !after.includes(w) && lastOfWriter(record.edits, w) > (known(w)?.n ?? 0));
  return {
    kind: "save", base: read.base, text: read.incoming,
    writes: [write(writer, last, by), ...after.map((w) => write(w, known(w)!.n, known(w)!.by, "followed")),
      ...others.map((w) => write(w, lastOfWriter(record.edits, w), known(w)?.by ?? ""))],
  };
}

/** Whether writing `writes` would say anything the note's marks do not say yet. */
export const typingWritesAreNews = (writes: readonly TypingWrite[], mark: MarkRead): boolean => writes.some((w) => {
  const held = mark(w.writer, w.born);
  return held === null || held === "unknown" || held.n < w.n || (w.end !== undefined && held.end !== w.end && held.end !== "stopped");
});

// ── the note's room, while a delivery is under way ──────────────────────────

/** What a delivery asks of the room that is open for its note (modules/collab/rooms.ts). */
export type TypingRoom = {
  /** This making of the room. */
  epoch: string;
  /** Puts these editors out of the room for good, where they are this person's own; what they had sent is stored first. */
  seal(writers: readonly string[]): Promise<void>;
  /** Stores what the room holds, which marks it. */
  flush(): Promise<void>;
  /** Hands the room the edits of one of its own editors that it does not hold yet, and stores them. `rewritten`: it holds another edit under one
   *  of their ids. `not_here`: it is not the room to do it. */
  deliver(writer: string, version: number, edits: readonly LiveEdit[]): Promise<"stored" | "rewritten" | "not_here">;
};
type TypingGate = <T>(workspaceId: string, noteId: string, writer: string, actor: string, run: (room: TypingRoom | null) => Promise<T>) => Promise<T>;
let gate: TypingGate | null = null;
export function offerTypingGate(offered: TypingGate): void { gate = offered; }
/** Runs `run` holding the note's one gate: no room opens for the note and `writer`'s batches are turned away until it ends. Taken before the event
 *  lock, never inside it (a room's store takes that lock). `room`: the one open now, when `actor` may type in it. */
export const withTypingGate: TypingGate = (workspaceId, noteId, writer, actor, run) => (gate ? gate(workspaceId, noteId, writer, actor, run) : run(null));

// ── typing held in memory ───────────────────────────────────────────────────

/** Which edits, typed somewhere in this process and not stored yet, the text `markdown` of this note already holds (a live room's: someone saved
 *  what their editor showed). Asked inside the save, so the marks commit with the text. */
type HeldTyping = (workspaceId: string, noteId: string, markdown: string) => TypingWrite[];
const holders = new Set<HeldTyping>();
export function offerHeldTyping(holder: HeldTyping): void { holders.add(holder); }
export const heldTyping = (workspaceId: string, noteId: string, markdown: string): TypingWrite[] => [...holders].flatMap((h) => h(workspaceId, noteId, markdown));

// ── travelling with a version (spine/historyLayer.ts) ───────────────────────

const isMark = (m: unknown): boolean => {
  if (typeof m !== "object" || m === null) return false;
  const { writer, n, born, by, at, end, ...rest } = m as Record<string, unknown>;
  return Object.keys(rest).length === 0 && typeof writer === "string" && writer.length > 0 && writer.length <= MAX_WRITER
    && typeof n === "number" && Number.isSafeInteger(n) && n >= 0 && (end === undefined || end === "followed" || end === "stopped") && typeof by === "string" && by.length <= MAX_WRITER
    && typeof born === "string" && isCalendarDay(born) && typeof at === "string" && isCalendarDay(at) && at >= born;
};

/** Whether a received version's marks are marks. */
export function typingMarksFit(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const { to, of, ...rest } = value as Record<string, unknown>;
  return Object.keys(rest).length === 0 && typeof to === "string" && isCalendarDay(to) && Array.isArray(of) && of.length <= MAX_MARKS && of.every(isMark);
}

/** The marks of each note's text versions among `versions`, put together: what a receiver that keeps only some of them (a device without the earlier
 *  versions takes those of the heads) is given once, on one it keeps (spine/historyLayer.ts). Notes none of whose versions are marked are absent. */
export function typingMarksByNote(versions: readonly { noteId: string; unit: string; typingMarks?: TypingMarks }[]): Map<string, TypingMarks> {
  const marked = new Map<string, TypingMarks[]>();
  for (const v of versions) if (v.unit === "body" && v.typingMarks) marked.set(v.noteId, [...marked.get(v.noteId) ?? [], v.typingMarks]);
  return new Map([...marked].map(([note, marks]) => [note, typingMarksTogether(marks)!] as const));
}
