// 月: the 日程 page's month. ui/MonthGrid's days (keys, the one tab stop) with, in each cell, what
// is due that day — two lines at most, the rest 「+N」. A day is chosen to see it alone (一天); a
// task carried onto a cell is planned for that day (no hour: a cell is a day). The page's own
// ‹ month › row is the only one: the grid follows `date`, and PageUp / PageDown into another month
// tell the page through `onShowMonth`, so the title and the grid never name different months.

import { blockKey } from "./dayItemText";
import { useState } from "react";
import { type DayContent, MonthGrid } from "../../../components/ui";
import { useWorkspaceTasksRead } from "../../../lib/data";
import { useT } from "../../../lib/i18n";
import { displayTitle } from "../../../lib/noteLabel";
import { registerTaskDropZone, taskDropHandlers, type TaskDropZone } from "../../../lib/taskDrag";
import { classNames } from "../../../lib/utils";
import { landingText } from "./timeGridLayout";
import { dueItemsOn } from "./useGridDays";

/** YYYY-MM of a YYYY-MM-DD day. */
const yearMonth = (day: string) => day.split("-", 2).join("-");

/** Lines a cell shows before 「+N」. */
const MONTH_CELL_LINES = 2;

type Props = {
  date: string;
  today: string;
  onPickDay: (date: string) => void;
  /** The keyboard moved the grid into another month; the page moves `date` there. */
  onShowMonth: (date: string) => void;
  /** A task was let go on a day. Absent: nothing can be dropped. */
  onDropTask?: (taskId: string, date: string) => void;
};

export default function MonthBoard({ date, today, onPickDay, onShowMonth, onDropTask }: Props) {
  const t = useT();
  const tasks = useWorkspaceTasksRead().value;
  const [over, setOver] = useState<string | null>(null);
  const dayOf = (el: Element | null) => el?.closest<HTMLElement>("[data-day]")?.dataset.day ?? null;
  const zone: TaskDropZone = {
    over: (_x, _y, at) => { const day = dayOf(at); setOver(day); return day ? landingText(day, today, null) : null; },
    leave: () => setOver(null),
    drop: (id, _x, _y, at) => { const day = dayOf(at); setOver(null); if (day) onDropTask?.(id, day); },
  };
  const content = (day: string): DayContent | null => {
    const due = dueItemsOn(tasks, day).filter((item) => !item.done);
    if (due.length === 0) return null;
    const more = due.length - MONTH_CELL_LINES;
    return {
      label: t("Due: {titles}", { titles: due.map((item) => displayTitle(item.title)).join(t(", ")) }),
      node: (
        <>
          {due.filter((_, index) => index < MONTH_CELL_LINES).map((item) => <span key={blockKey(item)} className="month-board-line">{displayTitle(item.title)}</span>)}
          {more > 0 && <span className="month-board-more">+{more}</span>}
        </>
      ),
    };
  };
  return (
    <div className="month-board" ref={(el) => (onDropTask ? registerTaskDropZone(el, zone) : undefined)} {...(onDropTask ? taskDropHandlers(zone) : {})}>
      <MonthGrid className="month-board-grid" value={date} today={today} show={date} hideNav onPick={onPickDay} dayContent={content}
        onMonthChange={(day) => { if (yearMonth(day) !== yearMonth(date)) onShowMonth(day); }}
        dayAttrs={(day) => ({ className: classNames(over === day && "is-over") || undefined })} />
    </div>
  );
}
