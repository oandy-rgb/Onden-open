// A note's weekly time slots (a course meeting every Tuesday 10:10–12:00): the
// shape, its validation, its merge, and which slots fall on a day. Kept as one
// reserved attribute on the note (SCHEDULE_ATTR.schedule); decision:
// docs/decisions/weekly-timetable-note-attribute.md. Pure; the server checks a
// write with isNoteScheduleValue, merges a concurrent one with mergeNoteSchedule
// (services/attributeWrites.ts), and the app reads with decodeNoteSchedule /
// slotsOnDay.
//
// A slot is not a task: it has no checkbox and is never written into a body.

import { weekdayOf } from "./calendar.js";
import { isJsonRecord, mergeItemsById } from "./jsonMerge.js";
import { isHexColor } from "./color.js";
import { isUuid } from "./uuid.js";
import { SCHEDULE_ATTR } from "./sharedContract.js";

export { SCHEDULE_ATTR };

/** 1 = Monday … 7 = Sunday (ISO). */
export type ScheduleWeekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;

/** One weekly slot. Times are wall clock "HH:MM" in the workspace's zone, `end` later than `start`. */
export type ScheduleSlot = {
  /** Stable short id: the merge matches slots by it; an override names it. */
  id: string;
  weekday: ScheduleWeekday;
  start: string;
  end: string;
  /** First day it holds (YYYY-MM-DD), e.g. the term's start. */
  from?: string;
  /** Last day it holds. A permanent change of time: this slot gets `until`, a new slot `from`. */
  until?: string;
};

/** One day of one slot changed: `skip` (no class that day) or `move` (only this once, to another day or time). No editor yet. */
type ScheduleOverride = {
  /** `${slotId}:${date}`: one override per slot and day, so two devices that each change that day meet in the merge. */
  id: string;
  slotId: string;
  date: string;
  kind: "skip" | "move";
  toDate?: string;
  toStart?: string;
  toEnd?: string;
  label?: string;
};

type NoteSchedule = { slots: ScheduleSlot[]; overrides?: ScheduleOverride[] };

/** At most this many slots and overrides on one note: a week of a full timetable fits many times over. */
export const SCHEDULE_MAX_SLOTS = 50;
const SCHEDULE_MAX_OVERRIDES = 400;

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const SLOT_ID = /^[A-Za-z0-9_-]{1,32}$/;
const isClock = (v: unknown): v is string => typeof v === "string" && CLOCK.test(v);
const isDay = (v: unknown): v is string => typeof v === "string" && DAY.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`))
  && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v);

function isSlot(v: unknown): v is ScheduleSlot {
  if (!isJsonRecord(v)) return false;
  const { id, weekday, start, end, from, until } = v;
  return typeof id === "string" && SLOT_ID.test(id)
    && typeof weekday === "number" && Number.isInteger(weekday) && weekday >= 1 && weekday <= 7
    && isClock(start) && isClock(end) && start < end
    && (from === undefined || isDay(from)) && (until === undefined || isDay(until))
    && (from === undefined || until === undefined || from <= until);
}

function isOverride(v: unknown): v is ScheduleOverride {
  if (!isJsonRecord(v)) return false;
  const { id, slotId, date, kind, toDate, toStart, toEnd, label } = v;
  if (typeof slotId !== "string" || !SLOT_ID.test(slotId) || !isDay(date) || id !== `${slotId}:${date}`) return false;
  if (label !== undefined && (typeof label !== "string" || label.length > 200)) return false;
  if (kind === "skip") return toDate === undefined && toStart === undefined && toEnd === undefined;
  if (kind !== "move") return false;
  if (toDate !== undefined && !isDay(toDate)) return false;
  if ((toStart === undefined) !== (toEnd === undefined)) return false;
  return toStart === undefined || (isClock(toStart) && isClock(toEnd) && toStart < (toEnd as string));
}

const unique = (ids: string[]) => new Set(ids).size === ids.length;

function isSchedule(v: unknown): v is NoteSchedule {
  if (!isJsonRecord(v) || !Array.isArray(v.slots) || v.slots.length > SCHEDULE_MAX_SLOTS || !v.slots.every(isSlot)) return false;
  if (!unique(v.slots.map((s) => s.id))) return false;
  if (v.overrides === undefined) return true;
  return Array.isArray(v.overrides) && v.overrides.length <= SCHEDULE_MAX_OVERRIDES && v.overrides.every(isOverride)
    && unique(v.overrides.map((o) => o.id));
}

/** The stored text read as a schedule, or null for none, unreadable text or a value that breaks a rule. */
export function decodeNoteSchedule(raw: string | null | undefined): NoteSchedule | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    return isSchedule(value) ? value : null;
  } catch {
    return null;
  }
}

/** Whether a client may store this text under SCHEDULE_ATTR.schedule ("" is removing it, also accepted). */
export function isNoteScheduleValue(raw: string): boolean {
  return raw === "" || decodeNoteSchedule(raw) !== null;
}

/** The stored text: slots in the order given, `overrides` left out when there are none. */
export function encodeNoteSchedule(schedule: NoteSchedule): string {
  const overrides = schedule.overrides ?? [];
  return JSON.stringify(overrides.length > 0 ? { slots: schedule.slots, overrides } : { slots: schedule.slots });
}

// ── Merge ────────────────────────────────────────────────────────────────────

/** A slot or a day override both sides changed differently (or one removed while the other changed it). */
export type ScheduleConflict = { list: "slots" | "overrides"; id: string };

/** Three-way merge of a schedule saved from `base` into the one `stored` meanwhile (services/attributeWrites.ts, the write
 *  side, as a drawing): slots and overrides are each merged by id (jsonMerge mergeItemsById) — a slot each side added both
 *  stay, one side's edit of a slot the other did not touch is kept, an edit beats a removal. What both changed differently
 *  keeps `incoming`'s version and is reported: a skip on one device and a move of the same day on the other is the same
 *  override id, so it is one of these, and the person chooses (the inbox's conflict with Revert). Unreadable sides count as
 *  empty. An override whose slot the merge removed is dropped (it means nothing without its slot). */
export function mergeNoteSchedule(base: string | null | undefined, stored: string | null | undefined, incoming: string): { value: string; conflicts: ScheduleConflict[] } {
  const b = decodeNoteSchedule(base) ?? { slots: [] };
  const s = decodeNoteSchedule(stored) ?? { slots: [] };
  const i = decodeNoteSchedule(incoming) ?? { slots: [] };
  const conflicts: ScheduleConflict[] = [];
  const slots = mergeItemsById(b.slots, [s.slots, i.slots], (id) => conflicts.push({ list: "slots", id }));
  const slotIds = new Set(slots.map((slot) => slot.id));
  const overrides = mergeItemsById(b.overrides ?? [], [s.overrides ?? [], i.overrides ?? []], (id) => conflicts.push({ list: "overrides", id }))
    .filter((o) => slotIds.has(o.slotId));
  // Two sides that each reached the cap: keep the first ones rather than store a value the rule refuses.
  const within = (max: number) => <T>(_: T, n: number) => n < max;
  return {
    value: encodeNoteSchedule({ slots: slots.filter(within(SCHEDULE_MAX_SLOTS)), overrides: overrides.filter(within(SCHEDULE_MAX_OVERRIDES)) }),
    conflicts,
  };
}

/** What a merge conflict reverts to: `merged` with only the items both sides changed taken back from `overridden`
 *  (swapped, removed when that side had none, re-added when only it had it). Saved over the schedule as it is now with
 *  `merged` as base, so slots changed since stay. */
export function revertNoteScheduleConflicts(merged: string, overridden: string, conflicts: readonly ScheduleConflict[]): string {
  const doc = decodeNoteSchedule(merged) ?? { slots: [] };
  const theirs = decodeNoteSchedule(overridden) ?? { slots: [] };
  const slots = [...doc.slots];
  const overrides = [...(doc.overrides ?? [])];
  const swap = <T extends { id: string }>(items: T[], other: readonly T[], id: string) => {
    const back = other.find((item) => item.id === id);
    const at = items.findIndex((item) => item.id === id);
    if (at < 0) { if (back) items.push(back); }
    else if (back) items[at] = back;
    else items.splice(at, 1);
  };
  for (const c of conflicts) {
    if (c.list === "slots") swap(slots, theirs.slots, c.id);
    else swap(overrides, theirs.overrides ?? [], c.id);
  }
  return encodeNoteSchedule({ slots, overrides });
}

// ── Reading a day ────────────────────────────────────────────────────────────

/** The ISO weekday (1 = Monday … 7 = Sunday) of a YYYY-MM-DD. */
const isoWeekdayOf = (date: string): ScheduleWeekday => ((weekdayOf(date) + 6) % 7 + 1) as ScheduleWeekday;

const holdsOn = (slot: ScheduleSlot, date: string) => (slot.from === undefined || slot.from <= date) && (slot.until === undefined || date <= slot.until);

/** A note as slotsOnDay reads it: its id and its attributes (the app's ContentNode has both). */
type ScheduledNote = { id: string; attrs?: Readonly<Record<string, string>> | null };

/** One meeting on a day. `color` is the note's own colour (`_color`) when it has one; `tone` is a fixed number from the
 *  note's id (0 … SCHEDULE_TONES - 1) for a palette when it has none: the same note is the same colour every time. */
type DaySlot = {
  noteId: string;
  slotId: string;
  start: string;
  end: string;
  color: string | null;
  tone: number;
  /** Moved here (or to this time) for this once by an override. */
  moved: boolean;
  label?: string;
};

/** How many palette tones `tone` picks from. */
const SCHEDULE_TONES = 8;

/** A fixed tone for a note id: FNV-1a of the id, so it does not change between sessions or devices. */
function scheduleTone(noteId: string): number {
  let h = 0x811c9dc5;
  for (let n = 0; n < noteId.length; n++) h = Math.imul(h ^ noteId.charCodeAt(n), 0x01000193);
  return (h >>> 0) % SCHEDULE_TONES;
}

/** Every slot that meets on `date` (YYYY-MM-DD), from each note's schedule: its weekly slots on that weekday within
 *  from / until, less the days an override skips or moves away, plus the meetings an override moves onto it. Sorted by
 *  start, then end, then note and slot id. Notes without a readable schedule give nothing. `tone` is 0 … 7.
 *  Use: slotsOnDay(nodes, "2026-12-08") → [{ noteId, slotId, start: "10:10", end: "12:00", color, tone, moved: false }]. */
export function slotsOnDay(notes: readonly ScheduledNote[], date: string): DaySlot[] {
  const weekday = isoWeekdayOf(date);
  const out: DaySlot[] = [];
  for (const note of notes) {
    const schedule = decodeNoteSchedule(note.attrs?.[SCHEDULE_ATTR.schedule]);
    if (!schedule) continue;
    const own = note.attrs?.["_color"];
    const color = own && isHexColor(own) ? own : null;
    const tone = scheduleTone(note.id);
    const bySlot = new Map(schedule.slots.map((slot) => [slot.id, slot]));
    const overrides = schedule.overrides ?? [];
    for (const slot of schedule.slots) {
      if (slot.weekday !== weekday || !holdsOn(slot, date)) continue;
      if (overrides.some((o) => o.slotId === slot.id && o.date === date)) continue; // skipped, or moved (re-added below)
      out.push({ noteId: note.id, slotId: slot.id, start: slot.start, end: slot.end, color, tone, moved: false });
    }
    for (const o of overrides) {
      const slot = bySlot.get(o.slotId);
      if (!slot || o.kind !== "move" || (o.toDate ?? o.date) !== date) continue;
      // An override on a day the slot does not meet changes nothing.
      if (isoWeekdayOf(o.date) !== slot.weekday || !holdsOn(slot, o.date)) continue;
      out.push({
        noteId: note.id, slotId: slot.id, start: o.toStart ?? slot.start, end: o.toEnd ?? slot.end, color, tone, moved: true,
        ...(o.label ? { label: o.label } : {}),
      });
    }
  }
  return out.sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end)
    || (a.noteId < b.noteId ? -1 : a.noteId > b.noteId ? 1 : 0) || (a.slotId < b.slotId ? -1 : a.slotId > b.slotId ? 1 : 0));
}


// ── The day's class note ─────────────────────────────────────────────────────

/** The value of SCHEDULE_ATTR.classNote on the note made by 「開今天的課堂筆記」: which note's which slot, on which day. A
 *  rename or a move of the class note does not change it, so the same button finds it again. */
export const classNoteKey = (courseNoteId: string, slotId: string, date: string): string => `${courseNoteId}/${slotId}/${date}`;

/** Whether a client may store this text under SCHEDULE_ATTR.classNote. */
export function isClassNoteKey(raw: string): boolean {
  const parts = raw.split("/");
  return parts.length === 3 && isUuid(parts[0]!) && SLOT_ID.test(parts[1]!) && isDay(parts[2]);
}
