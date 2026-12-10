// What the time grid shows for a run of days: each day's DayItems on the timeline (tasks and
// focus records), its deadlines and its subscribed-calendar events. The day being looked at gets
// everything useDayItems knows (the server's focus records too); the other days of a 3 天／週 are
// what the modules know from the local copy (collectDayItems), as the week board read them.

import { useMemo } from "react";
import { isDayItemPast, onTimeline, type DayItem } from "@onden/markdown";
import type { NodeTask } from "../../../lib/api";
import { useAllNodes, useTagRows } from "../../../lib/appStore";
import { useWorkspaceTasksRead } from "../../../lib/data";
import { eventsOnDay } from "../../../lib/externalCalendars";
import { taskDay } from "../../../lib/tasks";
import { useModuleFilter } from "../../../hooks/useModuleFilter";
import { useExternalEvents } from "../../../hooks/useExternalEvents";
import { collectDayItems } from "../../index";
import type { GridDay } from "./TimeGrid";
import { useDayItems } from "./useDayItems";

/** The open and done tasks whose deadline is `date`, as items of its 「到期」 row (a cancelled one is not). */
export function dueItemsOn(tasks: readonly NodeTask[], date: string): DayItem[] {
  return tasks
    .filter((task) => task.status !== "cancelled" && !!task.deadline && taskDay(task.deadline) === date)
    .map((task) => ({ kind: "task" as const, title: task.title, ref: { type: "task" as const, id: task.id }, past: false, done: task.status === "done" }));
}

export function useGridDays(dates: readonly string[], selected: string, today: string): { days: GridDay[]; nowMs: number } {
  const nodes = useAllNodes();
  const tasks = useWorkspaceTasksRead().value;
  const tags = useTagRows();
  const isImported = useModuleFilter();
  const { items: selectedItems, nowMs } = useDayItems(selected, today);
  const external = useExternalEvents(dates[0]!, dates[dates.length - 1]!);
  const minute = Math.floor(nowMs / 60_000) * 60_000;
  const days = useMemo(() => dates.map((date) => ({
    date,
    items: (date === selected
      ? selectedItems
      : collectDayItems({ date, today, nowMs: minute, nodes, tasks, tags: tags ?? [] }, isImported).map((item) => ({ ...item, past: isDayItemPast(item, minute) }))
    ).filter(onTimeline),
    due: dueItemsOn(tasks, date),
    external: eventsOnDay(external, date),
  })), [dates, selected, selectedItems, today, minute, nodes, tasks, tags, isImported, external]);
  return { days, nowMs };
}
