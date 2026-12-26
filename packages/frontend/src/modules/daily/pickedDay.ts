// The day the 日程 page's calendar and its 日記 show (and the Journal page, while the tasks module is off), kept while
// a note is open: opening a note leaves the page, and coming back lands on the same day, not on today. It lasts for
// the session and only for the day it was picked on (a new "today" starts from today again).
// The shell also speaks to a calendar that is already on screen here: a link to 日記 or the bottom bar's long press
// changes what it shows without the page being mounted again. A page on screen holds its own pick (useShownDay).

import { registerModuleState } from "../../lib/moduleState";

// `alone`: a phone opened that day from its week or month, so it shows as 天 until a span is chosen. Null: today, plainly.
let picked: { date: string; today: string; alone: boolean } | null = null;
const forgetListeners = new Set<() => void>();
const journalListeners = new Set<() => void>();

registerModuleState({ name: "pickedDay", scope: "ui", clear: () => { forgetPickedDay(); } });

export function pickedDay(today: string): string {
  return picked && picked.today === today ? picked.date : today;
}

export function onPickedDayForgotten(listener: () => void): () => void {
  forgetListeners.add(listener);
  return () => { forgetListeners.delete(listener); };
}

export function openedAlone(today: string): boolean {
  return !!picked && picked.today === today && picked.alone;
}

export function rememberPickedDay(date: string, today: string, alone = false): void {
  picked = date === today && !alone ? null : { date, today, alone };
}

/** A span was chosen: the day stays picked, no longer on its own. */
export function leaveOpenedDay(): void {
  if (picked?.alone) rememberPickedDay(picked.date, picked.today);
}

/** Back to whatever today is. */
export function forgetPickedDay(): void {
  picked = null;
  for (const listener of [...forgetListeners]) listener();
}

/** Someone opened 日記 in the page that hosts it. */
export function askForJournal(): void {
  for (const listener of [...journalListeners]) listener();
}

export function onJournalAsked(listener: () => void): () => void {
  journalListeners.add(listener);
  return () => { journalListeners.delete(listener); };
}
