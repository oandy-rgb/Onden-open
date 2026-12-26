// The 日程 page (id "tasks"): a calendar (業主 2026-12-08, issue #2513) — on a phone the tabs 「行事曆」 and 「日記」,
// on a wide screen laid out like Google Calendar (業主 2026-12-13): the calendar's own top bar carries this
// page's buttons, 「新增任務」 tops the left column, 「待辦」 is on the right. The
// calendar is the daily module's (TaskCalendar, modules/daily/day/DayPane); this page hands it
// 「待辦」 (TodoList: what could go on today, any time, someday — rows with their own 排到今天／某天)
// and owns the row, the task sheet and the header. The lists read the local task list, so a change
// moves a task at once, online or not; the writer queues it for the server. The sorting rules are
// lib/tasks/taskModel (pure, tested).

import { Suspense, useMemo } from "react";
import { Plus } from "lucide-react";
import { useShownStatus } from "../../lib/data";
import { useT } from "../../lib/i18n";
import { useToday } from "../../hooks/useToday";
import { useTasksEnabled } from "../../hooks/useShellFeature";
import EmptyState from "../../components/EmptyState";
import TasksUnreadable from "../../components/TasksUnreadable";
import { Pressable } from "../../components/ui";
import { SpaceFilterButton, SpaceFilterNote, usePhoneSpaceFilter } from "../../components/SpaceFilter";
import { spaceLabel, useSpaces } from "../../lib/spaces";
import { showOnlySpace, useCalendarFilter } from "../../lib/tasks";
import { bucketTasks, isOpen, todayCandidates, type TaskItem } from "../../lib/tasks";
import type { NotifyPermission } from "../../hooks/useDueSoonNotifications";
import { TaskCalendar } from "../index";
import ReminderToggle, { reminderAction } from "./ReminderToggle";
import { useIsMobile } from "../../hooks/useIsMobile";
import { usePhoneTopbarActions } from "../../lib/phoneTopbarActions";
import TaskRow from "./TaskRow";
import { TaskSection } from "./TaskSection";
import TodoList from "./TodoList";
import { requestFocus } from "../../lib/focus";
import TaskSheet from "./TaskSheet";
import { useTaskBoard } from "./useTaskBoard";
import { openQuickAddTask } from "./openQuickAddTask";
import "../../components/TagsPanel.css";
import "./TasksMode.css";

const NO_SPACES: readonly string[] = [];

type Props = {
  online: boolean;
  onSelectNode: (id: string) => void;
  onRefresh: () => void;
  /** Surface a write failure (toast) — wired to BuilderApp's addToast. */
  onError: (message: string) => void;
  /** Browser permission for due-soon OS reminders. */
  reminderPermission: NotifyPermission;
  /** Ask the browser to allow reminders. No-op if already decided. */
  onEnableReminders: () => void;
};

export default function TasksMode({ online, onSelectNode, onRefresh, onError, reminderPermission, onEnableReminders }: Props) {
  const t = useT();
  const today = useToday();
  const tasksOn = useTasksEnabled();
  // The board (useTaskBoard) owns the list and what a row's buttons do.
  const { spaces: allSpaces } = useSpaces(online);
  const spaces = useMemo(() => allSpaces.filter((sp) => sp.kind !== "system"), [allSpaces]);
  // Which spaces show: ticked in the calendar's filter (lib/tasks/calendarFilter); without the calendar, one or all.
  const filter = useCalendarFilter();
  const hiddenSpaces = spaces.length >= 2 ? filter.spaces : NO_SPACES;
  const shownSpaces = spaces.filter((sp) => !hiddenSpaces.includes(sp.id));
  const onlySpace = shownSpaces.length === 1 && spaces.length >= 2 ? shownSpaces[0]!.id : null;
  const { items, tasksRead, justDone, sheetTask, setSheetId, notes, actions, toggle, planToday, parkSomeday } =
    useTaskBoard({ online, onSelectNode, onRefresh, onError, hiddenSpaces });
  const status = useShownStatus(tasksRead);
  const buckets = useMemo(() => bucketTasks(items, today, justDone), [items, today, justDone]);

  // A row of 待辦: carried to the calendar, or planned with its own buttons.
  const rowFor = (task: TaskItem, candidate = false) => (
    <TaskRow
      key={task.id}
      task={task}
      today={today}
      showWhen={task.whenDate !== today}
      onToggle={toggle}
      onOpen={(row) => setSheetId(row.id)}
      onFocus={(row) => requestFocus(row.id)}
      planDrag
      onPlanToday={(row) => { void planToday(row); }}
      onSomeday={candidate ? parkSomeday : undefined}
    />
  );
  const candidates = useMemo(() => todayCandidates(items, today, justDone), [items, today, justDone]);
  // Each task once: one that could go on today (late, or due soon) is in that group, not again under 隨時／某天.
  // 隨時 also lists a later day's tasks with no time, by day, after those with none (業主 2026-12-13「直接放到隨時」):
  // on the calendar they are only a count in that day's 「這天要做」, out of sight until that week is shown.
  const { anytime, someday } = useMemo(() => {
    const inCard = new Set(candidates.map((task) => task.id));
    const later = buckets.upcoming.flatMap((day) => day.items.filter((task) => !task.time));
    return { anytime: [...buckets.anytime, ...later].filter((task) => !inCard.has(task.id)), someday: buckets.someday.filter((task) => !inCard.has(task.id)) };
  }, [buckets, candidates]);
  const loading = status === "loading" ? <EmptyState size="inline" role="status" title={t("Loading…")} /> : null;
  const unreadable = status === "unreadable" ? <TasksUnreadable /> : null;
  const todoItems = [...candidates, ...anytime, ...someday];
  // A total over the tasks read so far (a task just added is already there) would be a number that then changes: none until all are read.
  const todoCount = status === "loading" || unreadable ? null : todoItems.filter((task) => isOpen(task.status)).length;
  const todo = unreadable ?? (status === "loading" && todoItems.length === 0 ? loading : (
    <TodoList candidates={candidates.map((task) => rowFor(task, true))}
      anytime={anytime.map((task) => rowFor(task))} someday={someday.map((task) => rowFor(task))} />
  ));
  const todayPage = buckets.today;

  // A phone has no title row: the bar above names the page and holds its buttons. Spaces are ticked in the
  // calendar's own filter; the bar's space button is only for the plain list (module off).
  const phone = useIsMobile();
  const bell = reminderAction(reminderPermission, onEnableReminders, t);
  const spaceFilter = { spaces, value: onlySpace, onChange: (id: string | null) => showOnlySpace(spaces.map((sp) => sp.id), id), menuLabel: t("Show tasks from one space") };
  const phoneSpace = usePhoneSpaceFilter(spaceFilter);
  usePhoneTopbarActions(phone ? [
    ...(!tasksOn && phoneSpace.action ? [phoneSpace.action] : []),
    ...(bell ? [bell] : []),
    { id: "add-task", label: t("Add task"), Icon: Plus, onSelect: () => openQuickAddTask() },
  ] : []);

  return (
    <section className="tasks-mode tasks-page">
      {/* A phone has no header row: the note below shows only while narrowed to one space.
          A computer's calendar has its own top bar for these buttons; the plain list (module off) keeps the title row. */}
      {phone ? (
        <>{phoneSpace.menu}<SpaceFilterNote {...spaceFilter} /></>
      ) : tasksOn ? null : (
        <header className="tasks-mode-header">
          <h2 className="tasks-mode-title">{t("Schedule")}</h2>
          {spaces.length >= 2 && <SpaceFilterButton {...spaceFilter} />}
          <ReminderToggle permission={reminderPermission} onEnable={onEnableReminders} />
          <Pressable type="button" className="tasks-add" onClick={() => openQuickAddTask()} aria-label={t("Add task")} title={t("Add task")}>
            <Plus size={20} />
          </Pressable>
        </header>
      )}

      {/* A slow direct save has no queue badge. Offline and refused writes
          already have their own notices in the shell and recovery panel. */}
      {status === "pending" && <p className="tasks-waiting" role="status">{t("Waiting for changes to be confirmed…")}</p>}
      <div className="tasks-mode-body">
        {tasksOn ? (
          <Suspense fallback={null}>
            <TaskCalendar onOpenNode={onSelectNode} todo={todo} todoCount={todoCount} onCreate={phone ? undefined : () => openQuickAddTask()}
              spaces={spaces.length >= 2 ? spaces.map((sp) => ({ id: sp.id, name: spaceLabel(sp) })) : []}
              actions={phone ? undefined : <ReminderToggle permission={reminderPermission} onEnable={onEnableReminders} />} />
          </Suspense>
        ) : (
          <>
            {todayPage.today.length + todayPage.evening.length + todayPage.dueSoon.length === 0 && (loading ?? unreadable ?? <p className="tags-mode-empty">{t("Nothing for today.")}</p>)}
            {todayPage.today.length > 0 && <TaskSection title={t("Today")}><ul className="tasks-list">{todayPage.today.map((task) => rowFor(task))}</ul></TaskSection>}
            {todayPage.evening.length > 0 && <TaskSection title={t("Tonight")}><ul className="tasks-list">{todayPage.evening.map((task) => rowFor(task))}</ul></TaskSection>}
            {todayPage.dueSoon.length > 0 && <TaskSection title={t("Due soon")} tone="soon"><ul className="tasks-list">{todayPage.dueSoon.map((task) => rowFor(task))}</ul></TaskSection>}
          </>
        )}
      </div>

      {sheetTask && (
        <TaskSheet key={sheetTask.id} task={sheetTask} today={today} notes={notes} actions={actions} onClose={() => setSheetId(null)} />
      )}
    </section>
  );
}
