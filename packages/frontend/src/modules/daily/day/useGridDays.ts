// What the time grid shows for a run of days: each day's DayItems on the timeline (tasks and
// focus records), its deadlines and its subscribed-calendar events. The day being looked at gets
// everything useDayItems knows (the server's focus records too); the other days of a 3 天／週 are
// what the modules know from the local copy (collectDayItems), as the week board read them. What the left column
// leaves out (lib/tasks/calendarFilter: kinds, spaces, subscribed calendars) is not in the days at all.

import { useMemo } from "react";
import { isDayItemPast, onTimeline, type DayItem } from "@onden/markdown";
import type { NodeTask } from "../../../lib/api";
import { useCalendarFilter, type CalendarFilter } from "../../../lib/tasks";
import { useAllNodes, useTagRows } from "../../../lib/appStore";
import { useWorkspaceTasksRead } from "../../../lib/data";
import { eventsOnDay, type ExternalEvent } from "../../../lib/externalCalendars";
import { taskDay } from "../../../lib/tasks";
import { useModuleFilter } from "../../../hooks/useModuleFilter";
import { useExternalEvents } from "../../../hooks/useExternalEvents";
import { collectDayItems } from "../../index";
import type { GridDay } from "./TimeGrid";
import { useDayItems } from "./useDayItems";

/** The open and done tasks whose deadline is `date`, as items marked 「到期」 above its hours (a cancelled one is not). */
export function dueItemsOn(tasks: readonly NodeTask[], date: string): DayItem[] {
  return tasks
    .filter((task) => task.status !== "cancelled" && !!task.deadline && taskDay(task.deadline) === date)
    .map((task) => ({ kind: "task" as const, title: task.title, ref: { type: "task" as const, id: task.id }, past: false, done: task.status === "done" }));
}

/** Whether a day's item is drawn under `filter`: its kind is ticked, and a task's space (its own, else its note's) is. */
function keep(filter: CalendarFilter, spaceOf: (taskId: string) => string | null) {
  return (item: DayItem): boolean => {
    if (item.kind === "task" && filter.kinds.includes("task")) return false;
    if (item.kind === "focus" && filter.kinds.includes("focus")) return false;
    if (item.ref?.type !== "task" || filter.spaces.length === 0) return true;
    const space = spaceOf(item.ref.id);
    return !space || !filter.spaces.includes(space);
  };
}

export function useGridDays(dates: readonly string[], selected: string, today: string): { days: GridDay[]; nowMs: number; external: readonly ExternalEvent[] } {
  const nodes = useAllNodes();
  const tasks = useWorkspaceTasksRead().value;
  const tags = useTagRows();
  const isImported = useModuleFilter();
  const { items: selectedItems, nowMs } = useDayItems(selected, today);
  const external = useExternalEvents(dates[0]!, dates[dates.length - 1]!);
  const filter = useCalendarFilter();
  const minute = Math.floor(nowMs / 60_000) * 60_000;
  const days = useMemo(() => {
    const nodeSpace = new Map(nodes.map((n) => [n.id, n.space_id ?? null]));
    const byId = new Map(tasks.map((task) => [task.id, task]));
    const spaceOf = (id: string) => { const task = byId.get(id); return task?.space_id ?? nodeSpace.get(task?.node_id ?? id) ?? null; };
    const shown = keep(filter, spaceOf);
    const shownExternal = external.filter((e) => !filter.calendars.includes(e.calendar_id));
    return dates.map((date) => ({
      date,
      items: (date === selected
        ? selectedItems
        : collectDayItems({ date, today, nowMs: minute, nodes, tasks, tags: tags ?? [] }, isImported).map((item) => ({ ...item, past: isDayItemPast(item, minute) }))
      ).filter((item) => onTimeline(item) && shown(item)),
      due: filter.kinds.includes("due") ? [] : dueItemsOn(tasks, date).filter(shown),
      external: eventsOnDay(shownExternal, date),
    }));
  }, [dates, selected, selectedItems, today, minute, nodes, tasks, tags, isImported, external, filter]);
  return { days, nowMs, external };
}
