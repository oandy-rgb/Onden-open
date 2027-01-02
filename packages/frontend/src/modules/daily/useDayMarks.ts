// The dots under the days of the week row and the month (DayStrip): solid = a day with writing (a note whose
// body is still loading counts until it says otherwise), hollow = a day with a task scheduled on it.
// The Journal page draws them from this.

import { decodeTaskSpans } from "@onden/markdown/task-spans";
import { useMemo } from "react";
import { nodeNeedsBody } from "../../lib/api";
import { useAllNodes } from "../../lib/appStore";
import { useWorkspaceTasksRead } from "../../lib/data";
import { personalSpaceId } from "../../lib/spaces";
import { drawnSpans, fromNodeTask } from "../../lib/tasks";
import { dayNotesByDate, parentsWithCaptures } from "./journal";

export function useDayMarks(tasksOn: boolean) {
  const nodes = useAllNodes();
  const tasks = useWorkspaceTasksRead().value;
  const spaceId = personalSpaceId();
  const byDate = useMemo(() => dayNotesByDate(nodes, spaceId), [nodes, spaceId]);
  const captured = useMemo(() => parentsWithCaptures(nodes), [nodes]);
  const written = useMemo(() => {
    const set = new Set<string>();
    for (const [date, day] of byDate) if (nodeNeedsBody(day) || !!day.markdown?.trim() || captured.has(day.id)) set.add(date);
    return set;
  }, [byDate, captured]);
  const planned = useMemo(() => {
    const set = new Set<string>();
    if (!tasksOn) return set;
    for (const task of tasks) {
      if (task.status === "cancelled") continue;
      // Every day it has a time drawn on (as the day's blocks, lib/tasks drawnSpans); else its one day.
      const spans = decodeTaskSpans(task.times);
      const dates = spans ? drawnSpans(task, spans).map((span) => span.date) : [fromNodeTask(task).when_date];
      for (const date of dates) if (date) set.add(date);
    }
    return set;
  }, [tasks, tasksOn]);
  return { byDate, written, planned };
}
