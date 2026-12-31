// The 日程 page's calendar (業主 2026-12-08, issue #2513). The tasks module hands in 「待辦」 (what has
// no day, or could go on today: its rows keep their 排到今天／某天 buttons); this pane is the rest.
//
// The day being looked at is one for the grid, the month and 日記, and is kept while a note is open (pickedDay).
//
// A phone: tabs 「行事曆」 and 「日記」 (with 日記 off there is only the calendar, and no tab row).
//   行事曆: one row, the date (it opens ui/DatePicker), then 今天 (off while what is shown holds today), ‹ › and
//     天⌄ (the menu 天／週／月). 天 has the seven days of its week under the row instead of ‹ ›; that row swipes by a
//     week. What is drawn (the wide screen's CalendarSources, in a bottom sheet) is under the head's ⋯.
//     天／週／月 is remembered on the device. 天 is one column of the time grid; the week is the same grid with
//     7 columns, held upright narrow: each column only says how many, overlapping things are one block with
//     「+N」, and a task carried onto a column is planned for that day (no hour). Turned sideways it is the wide
//     grid, hours and all. The month (MonthBoard) says what is due; a task carried onto a day is planned for it.
//     A day's heading or cell shows that day as 天. 「待辦」 is in a bottom panel over all three (PhoneTodoDock):
//     one line, half the screen or all of it; a row is held and carried onto the calendar. A swipe goes to
//     the next or the previous day, week or month (hooks/useSwipe).
//   日記: the same row without 天⌄, and that day's journal (DayJournal): the Journal page lives here
//     (業主 2026-12-13).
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

import { useEffect, useState, type ReactNode } from "react";
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, ListFilter, ListTodo, Plus, X } from "lucide-react";
import { addMonths } from "@onden/markdown";
import { Button, DatePicker, DragTag, Menu, MenuItem, MONDAY_FIRST_WEEKDAYS, MonthGrid, Popover, usePopover, Pressable, Segmented, SheetHeader, Tab, TabList, TabPanel } from "../../../components/ui";
import ShellDialog from "../../../components/ShellDialog";
import { MOBILE_QUERY, useMediaQuery } from "../../../hooks/useIsMobile";
import { useTasksEnabled } from "../../../hooks/useShellFeature";
import { usePaneSize } from "../../../hooks/usePaneSize";
import { useSwipe } from "../../../hooks/useSwipe";
import { usePageColumns } from "../../../lib/pageColumns";
import { useToday } from "../../../hooks/useToday";
import { useT } from "../../../lib/i18n";
import { addDays, monthId } from "../../../lib/localDate";
import { PORTRAIT_PHONE_QUERY } from "../../../lib/mediaQuery";
import { holdSurface } from "../../../lib/touchHold";
import { classNames } from "../../../lib/utils";
import { PREFS, usePersistedChoice, usePersistedFlag } from "../../../lib/prefs";
import { weekDays, weekdayText, weekRangeLabel } from "./DayStrip";
import MonthBoard from "./MonthBoard";
import PhoneTodoDock from "./PhoneTodoDock";
import TimelinePlanner from "./TimelinePlanner";
import { useDayItemActions } from "./dayTaskWrites";
import { putTaskOnDay } from "./moveTaskToDay";
import { landingText } from "./timeGridLayout";
import { useGridDays } from "./useGridDays";
import DayJournal from "./DayJournal";
import { leaveOpenedDay, onJournalAsked, onPickedDayForgotten, openedAlone, pickedDay, rememberPickedDay } from "../pickedDay";
import { useShownDay } from "../useShownDay";
import { useDailyNotesEnabled } from "../../../hooks/useModuleFilter";
import CalendarSources from "./CalendarSources";
import { useCourseBlocks } from "./CourseBlocks";
import { useSubscribedCalendars } from "./useSubscribedCalendars";
import { useDayMarks } from "../useDayMarks";
import { CALENDAR_KINDS, useCalendarFilter } from "../../../lib/tasks";
import type { ExternalEvent } from "../../../lib/externalCalendars";
import ExternalEventSheet from "./external/ExternalEventSheet";
import { dayIdLabel, monthLabel } from "../../../lib/timeLabels";
import "./strings";
import "./day.css";
import { PhonePageHead, type PhoneHeadAction } from "../../../components/phone";

/** What the middle of a wide screen shows. */
type CalendarView = "day" | "3days" | "week" | "month";
const CALENDAR_VIEWS: readonly CalendarView[] = ["day", "3days", "week", "month"];
const WIDE_VIEWS: readonly (readonly [CalendarView, string])[] = [["day", "One day"], ["3days", "3 days"], ["week", "Week"], ["month", "Month"]];
type PhoneTab = "calendar" | "journal";
/** The right panel's pages on a wide screen. */
type PanelTab = "todo" | "journal";
const PANEL_TABS: readonly PanelTab[] = ["todo", "journal"];
type PhoneSpan = "day" | "week" | "month";
const PHONE_SPANS: readonly PhoneSpan[] = ["day", "week", "month"];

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
  phoneActions?: readonly PhoneHeadAction[];
  /** What the page has to say about what is drawn (「只看：…」, a save still waiting): right above the calendar, under a phone's head. */
  notice?: ReactNode;
};

const daysOf = (view: CalendarView, date: string): string[] =>
  view === "week" ? weekDays(date) : view === "3days" ? [date, addDays(date, 1), addDays(date, 2)] : [date];

export default function DayPane({ onOpenNode, todo, todoCount, actions, onCreate, spaces = [], phoneActions = [], notice }: Props) {
  const t = useT();
  const phone = useMediaQuery(MOBILE_QUERY);
  const upright = useMediaQuery(PORTRAIT_PHONE_QUERY);
  const today = useToday();
  const tasksOn = useTasksEnabled();
  const journalOn = useDailyNotesEnabled();
  // On today it moves on at midnight; a chosen day stays.
  const [date, showDate] = useShownDay(today, pickedDay, rememberPickedDay);
  // A day a phone opened from its week or month is shown as 天 without rewriting the chosen span, and is still that
  // after a note was opened from it (pickedDay).
  const [openedDay, setOpenedDay] = useState(() => openedAlone(today));
  useEffect(() => onPickedDayForgotten(() => { showDate(today); setOpenedDay(false); }), [showDate, today]);
  const pick = (next: string) => { showDate(next); if (openedDay) rememberPickedDay(next, today, true); };
  const backToToday = () => pick(today);
  const [view, setView] = usePersistedChoice<CalendarView>(PREFS.tasksCalendarView, CALENDAR_VIEWS, "week");
  const [chosenSpan, chooseSpan] = usePersistedChoice<PhoneSpan>(PREFS.tasksPhoneSpan, PHONE_SPANS, "day");
  const span: PhoneSpan = openedDay ? "day" : chosenSpan;
  const setSpan = (next: PhoneSpan) => { setOpenedDay(false); leaveOpenedDay(); chooseSpan(next); };
  const pane = usePaneSize(phone);
  const compact = pane.size === "narrow";
  const [storedPanelTab, setPanelTab] = usePersistedChoice<PanelTab>(PREFS.tasksPanelTab, PANEL_TABS, "todo");
  const panelTab: PanelTab = journalOn ? storedPanelTab : "todo";
  // A phone's 日記 tab and a wide screen's 日記 panel are one remembered choice (a link to 日記 opens either).
  const tab: PhoneTab = panelTab === "journal" ? "journal" : "calendar";
  const setTab = (next: PhoneTab) => setPanelTab(next === "journal" ? "journal" : "todo");
  // The narrow pane owns its temporary drawer. Resizing never writes the desktop preference.
  const widePanel = usePersistedFlag(PREFS.tasksTodoShown, true);
  const drawer = useState(panelTab === "journal" && widePanel[0]);
  const [todoShown, showTodo] = compact ? drawer : widePanel;
  const [sideShown, showSide] = usePersistedFlag(PREFS.tasksSideShown, true);
  usePageColumns(phone || compact ? null : {
    left: { label: t("Calendar and filters"), open: sideShown, toggle: () => showSide((v) => !v) },
    right: tasksOn ? { label: t("Side panel"), open: todoShown, toggle: () => showTodo((v) => !v) } : undefined,
  });
  const side = !compact && sideShown;
  const [picking, setPicking] = useState(false);
  const picker = usePopover<HTMLButtonElement>({ open: compact && picking, onClose: () => setPicking(false) });
  useEffect(() => onJournalAsked(() => { setPanelTab("journal"); showTodo(true); }), [setPanelTab, showTodo]);
  const [filtering, setFiltering] = useState(false);
  const [spanMenuOpen, setSpanMenuOpen] = useState(false);
  const spanMenu = usePopover<HTMLButtonElement>({ open: spanMenuOpen, onClose: () => setSpanMenuOpen(false), placement: "bottom-end" });
  const [openEvent, setOpenEvent] = useState<ExternalEvent | null>(null);
  const { open, toggle } = useDayItemActions(onOpenNode);

  // What is on show: a phone's 日記 is one day, its 行事曆 a day, a week or a month; a wide screen's is its view.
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
  const openDay = (next: string) => {
    showDate(next);
    if (phone) { rememberPickedDay(next, today, true); setOpenedDay(true); } else setView("day");
  };
  const step = (direction: -1 | 1) => pick(shown === "week" ? addDays(date, 7 * direction) : shown === "3days" ? addDays(date, 3 * direction) : month ? addMonths(date, direction) : addDays(date, direction));
  const dayText = `${landingText(date, today, null)}（${weekdayText(date)}）`;
  const swipe = useSwipe(step);
  const swipeWeek = useSwipe((direction) => pick(addDays(date, 7 * direction)));
  const weekRow = tab === "calendar" && shown === "day";
  const steps = <>
    <Button variant="icon" size="sm" onClick={() => step(-1)} aria-label={month ? t("Previous month") : shown === "day" ? t("Previous day") : shown === "week" ? t("Previous week") : t("Previous days")}><ChevronLeft size={20} aria-hidden="true" /></Button>
    <Button variant="icon" size="sm" onClick={() => step(1)} aria-label={month ? t("Next month") : shown === "day" ? t("Next day") : shown === "week" ? t("Next week") : t("Next days")}><ChevronRight size={20} aria-hidden="true" /></Button>
  </>;
  const [year, monthNumber] = date.split("-").map(Number) as [number, number];
  const rangeText = month ? monthLabel(year, monthNumber - 1)
    : shown === "week" ? weekRangeLabel(date) : shown === "3days" ? `${landingText(dates[0]!, today, null)} – ${landingText(dates[2]!, today, null)}` : dayText;

  // A phone's one row: the date on the left; 今天, ‹ › and 天⌄ keep their places on the right whatever the date says.
  const sameYear = today.startsWith(`${year}-`);
  const phoneDate = month || shown === "week" ? rangeText
    : sameYear ? `${dayIdLabel(date, "short")} ${date === today ? t("Today") : weekdayText(date)}` : dayIdLabel(date, "medium");
  // What the ticks leave out of what there is to draw here.
  const narrowed = filter.kinds.some((kind) => kinds.includes(kind)) || spaces.some((sp) => filter.spaces.includes(sp.id))
    || !!calendars?.some((cal) => filter.calendars.includes(cal.id));
  const filterName = narrowed ? t("Filter (filtered)") : t("Filter");
  // 日記 has nothing the ticks leave out.
  const phoneHeadActions: PhoneHeadAction[] = [
    ...phoneActions,
    ...(tab === "calendar" ? [{ id: "filter", label: filterName, marked: narrowed, onSelect: () => setFiltering(true), Icon: ListFilter }] : []),
  ];
  const atToday = date === today || (month && today.startsWith(monthId(year, monthNumber - 1)));
  const nav = (
    <div className="cal-nav">
      <DatePicker className="cal-date" label={t("Which day")} value={date} today={today} onChange={(next) => { if (next) pick(next); }}
        text={<span className="cal-nav-label" aria-live="polite">{phoneDate}</span>} />
      {/* Off, not gone, while today is in view: it keeps its place and the focus that pressed it. */}
      <Button variant="ghost" size="sm" className="cal-back-today" onClick={() => { if (!atToday) backToToday(); }}
        aria-label={t("Back to today")} aria-disabled={atToday}>{t("Today")}</Button>
      {/* 天 steps by its week row (weekStrip) and by a swipe. */}
      {!weekRow && steps}
      {tab === "calendar" && <>
        <Button ref={spanMenu.anchor} variant="ghost" size="sm" className="cal-span-menu" aria-haspopup="menu" aria-expanded={spanMenuOpen}
          onClick={() => setSpanMenuOpen((open) => !open)} aria-label={t("Day, week or month")}>
          {t(span === "day" ? "Day" : span === "week" ? "Week" : "Month")}<ChevronDown size={16} aria-hidden="true" />
        </Button>
        {spanMenuOpen && <Menu popover={spanMenu} label={t("Day, week or month")}>
          {PHONE_SPANS.map((value) => <MenuItem key={value} checked={span === value} onSelect={() => { setSpan(value); setSpanMenuOpen(false); }}>
            {t(value === "day" ? "Day" : value === "week" ? "Week" : "Month")}
          </MenuItem>)}
        </Menu>}
      </>}
    </div>
  );

  const body = month ? (
    <MonthBoard date={date} today={today} onPickDay={openDay} onShowMonth={pick} onDropTask={tasksOn ? (id, day) => { void putTaskOnDay(id, day); } : undefined} />
  ) : (
    <TimelinePlanner enabled={tasksOn} phone={phone} days={days} today={today} nowMs={nowMs} narrow={phone && upright && shown !== "day"}
      underlay={courses.any && !filter.kinds.includes("course") ? courses.underlay : undefined}
      onOpen={open} onToggle={toggle} onPickDay={openDay} onOpenExternal={setOpenEvent} />
  );

  // 「待辦」: on a phone a panel docked at the bottom (PhoneTodoDock); on a wide screen a page of the right panel.
  const countBadge = todoCount !== null && <span className="tasks-mode-count">{todoCount}</span>;
  const todoBlock = <section className="cal-todo" aria-label={t("To do")} ref={holdSurface}>{todo}</section>;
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
  const phoneTabs: readonly (readonly [PhoneTab, string])[] = [["calendar", "Calendar view"], ["journal", "Journal"]];
  const weekStrip = weekRow ? (
    <div className="cal-week-strip" role="group" aria-label={weekRangeLabel(date)} {...swipeWeek}>
      {weekDays(date).map((day, index) => (
        <Pressable key={day} type="button" className={classNames("cal-week-day", day === today && "is-today")} onClick={() => openDay(day)}
          aria-current={day === date ? "date" : undefined}
          aria-label={`${weekdayText(day)} ${dayIdLabel(day, "monthDay")}${written.has(day) || planned.has(day) ? ` · ${t("Has content")}` : ""}`}>
          <span className="cal-weekday" aria-hidden="true">{t(MONDAY_FIRST_WEEKDAYS[index]!)}</span>
          <span className="cal-week-number" aria-hidden="true">{Number(day.slice(8))}</span>
          <span className={classNames("cal-week-dot", (written.has(day) || planned.has(day)) && "is-on")} aria-hidden="true" />
        </Pressable>
      ))}
    </div>
  ) : null;
  const phonePage = <>
    {nav}
    {tab === "journal" ? <div className="cal-journal-scroll phone-page-fade"><DayJournal date={date} today={today} tasksOn={tasksOn} onOpenNode={onOpenNode} dateHeading={false} /></div> : (
      <>
        {weekStrip}
        <div className="cal-main" {...swipe}>{body}</div>
        {tasksOn && <PhoneTodoDock todo={todo} count={countBadge} onCreate={onCreate} />}
      </>
    )}
  </>;

  return (
    <section ref={pane.ref} className={classNames("day-pane", "cal", phone ? "is-phone" : "is-wide")} aria-label={t("Task calendar")}>
      {phone ? <>
        {journalOn ? <PhonePageHead label={t("Task calendar")} tabs={phoneTabs.map(([id, label]) => ({ id, label: t(label), current: tab === id, domId: `cal-tab-${id}`, controls: "cal-panel", onSelect: () => setTab(id) }))} actions={phoneHeadActions} />
          : <PhonePageHead title={t("Schedule")} actions={phoneHeadActions} />}
        {notice}
        {journalOn ? <>
          <TabPanel className="cal-panel" id="cal-panel" labelledBy={`cal-tab-${tab}`}>{phonePage}</TabPanel>
        </> : <div className="cal-panel">{phonePage}</div>}
      </> : <>
        {notice}
        <div className={classNames("cal-wide", compact && "cal-compact", side && "has-side", tasksOn && todoShown && "has-todo")}>
          <header className="cal-head">
            <Button size="sm" variant="secondary" className="cal-today" onClick={() => { backToToday(); if (month) setView("day"); }}>{t("Today")}</Button>
            <div className="cal-steps">
              {steps}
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
      </>}
      {phone && filtering && (
        <ShellDialog sheet="bottom" className="cal-filter-sheet" label={t("Filter")} onClose={() => setFiltering(false)}>
          <SheetHeader title={t("Filter")} onClose={() => setFiltering(false)} />
          <CalendarSources kinds={kinds} spaces={spaces} calendars={calendars} onLeave={() => setFiltering(false)} />
        </ShellDialog>
      )}
      <DragTag />
      {openEvent && <ExternalEventSheet event={openEvent} onClose={() => setOpenEvent(null)} onOpenNode={onOpenNode} />}
    </section>
  );
}
