// Daily notes module (日記, frontend) — the module library's switch for day
// notes: today's note (the Today entries, ⌘⇧D), quick capture's and the
// agenda's fallback note, the home mood picker and streak, the "Daily note"
// template and the day lens. Those surfaces are core code that ask
// `dailyNotesEnabled()` / `useDailyNotesEnabled()` (the day-notes shell feature),
// and lib/data/dayNotes.ts openToday refuses to start a day note while the
// module is off. Turning it off keeps every day note as an ordinary
// note. On by default like every built-in function; the journal shows in the
// navigation once a day note exists.

import { CalendarDays, NotebookPen } from "lucide-react";
import { dayNoteDate } from "@onden/markdown";
import { dayNoteId, spaceDiaryDate } from "../../lib/dayNode";
import type { FrontendModule } from "../types";
import { lazyWithReload } from "../../lib/lazyWithReload";
import { captureDayItems } from "./dayItems";
import { isNote } from "@onden/markdown/contract";
import { PREFS, setPref } from "../../lib/prefs";
import { askForJournal, forgetPickedDay } from "./pickedDay";
import { dayNoteParentSetting } from "../../lib/data";

/** The 日程 page shows 「日記」: a phone's tab, a wide screen's right panel (modules/daily/day/DayPane). */
function openJournalPanel(): void {
  setPref(PREFS.tasksTodoShown, "1");
  setPref(PREFS.tasksPanelTab, "journal");
  askForJournal();
}

const DayNoteParentSetting = lazyWithReload(() => import("./DayNoteParentSetting"));
const WeekPreview = lazyWithReload(() => import("./WeekPreview"));
/** The 日程 page's calendar: 行事曆｜日記 on a phone, the time grid and the month on a wide screen. */
export const TaskCalendar = lazyWithReload(() => import("./day/DayPane"), { floats: false });
/** One task's times on a day's hours, for the task sheet (modules/dayParts). */
export const ArrangeTime = lazyWithReload(() => import("./day/ArrangeTime"), { floats: false });

export const dailyModule: FrontendModule = {
  id: "daily",
  shellFeature: "day-notes",
  noteFunctionRows: () => import("./noteFunctionRows"),
  // A day note is someone's own (dayNode.findDayNode): dated, in their personal space, at the top or under the note
  // the setting names (the app puts it there; filed anywhere else, the person did). A note the setting named before
  // still counts for the diaries the app made there (their derived id): a dated note a person wrote there is theirs.
  // A shared space's diary is the one with its derived id (dayNode.spaceDiaryDate). A diary leaves the tree alone:
  // what a person put under it stays. A screen whose tree depends on this must also follow the setting
  // (useDayNoteParent, useDayNoteParentsBefore).
  featureNotes: ({ spaces }) => {
    const own = spaces.find((space) => space.kind === "personal")?.id;
    const parent = dayNoteParentSetting.get();
    const before = new Set(dayNoteParentSetting.before());
    return (note, filedUnder) => {
      const date = dayNoteDate(note);
      if (!date) return null;
      if (filedUnder !== null && filedUnder !== parent
        && !(own && before.has(filedUnder) && note.id === dayNoteId(own, date))) return null;
      if (own && (!note.space_id || note.space_id === own)) return { spaceId: own, keepsUnder: true };
      return spaceDiaryDate(note) ? { spaceId: note.space_id!, keepsUnder: true } : null;
    };
  },
  spaceFeature: () => import("./spaceFeature"),
  dayItems: captureDayItems,
  // The 日記 page: one day's note, what happened and who mentions it, with a month to pick the day. While the tasks
  // module is on it is the 日程 page's 日記 (業主 2026-12-13: hostedBy) and no destination of its own; with
  // 任務 off it is a page listed among the module destinations (hooks/shellNavigation): the desktop bar (folding
  // into 更多 ▾) and the phone's 更多 › 功能.
  screen: {
    label: "Journal", Icon: NotebookPen, Component: lazyWithReload(() => import("./JournalScreen")),
    hostedBy: "tasks",
    openInHost: openJournalPanel,
    onHostHeld: forgetPickedDay, // a long press on 日程 is for today's words
  },
  library: {
    navGroup: { id: "time", order: 1 },
    // A day note exists.
    inUse: ({ nodes }) => nodes.some((n) => isNote(n) && dayNoteDate(n) !== null),
    title: "Daily notes",
    Icon: CalendarDays,
    group: { id: "time", order: 1 },
  },
  SettingsPreview: WeekPreview,
  // On the module's page: where new day notes go. (When a day starts is Settings › Date and time.)
  settings: [{
    id: "daily.parent_note",
    tab: "modules",
    label: "Where new day notes go",
    keywords: ["daily", "journal", "parent", "日記", "上層"],
    type: "custom",
    component: DayNoteParentSetting,
  }],
};
