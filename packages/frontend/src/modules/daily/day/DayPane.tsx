// The Tasks page as a calendar (業主 2026-12-08, issue #2513). The tasks module hands in 「待辦」 (what has
// no day, or could go on today: its rows keep their 排到今天／某天 buttons); this pane is the rest.
//
// The day being looked at is one for the grid, the month and the 日記 panel, and is kept while a note is open (pickedDay).
//
// A phone: tabs 「一天」, 「行事曆」 and 「日記」 (the old 今天／接下來／隨時／某天 are gone).
//   一天: 「‹ 12/8（週二）· 今天 ›」 (the date opens ui/DatePicker: today or another day), that day's time grid
//     (one column), and 「待辦」 as one line at the bottom, folded until tapped (remembered on the device). A row
//     of the unfolded 待辦 is held and carried onto an hour. A swipe goes to the next or the previous day, week
//     or month (hooks/useSwipe).
//   行事曆: 週｜月, in the same row as the date. The week is the same time grid with 7 columns. Held upright it is narrow: each column
//     only says how many, overlapping things are one block with 「+N」, and a task carried onto a
//     column is planned for that day (no hour). Turned sideways it is the wide grid, hours and all.
//     The month (MonthBoard) says what is due; a task carried onto a day is planned for it. A day's
//     heading or cell opens that day in 一天. 「待辦」 is under both, to carry from.
//   日記: the day's ‹ › and its journal (DayJournal): the Journal page lives here now (業主 2026-12-13).
// A wide screen (a computer, a tablet), laid out like Google Calendar (業主 2026-12-13): one bar across the
//   top (今天, ‹ ›, what is shown, the page's own buttons, 一天｜3 天｜週｜月, 待辦 on or off); on the left
//   「新增任務」, the month to jump to a day (dots: written, planned) and what is drawn, ticked on and off
//   (CalendarSources: 我的, 空間, 訂閱的行事曆); in the middle the time grid or the month; on the right a panel
//   with two pages, 「待辦」 and 「日記」 (the day's journal, DayJournal). The top bar's two buttons fold these two
//   columns (lib/pageColumns); with the left one folded 「新增任務」 moves to the calendar's bar. Narrower than a
//   laptop, the panel goes under the month instead. A pane too narrow for columns keeps its own button and ×. A row of 待辦 is carried onto the calendar; a planned task is moved to
//   another hour or day on it.
//
// Only tasks and focus are on the grid (onTimeline, 業主 2026-10-31); subscribed calendars are shown,
// never moved. The data and the writes are the timeline's (useGridDays, dayTaskWrites, moveTaskToDay).

import { useState, type ReactNode } from "react";
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, ListTodo, Plus, X } from "lucide-react";
import { addMonths } from "@onden/markdown";
import { Button, DatePicker, DragTag, MonthGrid, Popover, usePopover, Pressable, Segmented, Tab, TabList, TabPanel } from "../../../components/ui";
import { MOBILE_QUERY, useMediaQuery } from "../../../hooks/useIsMobile";
import { useTasksEnabled } from "../../../hooks/useShellFeature";
import { usePaneSize } from "../../../hooks/usePaneSize";
import { useSwipe } from "../../../hooks/useSwipe";
import { usePageColumns } from "../../../lib/pageColumns";
import { useToday } from "../../../hooks/useToday";
import { useT } from "../../../lib/i18n";
import { addDays } from "../../../lib/localDate";
import { PORTRAIT_PHONE_QUERY } from "../../../lib/mediaQuery";
import { holdSurface } from "../../../lib/touchHold";
import { classNames } from "../../../lib/utils";
import { PREFS, getPref, usePersistedChoice, usePersistedFlag } from "../../../lib/prefs";
import { weekDays, weekdayText, weekRangeLabel } from "./DayStrip";
import MonthBoard from "./MonthBoard";
import TimelinePlanner from "./TimelinePlanner";
import { useDayItemActions } from "./dayTaskWrites";
import { putTaskOnDay } from "./moveTaskToDay";
import { landingText } from "./timeGridLayout";
import { useGridDays } from "./useGridDays";
import DayJournal from "./DayJournal";
import { pickedDay, rememberPickedDay } from "../pickedDay";
import { useDailyNotesEnabled } from "../../../hooks/useModuleFilter";
import CalendarSources from "./CalendarSources";
import { useCourseBlocks } from "./CourseBlocks";
import { useSubscribedCalendars } from "./useSubscribedCalendars";
import { useDayMarks } from "../useDayMarks";
import { CALENDAR_KINDS, useCalendarFilter } from "../../../lib/tasks";
import type { ExternalEvent } from "../../../lib/externalCalendars";
import ExternalEventSheet from "./external/ExternalEventSheet";
import { monthLabel } from "../../../lib/timeLabels";
import "./strings";
import "./day.css";

/** What the middle of a wide screen shows. */
type CalendarView = "day" | "3days" | "week" | "month";
const CALENDAR_VIEWS: readonly CalendarView[] = ["day", "3days", "week", "month"];
const WIDE_VIEWS: readonly (readonly [CalendarView, string])[] = [["day", "One day"], ["3days", "3 days"], ["week", "Week"], ["month", "Month"]];
type PhoneTab = "day" | "calendar" | "journal";
/** The right panel's pages on a wide screen. */
type PanelTab = "todo" | "journal";
const PANEL_TABS: readonly PanelTab[] = ["todo", "journal"];
type PhoneSpan = "week" | "month";

type Props = {
  onOpenNode: (id: string) => void;
  /** 「待辦」: the tasks module's rows (could go on today, anytime, someday). */
  todo: ReactNode;
  /** Open tasks in 「待辦」; null until its first count is known. */
  todoCount: number | null;
  /** A wide screen: the page's own buttons, at the end of the top bar (a space filter, reminders). */
  actions?: ReactNode;
  /** A wide screen: 「新增任務」 at the top of the left column. Absent: no button. */
  onCreate?: () => void;
  /** The reader's spaces, for the left column's 空間 ticks (fewer than two: no group). */
  spaces?: readonly { id: string; name: string }[];
};

const daysOf = (view: CalendarView, date: string): string[] =>
  view === "week" ? weekDays(date) : view === "3days" ? [date, addDays(date, 1), addDays(date, 2)] : [date];

export default function DayPane({ onOpenNode, todo, todoCount, actions, onCreate, spaces = [] }: Props) {
  const t = useT();
  const phone = useMediaQuery(MOBILE_QUERY);
  const upright = useMediaQuery(PORTRAIT_PHONE_QUERY);
  const today = useToday();
  const tasksOn = useTasksEnabled();
  const journalOn = useDailyNotesEnabled();
  const [own, setOwn] = useState<string | null>(() => { const kept = pickedDay(today); return kept === today ? null : kept; });
  const date = own ?? today;
  const pick = (next: string) => { setOwn(next === today ? null : next); rememberPickedDay(next, today); };
  const backToToday = () => pick(today);
  const [view, setView] = usePersistedChoice<CalendarView>(PREFS.tasksCalendarView, CALENDAR_VIEWS, "week");
  const [tab, setPhoneTab] = useState<PhoneTab>(() => (getPref(PREFS.tasksPanelTab) === "journal" ? "journal" : "day"));
  const [span, setSpan] = useState<PhoneSpan>("week");
  const [todoOpen, setTodoOpen] = usePersistedFlag(PREFS.tasksTodoUnfolded, false);
  const pane = usePaneSize(phone);
  const compact = pane.size === "narrow";
  // The narrow pane owns its temporary drawer. Resizing never writes the desktop preference.
  const widePanel = usePersistedFlag(PREFS.tasksTodoShown, true);
  const drawer = useState(journalOn && tab === "journal" && widePanel[0]);
  const [todoShown, showTodo] = compact ? drawer : widePanel;
  const [sideShown, showSide] = usePersistedFlag(PREFS.tasksSideShown, true);
  usePageColumns(phone || compact ? null : {
    left: { label: t("Calendar and filters"), open: sideShown, toggle: () => showSide((v) => !v) },
    right: tasksOn ? { label: t("Side panel"), open: todoShown, toggle: () => showTodo((v) => !v) } : undefined,
  });
  const side = !compact && sideShown;
  const [picking, setPicking] = useState(false);
  const picker = usePopover<HTMLButtonElement>({ open: compact && picking, onClose: () => setPicking(false) });
  const [storedPanelTab, setPanelTab] = usePersistedChoice<PanelTab>(PREFS.tasksPanelTab, PANEL_TABS, "todo");
  const panelTab: PanelTab = journalOn ? storedPanelTab : "todo";
  // A phone's 日記 tab and a wide screen's 日記 panel are one remembered choice (a link to 日記 opens either).
  const setTab = (next: PhoneTab) => { setPhoneTab(next); setPanelTab(next === "journal" ? "journal" : "todo"); };
  const [openEvent, setOpenEvent] = useState<ExternalEvent | null>(null);
  const { open, toggle } = useDayItemActions(onOpenNode);

  // What is on show: a phone's 一天 (and 日記) is one day, its 行事曆 a week or a month; a wide screen's is its view.
  const shown: CalendarView = phone ? (tab === "calendar" ? span : "day") : view;
  const month = shown === "month";
  const dates = daysOf(month ? "day" : shown, date);
  const { days, nowMs, external } = useGridDays(dates, date, today);
  const filter = useCalendarFilter();
  const courses = useCourseBlocks(onOpenNode);
  const calendars = useSubscribedCalendars(external);
  const { written, planned } = useDayMarks(tasksOn);
  const kinds = CALENDAR_KINDS.filter((kind) => (kind === "course" ? courses.any : tasksOn));
  // A day chosen on the week or the month: that day alone.
  const openDay = (next: string) => { pick(next); if (phone) setTab("day"); else setView("day"); };
  const step = (direction: -1 | 1) => pick(shown === "week" ? addDays(date, 7 * direction) : shown === "3days" ? addDays(date, 3 * direction) : month ? addMonths(date, direction) : addDays(date, direction));
  const dayText = `${landingText(date, today, null)}（${weekdayText(date)}）`;
  const swipe = useSwipe(step);
  const [year, monthNumber] = date.split("-").map(Number) as [number, number];
  const rangeText = month ? monthLabel(year, monthNumber - 1)
    : shown === "week" ? weekRangeLabel(date) : shown === "3days" ? `${landingText(dates[0]!, today, null)} – ${landingText(dates[2]!, today, null)}` : dayText;

  // A phone's one row: ‹ date › (the date opens today or another day) and, on 行事曆, 週｜月.
  const nav = (
    <div className="cal-nav">
      <Button variant="icon" size="sm" onClick={() => step(-1)} aria-label={month ? t("Previous month") : shown === "day" ? t("Previous day") : t("Previous week")}><ChevronLeft size={20} aria-hidden="true" /></Button>
      <DatePicker className="cal-date" label={t("Which day")} value={date} today={today} onChange={(next) => { if (next) pick(next); }}
        text={<span className="cal-nav-label" aria-live="polite">{rangeText}{shown === "day" && date === today && <span className="cal-nav-today"> · {t("Today")}</span>}</span>} />
      <Button variant="icon" size="sm" onClick={() => step(1)} aria-label={month ? t("Next month") : shown === "day" ? t("Next day") : t("Next week")}><ChevronRight size={20} aria-hidden="true" /></Button>
      {tab === "calendar" && (
        <Segmented className="cal-spans" label={t("Week or month")} value={span}
          options={[{ value: "week", label: t("Week") }, { value: "month", label: t("Month") }]} onChange={setSpan} />
      )}
    </div>
  );

  const body = month ? (
    <MonthBoard date={date} today={today} onPickDay={openDay} onShowMonth={pick} onDropTask={tasksOn ? (id, day) => { void putTaskOnDay(id, day); } : undefined} />
  ) : (
    <TimelinePlanner enabled={tasksOn} phone={phone} days={days} today={today} nowMs={nowMs} narrow={phone && upright && shown !== "day"}
      underlay={courses.any && !filter.kinds.includes("course") ? courses.underlay : undefined}
      onOpen={open} onToggle={toggle} onPickDay={openDay} onOpenExternal={setOpenEvent} />
  );

  // 「待辦」: on a phone a block at the bottom that folds away; on a wide screen a page of the right panel.
  const countBadge = todoCount !== null && <span className="tasks-mode-count">{todoCount}</span>;
  const todoBlock = (
    <section className={classNames("cal-todo", phone && "is-drawer", phone && !todoOpen && "is-folded")} aria-label={t("To do")} ref={holdSurface}>
      {phone && (
        <Pressable type="button" className="cal-todo-head" aria-expanded={todoOpen} onClick={() => setTodoOpen((v) => !v)}>
          <span className="cal-todo-title">{t("To do")}{countBadge}</span>
          {todoOpen ? <ChevronDown size={20} aria-hidden="true" /> : <ChevronUp size={20} aria-hidden="true" />}
        </Pressable>
      )}
      {(!phone || todoOpen) && <div className="cal-todo-body">{todo}</div>}
    </section>
  );
  const journal = <DayJournal date={date} today={today} tasksOn={tasksOn} onOpenNode={onOpenNode} />;

  // The right panel on a wide screen: 「待辦」｜「日記」. In a narrow pane it has a × (the calendar bar's button opens
  // it again); wider, the top bar's button does both.
  const sidePanel = (
    <aside className="cal-aside" aria-label={t("Side panel")}>
      <div className="cal-aside-head">
        <TabList label={t("Side panel")} className="tasks-tabs cal-aside-tabs">
          <Tab id="cal-aside-todo" selected={panelTab === "todo"} controls="cal-aside-panel" className={classNames("tasks-tab", panelTab === "todo" && "tasks-tab--on")} onClick={() => setPanelTab("todo")}>
            {t("To do")}{countBadge}
          </Tab>
          {journalOn && (
            <Tab id="cal-aside-journal" selected={panelTab === "journal"} controls="cal-aside-panel" className={classNames("tasks-tab", panelTab === "journal" && "tasks-tab--on")} onClick={() => setPanelTab("journal")}>
              {t("Journal")}
            </Tab>
          )}
        </TabList>
        {compact && <Button variant="icon" size="sm" onClick={() => showTodo(false)} aria-label={t("Hide the side panel")} title={t("Hide the side panel")}><X size={20} aria-hidden="true" /></Button>}
      </div>
      <TabPanel className="cal-aside-body" id="cal-aside-panel" labelledBy={`cal-aside-${panelTab}`}>
        {panelTab === "journal" ? journal : todoBlock}
      </TabPanel>
    </aside>
  );
  const sources = <>
    <MonthGrid className="cal-mini" value={date} today={today} show={date} marked={written} planned={planned} onPick={(day) => { setPicking(false); pick(day); if (view === "month") setView("day"); }} />
    <CalendarSources kinds={kinds} spaces={spaces} calendars={calendars} />
  </>;
  const phoneTabs: readonly (readonly [PhoneTab, string])[] = journalOn
    ? [["day", "One day"], ["calendar", "Calendar view"], ["journal", "Journal"]]
    : [["day", "One day"], ["calendar", "Calendar view"]];

  return (
    <section ref={pane.ref} className={classNames("day-pane", "cal", phone ? "is-phone" : "is-wide")} aria-label={t("Task calendar")}>
      {phone ? (
        <>
          <TabList label={t("Task calendar")} className="tasks-tabs cal-tabs">
            {phoneTabs.map(([id, label]) => (
              <Tab key={id} id={`cal-tab-${id}`} selected={tab === id} controls="cal-panel" className={classNames("tasks-tab", tab === id && "tasks-tab--on")} onClick={() => setTab(id)}>
                {t(label)}
              </Tab>
            ))}
          </TabList>
          <TabPanel className="cal-panel" id="cal-panel" labelledBy={`cal-tab-${tab}`}>
            {nav}
            {tab === "journal" && journalOn ? <div className="cal-journal-scroll"><DayJournal date={date} today={today} tasksOn={tasksOn} onOpenNode={onOpenNode} dateHeading={false} /></div> : (
              <>
                <div className="cal-main" {...swipe}>{body}</div>
                {tasksOn && todoBlock}
              </>
            )}
          </TabPanel>
        </>
      ) : (
        <div className={classNames("cal-wide", compact && "cal-compact", side && "has-side", tasksOn && todoShown && "has-todo")}>
          <header className="cal-head">
            <Button size="sm" variant="secondary" className="cal-today" onClick={() => { backToToday(); if (month) setView("day"); }}>{t("Today")}</Button>
            <div className="cal-steps">
              <Button variant="icon" size="sm" onClick={() => step(-1)} aria-label={month ? t("Previous month") : shown === "day" ? t("Previous day") : shown === "week" ? t("Previous week") : t("Previous days")}><ChevronLeft size={20} aria-hidden="true" /></Button>
              <Button variant="icon" size="sm" onClick={() => step(1)} aria-label={month ? t("Next month") : shown === "day" ? t("Next day") : shown === "week" ? t("Next week") : t("Next days")}><ChevronRight size={20} aria-hidden="true" /></Button>
            </div>
            <h2 className="cal-title" aria-live="polite">{rangeText}{shown === "day" && date === today && <span className="cal-nav-today"> · {t("Today")}</span>}</h2>
            <div className="cal-head-end">
              {compact ? <>
                <Button ref={picker.anchor} variant="icon" aria-haspopup="dialog" aria-expanded={picking} aria-label={t("Calendar and filters")}
                  title={t("Calendar and filters")} onClick={() => setPicking(!picking)}><CalendarDays size={20} aria-hidden="true" /></Button>
                {picking && <Popover popover={picker} label={t("Calendar and filters")} className="cal-picker">{sources}{actions}</Popover>}
              </> : actions}
              <Segmented className="cal-views" label={t("How many days")} value={view}
                options={WIDE_VIEWS.map(([id, label]) => ({ value: id, label: t(label) }))} onChange={setView} />
              {compact && tasksOn && (
                <Button variant="icon" size="sm" className={classNames("cal-todo-toggle", todoShown && "is-on")} aria-pressed={todoShown}
                  onClick={() => showTodo(!todoShown)} aria-label={t("Side panel")} title={todoShown ? t("Hide the side panel") : t("Show the side panel")}>
                  <ListTodo size={20} aria-hidden="true" />
                </Button>
              )}
            </div>
            {!side && onCreate && <Button variant="primary" className="cal-add" aria-label={t("Add task")} title={t("Add task")} onClick={onCreate}><Plus size={20} aria-hidden="true" /></Button>}
          </header>
          {side && <aside className="cal-side" aria-label={t("Month and to do")}>
            {onCreate && (
              <Pressable type="button" className="cal-create" onClick={onCreate}>
                <Plus size={24} aria-hidden="true" /><span>{t("Add task")}</span>
              </Pressable>
            )}
            {sources}
          </aside>}
          <div className="cal-main">{body}</div>
          {tasksOn && todoShown && sidePanel}
        </div>
      )}
      <DragTag />
      {openEvent && <ExternalEventSheet event={openEvent} onClose={() => setOpenEvent(null)} onOpenNode={onOpenNode} />}
    </section>
  );
}
