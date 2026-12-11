// The words of a note's weekly time slots (@onden/markdown noteSchedule.ts) — 「每週二 10:10–12:00」 — and the title of the
// day's class note. What is shown under a course note's title (components/courseSlots) and nothing else: no id, no JSON.
import { slotsOnDay, type ScheduleSlot, type ScheduleWeekday } from "@onden/markdown/note-schedule";
import type { useT } from "./i18n";

type Translate = ReturnType<typeof useT>;

/** Monday first, as the slots count (1 = Monday … 7 = Sunday). */
export const WEEKDAY_WORDS: Record<ScheduleWeekday, string> = { 1: "Mon.", 2: "Tue.", 3: "Wed.", 4: "Thu.", 5: "Fri.", 6: "Sat.", 7: "Sun." };

/** 「每週二 10:10–12:00」. */
export function slotPhrase(slot: Pick<ScheduleSlot, "weekday" | "start" | "end">, t: Translate): string {
  return t("Every {weekday} {start}–{end}", { weekday: t(WEEKDAY_WORDS[slot.weekday]), start: slot.start, end: slot.end });
}

/** The slots in week order (Monday first, then by start), the way they are read out. */
export function inWeekOrder<T extends Pick<ScheduleSlot, "weekday" | "start" | "end">>(slots: readonly T[]): T[] {
  return [...slots].sort((a, b) => a.weekday - b.weekday || a.start.localeCompare(b.start) || a.end.localeCompare(b.end));
}

/** 「12/8 課堂筆記」 for 2026-12-08: the title the day's class note starts with (renaming it later is fine: the note is
 *  found again by its mark, SCHEDULE_ATTR.classNote, never by this title). */
export function classNoteTitle(date: string, t: Translate): string {
  const [, month, day] = date.split("-");
  return t("{date} class notes", { date: `${Number(month)}/${Number(day)}` });
}

/** The slot of `note` meeting at `time` ("HH:MM") on `date` (YYYY-MM-DD), or null: start ≤ time < end, read with slotsOnDay
 *  (so a day skipped or moved by an override counts as it is drawn). */
export function meetingNow(note: { id: string; attrs?: Readonly<Record<string, string>> | null }, date: string, time: string): { slotId: string } | null {
  return slotsOnDay([note], date).find((slot) => slot.start <= time && time < slot.end) ?? null;
}
