// The Tasks page as a calendar (業主 2026-12-08, issue #2513). The tasks module hands in 「待辦」 (what has
// no day, or could go on today: its rows keep their 排到今天／某天 buttons); this pane is the rest.
//
// A phone: two tabs, 「一天」 and 「行事曆」 (the old 今天／接下來／隨時／某天 are gone).
//   一天: 「‹ 12/8（週二）· 今天 ›」, that day's time grid (one column), and 「待辦」 at the bottom, folded
//     away with a tap. A row of 待辦 is held and carried onto an hour.
//   行事曆: 週｜月. The week is the same time grid with 7 columns. Held upright it is narrow: each column
//     only says how many, overlapping things are one block with 「+N」, and a task carried onto a
//     column is planned for that day (no hour). Turned sideways it is the wide grid, hours and all.
//     The month (MonthBoard) says what is due; a task carried onto a day is planned for it. A day's
//     heading or cell opens that day in 一天. 「待辦」 is under both, to carry from.
// A wide screen (a computer, a tablet): on the left the month to jump to a day and 「待辦」; in the
//   middle the time grid or the month, 一天｜3 天｜週｜月. A planned task is moved to another hour or day on it.
//
// Only tasks and focus are on the grid (onTimeline, 業主 2026-10-31); subscribed calendars are shown,
// never moved. The data and the writes are the timeline's (useGridDays, dayTaskWrites, moveTaskToDay).

import { useState, type ReactNode } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp } from "lucide-react";
import { addMonths } from "@onden/markdown";
import { Button, DragTag, MonthGrid, Pressable, Segmented, Tab, TabList, TabPanel } from "../../../components/ui";
import { MOBILE_QUERY, useMediaQuery } from "../../../hooks/useIsMobile";
import { useTasksEnabled } from "../../../hooks/useShellFeature";
import { useToday } from "../../../hooks/useToday";
import { useT } from "../../../lib/i18n";
import { addDays, monthId } from "../../../lib/localDate";
import { PORTRAIT_PHONE_QUERY } from "../../../lib/mediaQuery";
import { holdSurface } from "../../../lib/touchHold";
import { classNames } from "../../../lib/utils";
import { weekDays, weekdayText, weekRangeLabel } from "./DayStrip";
import MonthBoard from "./MonthBoard";
import TimelinePlanner from "./TimelinePlanner";
import { useDayItemActions } from "./dayTaskWrites";
import { putTaskOnDay } from "./moveTaskToDay";
import { landingText } from "./timeGridLayout";
import { useGridDays } from "./useGridDays";
import type { ExternalEvent } from "../../../lib/externalCalendars";
import ExternalEventSheet from "./external/ExternalEventSheet";
import { monthLabel } from "../../../lib/timeLabels";
import "./strings";
import "./day.css";

/** What the middle of a wide screen shows. */
type CalendarView = "day" | "3days" | "week" | "month";
const WIDE_VIEWS: readonly (readonly [CalendarView, string])[] = [["day", "One day"], ["3days", "3 days"], ["week", "Week"], ["month", "Month"]];
type PhoneTab = "day" | "calendar";
type PhoneSpan = "week" | "month";

type Props = {
  onOpenNode: (id: string) => void;
  /** 「待辦」: the tasks module's rows (could go on today, anytime, someday). */
  todo: ReactNode;
  /** How many open tasks 「待辦」 holds (its heading). */
  todoCount: number;
};

const daysOf = (view: CalendarView, date: string): string[] =>
  view === "week" ? weekDays(date) : view === "3days" ? [date, addDays(date, 1), addDays(date, 2)] : [date];

export default function DayPane({ onOpenNode, todo, todoCount }: Props) {
  const t = useT();
  const phone = useMediaQuery(MOBILE_QUERY);
  const upright = useMediaQuery(PORTRAIT_PHONE_QUERY);
  const today = useToday();
  const tasksOn = useTasksEnabled();
  const [own, setOwn] = useState<string | null>(null);
  const date = own ?? today;
  const pick = (next: string) => setOwn(next === today ? null : next);
  const [view, setView] = useState<CalendarView>("day");
  const [tab, setTab] = useState<PhoneTab>("day");
  const [span, setSpan] = useState<PhoneSpan>("week");
  const [todoOpen, setTodoOpen] = useState(true);
  const [openEvent, setOpenEvent] = useState<ExternalEvent | null>(null);
  const { open, toggle } = useDayItemActions(onOpenNode);

  // What is on show: a phone's 一天 is one day, its 行事曆 a week or a month; a wide screen's is its view.
  const shown: CalendarView = phone ? (tab === "day" ? "day" : span) : view;
  const month = shown === "month";
  const dates = daysOf(month ? "day" : shown, date);
  const { days, nowMs } = useGridDays(dates, date, today);
  // A day chosen on the week or the month: that day alone.
  const openDay = (next: string) => { pick(next); if (phone) setTab("day"); else setView("day"); };
  const step = (direction: -1 | 1) => pick(shown === "week" ? addDays(date, 7 * direction) : shown === "3days" ? addDays(date, 3 * direction) : month ? addMonths(date, direction) : addDays(date, direction));
  const dayText = `${landingText(date, today, null)}（${weekdayText(date)}）`;
  const [year, monthNumber] = date.split("-").map(Number) as [number, number];
  const rangeText = month ? monthLabel(year, monthNumber - 1)
    : shown === "week" ? weekRangeLabel(date) : shown === "3days" ? `${landingText(dates[0]!, today, null)} – ${landingText(dates[2]!, today, null)}` : dayText;

  const nav = (
    <div className="cal-nav">
      <Button variant="icon" size="sm" onClick={() => step(-1)} aria-label={shown === "day" ? t("Previous day") : shown === "week" ? t("Previous week") : t("Previous days")}><ChevronLeft size={20} aria-hidden="true" /></Button>
      <span className="cal-nav-label" aria-live="polite">{rangeText}{shown === "day" && date === today && <span className="cal-nav-today"> · {t("Today")}</span>}</span>
      <Button variant="icon" size="sm" onClick={() => step(1)} aria-label={shown === "day" ? t("Next day") : shown === "week" ? t("Next week") : t("Next days")}><ChevronRight size={20} aria-hidden="true" /></Button>
      {date !== today && <Button size="sm" variant="ghost" className="cal-back" onClick={() => setOwn(null)}>{t("Back to today")}</Button>}
    </div>
  );

  const body = month ? (
    <MonthBoard key={monthId(year, monthNumber - 1)} date={date} today={today} onPickDay={openDay} onDropTask={tasksOn ? (id, day) => { void putTaskOnDay(id, day); } : undefined} />
  ) : (
    <TimelinePlanner enabled={tasksOn} phone={phone} days={days} today={today} nowMs={nowMs} narrow={phone && upright && shown !== "day"}
      onOpen={open} onToggle={toggle} onPickDay={openDay} onOpenExternal={setOpenEvent} />
  );

  // 「待辦」: on a phone a block at the bottom that folds away; on a wide screen the left column's.
  const todoBlock = (
    <section className={classNames("cal-todo", phone && "is-drawer", phone && !todoOpen && "is-folded")} aria-label={t("To do")} ref={holdSurface}>
      {phone ? (
        <Pressable type="button" className="cal-todo-head" aria-expanded={todoOpen} onClick={() => setTodoOpen((v) => !v)}>
          <span className="cal-todo-title">{t("To do")}<span className="tasks-mode-count">{todoCount}</span></span>
          {todoOpen ? <ChevronDown size={20} aria-hidden="true" /> : <ChevronUp size={20} aria-hidden="true" />}
        </Pressable>
      ) : (
        <h3 className="cal-todo-title">{t("To do")}<span className="tasks-mode-count">{todoCount}</span></h3>
      )}
      {(!phone || todoOpen) && <div className="cal-todo-body">{todo}</div>}
    </section>
  );

  return (
    <section className={classNames("day-pane", "cal", phone ? "is-phone" : "is-wide")} aria-label={t("Task calendar")}>
      {phone ? (
        <>
          <TabList label={t("Task calendar")} className="tasks-tabs cal-tabs">
            {([["day", "One day"], ["calendar", "Calendar view"]] as const).map(([id, label]) => (
              <Tab key={id} id={`cal-tab-${id}`} selected={tab === id} controls="cal-panel" className={classNames("tasks-tab", tab === id && "tasks-tab--on")} onClick={() => setTab(id)}>
                {t(label)}
              </Tab>
            ))}
          </TabList>
          <TabPanel className="cal-panel" id="cal-panel" labelledBy={`cal-tab-${tab}`}>
            {tab === "calendar" && (
              <Segmented className="cal-spans" label={t("Week or month")} value={span}
                options={[{ value: "week", label: t("Week") }, { value: "month", label: t("Month") }]} onChange={setSpan} />
            )}
            {!month && nav}
            <div className="cal-main">{body}</div>
            {tasksOn && todoBlock}
          </TabPanel>
        </>
      ) : (
        <div className="cal-wide">
          <aside className="cal-side" aria-label={t("Month and to do")}>
            <MonthGrid className="cal-mini" value={date} today={today} show={date} onPick={(day) => { pick(day); if (view === "month") setView("day"); }} />
            {tasksOn && todoBlock}
          </aside>
          <div className="cal-center">
            <header className="cal-head">
              {!month && nav}
              {month && date !== today && <Button size="sm" variant="ghost" className="cal-back" onClick={() => setOwn(null)}>{t("Back to today")}</Button>}
              <Segmented className="cal-views" label={t("How many days")} value={view}
                options={WIDE_VIEWS.map(([id, label]) => ({ value: id, label: t(label) }))} onChange={setView} />
            </header>
            <div className="cal-main">{body}</div>
          </div>
        </div>
      )}
      <DragTag />
      {openEvent && <ExternalEventSheet event={openEvent} onClose={() => setOpenEvent(null)} onOpenNode={onOpenNode} />}
    </section>
  );
}
