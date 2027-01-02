// 「安排時間」: the times one task is planned for, put on a day's hours. Type a time in words, pick a day, tap an
// empty stretch to add one, drag a block (or its lower edge; Alt+arrows from the keyboard) to change it, or pick
// it and set its clock or delete it under the days. The day's other things are drawn pale and cannot be moved.
// It only says what the list of times should become (`onChange`); the task sheet writes it.

import { useMemo, useState, type ReactNode } from "react";
import { Trash2 } from "lucide-react";
import type { DayItem } from "@onden/markdown";
import { parseTaskInput } from "@onden/markdown/task-parse";
import { placed, type PlannedSpan } from "@onden/markdown/task-spans";
import { Button, FieldError, TextField, TimeField } from "../../../components/ui";
import { useTagRows, useAllNodes } from "../../../lib/appStore";
import { useWorkspaceTasksRead } from "../../../lib/data";
import { getLocale, useT } from "../../../lib/i18n";
import { isEnterKey } from "../../../lib/keys";
import { dayWindow } from "../../../lib/dayWindow";
import { dayAndClock } from "../../../lib/localDate";
import { newSpan, taskDayItems } from "../../../lib/tasks";
import { taskOfBlock } from "./dayItemText";
import DayStrip from "./DayStrip";
import TimeGrid from "./TimeGrid";
import { useCourseBlocks } from "./CourseBlocks";
import { useGridDays } from "./useGridDays";
import { itemSpan } from "./timelineDrag";
import { SNAP_MINUTES, type PlacedSlot } from "./timelineSlots";
import "./strings";
import "./day.css";
import "./arrangeTime.css";

type Props = {
  taskId: string;
  spans: readonly PlannedSpan[];
  /** The day whose hours show, and the time being edited (null: none). */
  date: string;
  selected: string | null;
  today: string;
  /** False: as many times as a task can have are planned. */
  canAdd: boolean;
  /** Which day and time to show. */
  onShow: (date: string, spanId: string | null) => void;
  onChange: (next: PlannedSpan[]) => unknown;
  /** Under the hours: the repeat rule. */
  children?: ReactNode;
};

const NONE = new Set<string>();

export default function ArrangeTime({ taskId, spans, date, selected, today, canAdd, onShow, onChange, children }: Props) {
  const t = useT();
  const nodes = useAllNodes();
  const tags = useTagRows();
  const tasks = useWorkspaceTasksRead().value;
  const dates = useMemo(() => [date], [date]);
  const { days, nowMs } = useGridDays(dates, date, today);
  const courses = useCourseBlocks(() => {});
  const [typed, setTyped] = useState("");
  const [unread, setUnread] = useState(false);
  const [monthOpen, setMonthOpen] = useState(false);
  const span = spans.find((s) => s.id === selected) ?? null;
  const planned = useMemo(() => new Set(spans.flatMap((s) => s.date ?? [])), [spans]);

  // This task's blocks are read from its own row, so a hidden kind or space never hides what is being arranged.
  const grid = useMemo(() => {
    const day = days[0]!;
    const own = taskDayItems({ date, today, nodes, tasks: tasks.filter((task) => task.id === taskId), tags: tags ?? [] })
      .map((item) => ({ ...item, detail: undefined }));
    const others = day.items.filter((item) => item.ref?.id !== taskId && item.at);
    return [{ date, items: [...others, ...own], due: [], external: day.external }];
  }, [days, date, today, nodes, tasks, taskId, tags]);
  // The picked time is marked on the hours, and scrolled to (the grid does that for a slot being planned).
  const picked = useMemo(() => {
    const item = span?.start && span.date === date ? grid[0]!.items.find((row) => row.ref?.id === taskId && (row.ref.span ?? span.id) === span.id) : undefined;
    const at = item && itemSpan(dayWindow(date), item);
    return at ? { date, slot: { startMinutes: at.startMinutes, endMinutes: at.endMinutes ?? at.startMinutes + SNAP_MINUTES, time: span!.start!, until: span!.end ?? null } } : null;
  }, [grid, span, date, taskId]);
  const untimed = spans.filter((s) => s.date === date && !s.start);

  // A time with no day yet takes the first day given, and its own clock with it unless another is named, as the server
  // does for a day given anywhere else (@onden/markdown editTaskSpans).
  const waiting = spans.find((s) => !s.date);
  const add = (day: string, time: string | null, until: string | null) => {
    if (!canAdd && !waiting) return;
    const others = spans.filter((s) => s !== waiting);
    const made = time ? newSpan(others, day, time, until) : newSpan(others, day, waiting?.start ?? null, waiting?.end ?? null);
    onShow(day, made.id);
    void onChange([...others, made]);
    return made.id;
  };
  // The time whose day was just tapped: a tap on another day corrects it, where for any other time it only looks at that day.
  const [dayTapped, setDayTapped] = useState<string | null>(null);
  const pickDay = (day: string) => {
    if (span && !span.date) setDayTapped(add(day, null, null) ?? null);
    else if (span && span.id === dayTapped) {
      onShow(day, span.id);
      void onChange(spans.map((s) => (s === span ? placed(s.id, day, s.start, s.end) : s)));
    } else onShow(day, null);
  };
  const submit = () => {
    const line = typed.trim();
    if (!line) return;
    const now = dayAndClock();
    // 「7 點到 8 點半」 as one writes it with spaces: the parser reads a number only against its 點.
    const read = parseTaskInput(line.replace(/(\d)\s+(?=[點点])/g, "$1"), { today: now.today, nowTime: now.nowTime, locale: getLocale() });
    const day = read.when_stated && read.when_date ? read.when_date : read.time ? date : null;
    if (!day) { setUnread(true); return; }
    add(day, read.time, read.until);
    setTyped("");
  };
  const put = (id: string, day: string, slot: Pick<PlacedSlot, "time" | "until">) => {
    onShow(day, id);
    return onChange(spans.map((s) => (s.id === id ? placed(id, day, slot.time, slot.until) : s)));
  };
  const spanOfKey = (key: string) => {
    const block = taskOfBlock(key);
    return block.id === taskId ? block.span ?? spans[0]?.id ?? null : null;
  };
  const moveBlock = async (key: string, day: string, slot: PlacedSlot) => {
    const id = spanOfKey(key);
    return id ? put(id, day, slot) : false;
  };
  const openItem = (item: DayItem) => { if (item.ref?.id === taskId) { setDayTapped(null); onShow(date, item.ref.span ?? spans[0]?.id ?? null); } };
  const remove = (id: string) => { onShow(date, null); void onChange(spans.filter((s) => s.id !== id)); };
  const setClock = (start: string | null, end: string | null) => { if (span) void onChange(spans.map((s) => (s.id === span.id ? placed(s.id, s.date, start, end) : s))); };

  return (
    <div className="arrange" onKeyDown={(event) => {
      if (event.key !== "Delete" || !span || (event.target as Element).closest("input, select, textarea")) return;
      event.preventDefault();
      remove(span.id);
    }}>
      <TextField className="arrange-words" value={typed} aria-label={t("Add a time in words")} placeholder={t("Tomorrow 19:00-20:30")}
        disabled={!canAdd} onChange={(event) => { setTyped(event.target.value); setUnread(false); }}
        onKeyDown={(event) => { if (isEnterKey(event)) { event.preventDefault(); submit(); } }} />
      {unread && <FieldError>{t("No day or time in that")}</FieldError>}
      <DayStrip date={date} today={today} written={NONE} planned={planned} monthOpen={monthOpen} onMonthOpenChange={setMonthOpen}
        onPick={pickDay} />
      <div className="arrange-chosen">
        {untimed.map((s) => (
          <Button key={s.id} size="sm" variant="ghost" className="arrange-untimed" aria-pressed={selected === s.id} onClick={() => onShow(date, s.id)}>
            {t("No set time")}
          </Button>
        ))}
        {span && (!span.date || span.date === date) && (
          <>
            {!span.date && <span>{t("No date")}</span>}
            <TimeField className="tk-sheet-input" hourLabel={t("Hour")} minuteLabel={t("Minute")} label={t("Starts at")} value={span.start ?? ""}
              onChange={(value) => setClock(value || null, value ? span.end ?? null : null)} />
            {span.start && (
              <>
                <span aria-hidden="true">–</span>
                <TimeField className="tk-sheet-input" hourLabel={t("Hour")} minuteLabel={t("Minute")} label={t("Ends at")} value={span.end ?? ""}
                  onChange={(value) => setClock(span.start!, value || null)} />
              </>
            )}
            <Button variant="icon" size="sm" className="arrange-delete" aria-label={t("Delete this time")} title={t("Delete this time")} onClick={() => remove(span.id)}>
              <Trash2 size={16} aria-hidden="true" />
            </Button>
          </>
        )}
      </div>
      <TimeGrid days={grid} today={today} nowMs={nowMs} onOpen={openItem} underlay={courses.any ? courses.underlay : undefined} draft={picked}
        plan={{ onSlot: (day, slot) => { add(day, slot.time, slot.until); }, onDropTask: () => {}, onMoveBlock: moveBlock, canMove: (item) => item.ref?.id === taskId }} />
      {children}
    </div>
  );
}
