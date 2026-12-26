// The workspace's calendar clock as the person sees it: a time zone with a
// plain name and its offset, and the hour a day starts at (Settings › Time,
// the travel question). The clock itself lives on the server (backend
// localDay.ts); lib/localDate.ts reads it for "today". Nothing here writes.

import { dateIdAt } from "./localDate";

export { deviceTimeZone, zoneOffsetMinutes } from "./localDate";
// The names of zones are a module of their own: only the screens that show a zone load them.
export { allTimeZones, cityOf, commonZoneName, commonZones, formatOffset, zoneLabel, zoneName } from "./zoneNames";

/** The zone the workspace's days are cut in, from the loaded bootstrap: the
 *  owner's choice, else the server's (ONDEN_TIMEZONE), else undefined (the
 *  browser's own stands in until the server says). */
export function workspaceZoneOf(data: { workspace?: { time_zone?: string | null } | null; timezone?: string | null }): string | undefined {
  return data.workspace?.time_zone ?? data.timezone ?? undefined;
}

/** A "day starts at" hour as the clock shows it: 04:00. */
export function hourLabel(hour: number): string {
  return `${String(hour).padStart(2, "0")}:00`;
}

/** Today's id on a clock — a zone (undefined: the browser's) and a start hour. */
export function dayOnClock(now: Date, timeZone: string | undefined, dayStartHour: number): string {
  return dateIdAt(now, timeZone, dayStartHour);
}

export type Clock = { timeZone: string | undefined; dayStartHour: number };

/** 10/27 — a day id as month/day, for a sentence. */
export function shortDay(dayId: string): string {
  const [, month, day] = dayId.split("-");
  return `${Number(month)}/${Number(day)}`;
}
