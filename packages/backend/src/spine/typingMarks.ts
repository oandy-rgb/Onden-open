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
//   const writes = [...own, ...heldTyping(workspaceId, noteId, text)];       // what a new body version with `text` holds
//   await markVersion(workspaceId, noteId, versionKey, writes);             // inside the root write that minted it
//   (await readTypingMarks(workspaceId, noteId)).taken(writer, born)        // → 0 none, 3 the first three, "unknown"
import { sql } from "kysely";
import { addDays, isCalendarDay } from "@onden/markdown";
import { db } from "../dbKysely.js";
import { localDayId } from "../localDay.js";
import { sha256Hex } from "../utils.js";

const TYPING_MARK_DAYS = 30;
/** A writer's name is at most an engine edit id's writer (modules/collab/engine.ts MAX_ID). */
const MAX_WRITER = 80;
const MAX_MARKS = 10_000;

/** One writer's edits up to `n` are being stored. `born`: the day this writer was made, as the server knew it; `by`: the signed-in person. */
export type TypingWrite = { writer: string; n: number; born: string; by: string };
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
    if (!held || mark.n > held.n || (mark.n === held.n && mark.at > held.at)) by.set(mark.writer, mark);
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

/**
 * What the note has taken, read once. `taken(writer, born)`: how many of this writer's edits (0: none), or "unknown": it may have been forgotten,
 * or the earlier versions are still arriving here (their marks with them).
 */
export async function readTypingMarks(workspaceId: string, noteId: string): Promise<{ taken(writer: string, born: string): number | "unknown" }> {
  const arriving = (await sql`SELECT 1 FROM sync_join WHERE workspace_id = ${workspaceId}::uuid AND history_state = 'arriving'`.execute(db)).rows.length > 0;
  const rows = arriving ? [] : (await sql<{ typing_marks: TypingMarks }>`
    SELECT typing_marks FROM note_versions WHERE note_id = ${noteId}::uuid AND unit = 'body' AND typing_marks IS NOT NULL AND workspace_id = ${workspaceId}::uuid`.execute(db)).rows;
  const all = typingMarksTogether(rows.map((r) => r.typing_marks));
  const counts = new Map((all?.of ?? []).map((m) => [m.writer, m.n]));
  return {
    taken: (writer, born) => (arriving ? "unknown" : counts.get(writer) ?? (!all || born > all.to ? 0 : "unknown")),
  };
}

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
  const { writer, n, born, by, at, ...rest } = m as Record<string, unknown>;
  return Object.keys(rest).length === 0 && typeof writer === "string" && writer.length > 0 && writer.length <= MAX_WRITER
    && typeof n === "number" && Number.isSafeInteger(n) && n > 0 && typeof by === "string" && by.length <= MAX_WRITER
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
