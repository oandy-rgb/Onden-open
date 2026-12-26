// What the 日程 page's calendar leaves out, chosen in its left column (Google Calendar's 「我的日曆」 checkboxes,
// 業主 2026-12-13): kinds of things (tasks, classes, focus records, the tasks due), spaces and subscribed calendars.
// Only what is drawn: nothing is written, no permission changes. Kept on this device (lib/prefs), and one store,
// so the calendar (modules/daily/day) and 「待辦」 (modules/tasks) read the same choice.
// Stored as what is hidden, so a new space or calendar shows until it is unticked.

import { useSyncExternalStore } from "react";
import { registerModuleState } from "../moduleState";
import { PREFS, getPrefJson, setPrefJson } from "../prefs";

/** The kinds the left column's 「我的」 ticks. */
export type CalendarKind = "task" | "course" | "focus" | "due";
export const CALENDAR_KINDS: readonly CalendarKind[] = ["task", "course", "focus", "due"];

/** What is left out: each list holds what is unticked. */
export type CalendarFilter = { kinds: readonly CalendarKind[]; spaces: readonly string[]; calendars: readonly string[] };

const NOTHING_HIDDEN: CalendarFilter = { kinds: [], spaces: [], calendars: [] };

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []);

function read(): CalendarFilter {
  const raw = getPrefJson(PREFS.tasksCalendarHidden) as Partial<Record<keyof CalendarFilter, unknown>> | null;
  if (!raw || typeof raw !== "object") return NOTHING_HIDDEN;
  return {
    kinds: strings(raw.kinds).filter((k): k is CalendarKind => (CALENDAR_KINDS as readonly string[]).includes(k)),
    spaces: strings(raw.spaces),
    calendars: strings(raw.calendars),
  };
}

let current: CalendarFilter | null = null;
const listeners = new Set<() => void>();
const get = () => (current ??= read());
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

registerModuleState({ name: "calendarFilter", scope: "ui", clear: () => { current = null; } });

/** Shows or hides one thing: a kind, a space or a calendar (by id). */
export function setShown(list: keyof CalendarFilter, id: string, shown: boolean): void {
  const before = get();
  const others = (before[list] as readonly string[]).filter((x) => x !== id);
  current = { ...before, [list]: shown ? others : [...others, id] };
  setPrefJson(PREFS.tasksCalendarHidden, current);
  for (const listener of [...listeners]) listener();
}

/** Only `spaceId` shown out of `all` (null: every space): the phone's one-choice space menu. */
export function showOnlySpace(all: readonly string[], spaceId: string | null): void {
  current = { ...get(), spaces: spaceId ? all.filter((id) => id !== spaceId) : [] };
  setPrefJson(PREFS.tasksCalendarHidden, current);
  for (const listener of [...listeners]) listener();
}

export function useCalendarFilter(): CalendarFilter {
  return useSyncExternalStore(subscribe, get, () => NOTHING_HIDDEN);
}

export const isShown = (filter: CalendarFilter, list: keyof CalendarFilter, id: string): boolean => !(filter[list] as readonly string[]).includes(id);
