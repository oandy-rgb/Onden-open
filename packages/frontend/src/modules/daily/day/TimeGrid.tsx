// The time grid: one day, three days or a week, drawn the same way (業主 2026-12-08, issue #2513:
// 「我覺得要渲染成新版，舊的時間軸不好用」). Left, an hour on every line; then a column a day, each thing
// at the height of its start and as tall as it lasts; a red line at now. Above the hours, what belongs to
// a day and to no hour: all-day events, its 「到期」 tasks (deadline that day, marked with the word on one
// day and with an icon of that name across several), and 「這天要做 N」 (its tasks with no time: opened, they can be carried onto an hour). A bar with nothing
// in it is not drawn: one day with none of these starts at the hours; several days always head their
// columns with the date. Empty hours are never folded; the grid opens at now.
//
// Two widths:
//   - wide (a computer, a tablet, a phone turned sideways): overlapping things side by side, a
//     planned task dragged to another hour or another day's column, its lower edge pulled; a task
//     carried in lands on the hour under it (30-minute steps); a tap on an empty stretch plans one there.
//   - narrow (a phone held upright, a week): each column only says how many (「要做 3 · 到期 1」),
//     things are small blocks with their title, overlapping ones are one block with 「+N」 (tapped,
//     it lists them), and a task carried onto a column is planned for that day only — the column is
//     too thin to aim at an hour.
//
// The data and the writes are the timeline's, unchanged: DayItems from the modules (useDayItems /
// collectDayItems), the slot maths (timelineSlots, timelineDrag), the block gestures (useBlockDrag),
// the writes (dayTaskWrites, moveTaskToDay) through the caller's `plan`. A carried task is lib/taskDrag.
// `underlay` is where a day's fixed weekly slots (courses) will be drawn: solid, under the tasks.

import { Fragment, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type Ref } from "react";
import { CalendarClock, Check, Timer } from "lucide-react";
import { formatLineTime, layoutDayItems, type DayItem, type DayWindow } from "@onden/markdown";
import { Button, Pressable, Sheet } from "../../../components/ui";
import { requestFocus } from "../../../lib/focus";
import { useT } from "../../../lib/i18n";
import { clockLabel, dayWindow } from "../../../lib/dayWindow";
import { holdSurface } from "../../../lib/touchHold";
import { closestAtPoint } from "../../../lib/pointerDragSession";
import { observeSize } from "../../../lib/observeSize";
import { registerTaskDropZone, taskDragSource, taskDropHandlers, type TaskDropZone } from "../../../lib/taskDrag";
import { taskRefById, useTaskRefs } from "../../../lib/taskRefs";
import { classNames } from "../../../lib/utils";
import { blockKey, itemTimeText, itemTitle } from "./dayItemText";
import { dayNumber, weekdayText } from "./DayStrip";
import { AllDayStrip, ExternalBlocks } from "./external/ExternalDayParts";
import type { ExternalEvent } from "../../../lib/externalCalendars";
import { slotAt, slotDrawn, type PlacedSlot } from "./timelineSlots";
import { itemSpan, moveSpan } from "./timelineDrag";
import { HOUR_PX, MIN_BLOCK_MINUTES, MIN_BLOCK_PX, landingText, minutesAtOffset, px, stackOverlaps } from "./timeGridLayout";
import { useBlockDrag } from "./useBlockDrag";
import { useLongPressDraw, type DrawnRange } from "./useLongPressDraw";

/** One column's things. `items`: the day's DayItems on the timeline (tasks and focus; with and without a
 *  time). `due`: the tasks whose deadline is that day. `external`: subscribed-calendar events touching it. */
export type GridDay = { date: string; items: readonly DayItem[]; due: readonly DayItem[]; external?: readonly ExternalEvent[] };

/** A slot being planned on a day. */
export type GridDraft = { date: string; slot: PlacedSlot };

type GridPlan = {
  /** An empty stretch was tapped (or, on a phone, held and drawn). */
  onSlot: (date: string, slot: PlacedSlot) => void;
  /** A task was let go on a day: on an hour (`slot`), or on a narrow column (null: the day only). */
  onDropTask: (taskId: string, date: string, slot: PlacedSlot | null) => void | Promise<unknown>;
  /** How long a carried task already lasts, in minutes (it keeps that length on the hour it lands on); null: no length. */
  lengthOf?: (taskId: string) => number | null;
  /** A planned, open task the reader may write was moved or stretched; called once when the gesture is done. */
  onMoveBlock?: (taskId: string, date: string, slot: PlacedSlot) => Promise<unknown>;
  /** Which things this grid is for (absent: all). The others are drawn `is-fixed`: not moved, and nothing is planned on them. */
  canMove?: (item: DayItem) => boolean;
};

type Props = {
  days: readonly GridDay[];
  today: string;
  nowMs: number;
  /** A phone held upright showing a week: counts only, stacked blocks, a drop plans the day. */
  narrow?: boolean;
  onOpen: (item: DayItem) => void;
  /** Tick or untick a task (its box on the block and in the lists). */
  onToggle?: (item: DayItem) => void;
  /** A day's heading was chosen (to see that day alone). Absent: the heading is only a label. */
  onPickDay?: (date: string) => void;
  onOpenExternal?: (event: ExternalEvent) => void;
  /** Absent: the grid only shows. */
  plan?: GridPlan;
  draft?: GridDraft | null;
  draftRef?: Ref<HTMLDivElement>;
  /** What is drawn under a day's tasks (solid blocks of fixed weekly slots); given the day and where a minute is. */
  underlay?: (date: string, y: (minutes: number) => number) => ReactNode;
  /** Scroll to now (or the first thing on another day) when the days change. */
  autoScroll?: boolean;
};

/** Presses and taps on these are a thing's own, not an empty stretch's. */
/** A day's lanes are as wide as the pane lets them be: `data-lane` is "tight" when a block has no room for its time
 *  and "tiny" when it has none for its check box either (day.css). Measured on the lanes themselves, like a pane. */
const TIGHT_LANE_PX = 112;
const TINY_LANE_PX = 64;
function measureLane(el: HTMLElement | null): (() => void) | undefined {
  if (!el) return;
  return observeSize(el, ([entry]) => {
    const width = entry?.contentRect.width ?? 0;
    if (width > 0 && width < TIGHT_LANE_PX) el.dataset.lane = width < TINY_LANE_PX ? "tiny" : "tight";
    else delete el.dataset.lane;
  });
}

const BLOCK_SELECTOR = ".day-block, .day-block-focus, .day-block-check, .day-block-grip, .ext-block, .tg-stack, .tg-underlay > *";
/** The hour label hides when "now" is this close to it (now's time, in the same gutter, would cover it). */
const HOUR_LABEL_CLEARANCE_MINUTES = 20;
const isOpenTask = (item: DayItem) => item.kind === "task" && item.done === false;

export default function TimeGrid({ days, today, nowMs, narrow = false, onOpen, onToggle, onPickDay, onOpenExternal, plan, draft, draftRef, underlay, autoScroll = true }: Props) {
  const t = useT();
  const taskRefs = useTaskRefs();
  const windows = useMemo(() => new Map(days.map((day) => [day.date, dayWindow(day.date)])), [days]);
  const windowOf = (date: string): DayWindow => windows.get(date) ?? dayWindow(date);
  const first = days[0]!;
  const firstWindow = windowOf(first.date);
  const lengthMinutes = (firstWindow.endMs - firstWindow.startMs) / 60_000;
  const hours = Array.from({ length: Math.floor(lengthMinutes / 60) + 1 }, (_, i) => i);
  const hourLabel = (hour: number) => { const label = clockLabel(new Date(firstWindow.startMs + hour * 3_600_000).toISOString()); return hour > 0 && label === "00:00" ? "24:00" : label; };
  const scroller = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const minutesAt = (clientY: number) => minutesAtOffset(clientY - (body.current?.getBoundingClientRect().top ?? 0));
  const dayOfElement = (el: Element | null) => el?.closest<HTMLElement>("[data-grid-day]")?.dataset.gridDay ?? null;
  const [expanded, setExpanded] = useState(false);
  // A stretch drawn by a held finger, or (with a title) a carried task where it would land.
  const [preview, setPreview] = useState<(GridDraft & { title?: string }) | null>(null);
  const [overDay, setOverDay] = useState<string | null>(null);
  const [stackOpen, setStackOpen] = useState<readonly DayItem[] | null>(null);
  const [said, setSaid] = useState("");

  const columns = useMemo(() => days.map((day) => {
    const window = windowOf(day.date);
    const { placed, untimed } = layoutDayItems(day.items, window, undefined, MIN_BLOCK_MINUTES);
    const external = day.external ?? [];
    return {
      ...day, window, placed, untimed: untimed.filter((item) => item.kind === "task"),
      allDay: external.filter((e) => e.all_day), timedExternal: external.filter((e) => !e.all_day),
    };
  }), [days, windows]); // eslint-disable-line react-hooks/exhaustive-deps -- windowOf reads `windows`

  // Moving and stretching a planned block, to another hour or another day's column.
  const blocks = useBlockDrag({
    windowOf, minutesAt, scroller: () => scroller.current,
    dayAt: (x, y) => (narrow ? null : closestAtPoint(x, y, "[data-grid-day]")?.dataset.gridDay ?? null),
    commit: (id, date, slot) => plan?.onMoveBlock?.(id, date, slot) ?? Promise.resolve(false),
    onKeyStep: (slot, mode) => setSaid(t(mode === "move" ? "Moved to {time}" : "Length is now {time}", { time: formatLineTime(slot.time, slot.until) })),
  });

  // The grid opens at now (or at the first thing of a day that is not today).
  const firstTop = columns.flatMap((c) => c.placed.map((p) => p.topMinutes)).sort((a, b) => a - b)[0];
  const showsToday = days.some((d) => d.date === today);
  const nowMinutes = (nowMs - windowOf(today).startMs) / 60_000;
  // Now's time sits in the hours' gutter, level with the red line (Google Calendar's way), where it covers no block.
  const nowInGutter = showsToday && (days.length === 1 || !narrow) && nowMinutes >= 0 && nowMinutes <= lengthMinutes;
  const dayKey = days.map((d) => d.date).join(",");
  // 120px under what sticks. Once per set of days, and once more if what a day holds above its hours is read later
  // and nobody has scrolled since: on a phone turned sideways that row does not stick (day.css), so it is scrolled past.
  const opened = useRef<{ key: string; past: number; top: number } | null>(null);
  // What changes the height of that row: the week turned upright or sideways, and what each day holds.
  const holdsKey = narrow ? "" : columns.map((c) => `${c.due.length}.${c.allDay.length}.${c.untimed.length > 0 ? 1 : 0}`).join();
  useEffect(() => {
    const el = scroller.current;
    if (!autoScroll || !el || typeof el.scrollTo !== "function") return;
    const head = el.querySelector(".tg-head");
    const past = head && getComputedStyle(head).display === "contents" ? head.querySelector<HTMLElement>(".tg-head-holds")?.offsetHeight ?? 0 : 0;
    const last = opened.current;
    if (last?.key === dayKey && (last.past === past || el.scrollTop !== last.top)) return;
    const target = showsToday ? nowMinutes : firstTop ?? 8 * 60;
    el.scrollTo({ top: Math.max(0, px(target) - 120) + past });
    opened.current = { key: dayKey, past, top: el.scrollTop };
  }, [dayKey, holdsKey, autoScroll]); // eslint-disable-line react-hooks/exhaustive-deps -- not per tick: now is read when it scrolls

  // A slot opened elsewhere may be off screen: bring it in.
  const draftTop = draft ? px(draft.slot.startMinutes) : null;
  useEffect(() => {
    const el = scroller.current;
    if (draftTop === null || !el || typeof el.scrollTo !== "function" || el.clientHeight === 0) return;
    if (draftTop < el.scrollTop || draftTop > el.scrollTop + el.clientHeight - MIN_BLOCK_PX * 2) el.scrollTo({ top: Math.max(0, draftTop - el.clientHeight / 3) });
  }, [draftTop, draft?.date]);

  // A task carried in (lib/taskDrag: the mouse's drag and a finger's hold reach the same zone).
  // One that already has a length keeps it; one without gets the default slot.
  const landingSlot = (id: string, date: string, y: number): PlacedSlot => {
    const length = id ? plan?.lengthOf?.(id) ?? null : null;
    return (length && moveSpan(windowOf(date), { startMinutes: 0, endMinutes: length }, minutesAt(y), true)) || slotAt(windowOf(date), minutesAt(y));
  };
  const zone: TaskDropZone = {
    over: (_x, y, at, id, title) => {
      const date = dayOfElement(at);
      if (!plan || !date) { setPreview(null); setOverDay(null); return null; }
      // Narrow: no hours to land on, the day lights up. Otherwise the task is drawn where it would land.
      if (narrow) { setPreview(null); setOverDay(date); return landingText(date, today, null); }
      const slot = landingSlot(id, date, y);
      setPreview({ date, slot, title });
      return landingText(date, today, slot);
    },
    drawsLanding: !narrow,
    leave: () => { setPreview(null); setOverDay(null); },
    drop: (id, _x, y, at) => {
      const date = dayOfElement(at);
      setPreview(null);
      setOverDay(null);
      if (!plan || !date) return;
      void plan.onDropTask(id, date, narrow ? null : landingSlot(id, date, y));
    },
  };

  // A held finger draws a stretch on a phone (mouse: a tap).
  const drawDay = useRef<string | null>(null);
  const pressedOnBlock = useRef(false);
  const press = useLongPressDraw<HTMLDivElement>({
    enabled: !!plan && !narrow,
    ignore: BLOCK_SELECTOR,
    onChange: (range: DrawnRange | null) => {
      const date = drawDay.current;
      setPreview(range && date ? { date, slot: slotDrawn(windowOf(date), minutesAt(range.startY), minutesAt(range.endY)) } : null);
    },
    onDone: (range) => { const date = drawDay.current; if (date) plan?.onSlot(date, slotDrawn(windowOf(date), minutesAt(range.startY), minutesAt(range.endY))); },
  });
  const tap = (event: React.MouseEvent) => {
    const target = event.target as Element;
    const date = dayOfElement(target);
    // A press on a block let go elsewhere is clicked on what holds both, here the column: still not a tap on the hour.
    if (!plan || narrow || !date || pressedOnBlock.current || target.closest(BLOCK_SELECTOR)) return;
    plan.onSlot(date, slotAt(windowOf(date), minutesAt(event.clientY)));
  };

  const slotBlock = (slot: PlacedSlot, className: string, label: string, ref?: Ref<HTMLDivElement>, title?: string) => (
    <div ref={ref} className={classNames("day-block-slot", className)} style={{ "--top": `${px(slot.startMinutes)}px`, "--h": `${Math.max(px(slot.endMinutes - slot.startMinutes) - 2, MIN_BLOCK_PX)}px` } as CSSProperties} aria-hidden="true">
      {title && <span className="day-block-slot-title">{title}</span>}
      <span className="day-block-time">{label}</span>
    </div>
  );

  // A task with no time, in a day's 「這天要做」 list: carried onto an hour to plan it.
  const untimedRow = (item: DayItem, date: string) => {
    const id = blockKey(item);
    const movable = !!plan && !!id && isOpenTask(item) && taskRefById(item.ref!.id, taskRefs)?.task.writable === true;
    return (
      <li key={id ?? item.title} className={classNames("tg-todo", item.done && "is-done")} {...(movable && id ? taskDragSource(id, item.title) : {})}>
        {onToggle && item.kind === "task" && item.ref && (
          <Pressable type="button" className="day-block-check" role="checkbox" aria-checked={item.done === true}
            aria-label={item.done ? t("Reopen {title}", { title: item.title }) : t("Mark {title} done", { title: item.title })} onClick={() => onToggle(item)}>
            {item.done && <Check size={12} aria-hidden="true" />}
          </Pressable>
        )}
        <Pressable type="button" className="tg-todo-open" disabled={!item.ref} onClick={() => onOpen(item)} aria-label={date === today ? undefined : `${itemTitle(item, t)}`}>
          {itemTitle(item, t)}
        </Pressable>
      </li>
    );
  };

  const openCount = (items: readonly DayItem[]) => items.filter(isOpenTask).length;
  const anyUntimed = columns.some((c) => c.untimed.length > 0);
  // Several days head their columns with the date; one day has a bar only for what it has to hold.
  // The bar is two rows: the dates (and a narrow week's counts), then what a day holds above its hours.
  // They stick together, except on a phone turned sideways, where only the dates do (day.css).
  const holdsAbove = !narrow && columns.some((c) => c.untimed.length + c.allDay.length + c.due.length > 0);
  const showsDates = days.length > 1;

  return (
    <div ref={(el) => { scroller.current = el; holdSurface(el); }} className={classNames("tg phone-page-fade", narrow && "is-narrow", days.length === 1 && "is-one")}
      style={{ "--days": days.length } as CSSProperties} data-testid="day-timeline"
      onPointerDown={(event) => { if (!(event.target as Element).closest(BLOCK_SELECTOR)) blocks.deselect(); }}>
      <p className="day-live" role="status" aria-live="polite">{said}</p>
      {(showsDates || holdsAbove) && (
        <div className="tg-head">
          {showsDates && (
            <div className="tg-row tg-head-dates">
              <div className="tg-gutter" />
              {columns.map((column) => (
                <div key={column.date} className={classNames("tg-day", column.date === today && "is-today")}>
                  {days.length > 1 && (
                    <Pressable type="button" className="tg-day-name" disabled={!onPickDay} onClick={() => onPickDay?.(column.date)}
                      aria-label={t("{date}, open the day", { date: landingText(column.date, today, null) })}>
                      <span className="tg-day-weekday">{weekdayText(column.date)}</span>
                      <span className="tg-day-num">{dayNumber(column.date)}</span>
                    </Pressable>
                  )}
                  {narrow && (
                    <span className="tg-counts">
                      {openCount(column.untimed) + column.placed.filter((p) => isOpenTask(p.item)).length > 0 && <span>{t("To do {n}", { n: openCount(column.untimed) + column.placed.filter((p) => isOpenTask(p.item)).length })}</span>}
                      {openCount(column.due) > 0 && <span>{t("Due {n}", { n: openCount(column.due) })}</span>}
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}
          {holdsAbove && (
            <div className="tg-row tg-head-holds">
              <div className="tg-gutter" />
              {columns.map((column) => (
                <div key={column.date} className={classNames("tg-day", column.date === today && "is-today")}>
                  <AllDayStrip events={column.allDay} onOpen={onOpenExternal ?? (() => {})} />
                  {column.due.length > 0 && (
                    <ul className="tg-due-list" aria-label={t("Due on {date}", { date: landingText(column.date, today, null) })}>
                      {column.due.map((item) => (
                        <li key={blockKey(item) ?? item.title}>
                          <Pressable type="button" className={classNames("tg-due-item", item.done && "is-done")} disabled={!item.ref} onClick={() => onOpen(item)}
                            title={itemTitle(item, t)}>
                            {days.length > 1
                              ? <CalendarClock className="tg-due-mark" size={12} role="img" aria-label={t("Due")} />
                              : <span className="tg-due-mark">{t("Due")}</span>}
                            <span className="tg-due-title">{itemTitle(item, t)}</span>
                          </Pressable>
                        </li>
                      ))}
                    </ul>
                  )}
                  {column.untimed.length > 0 && (
                    <Pressable type="button" className="tg-todo-count" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
                      {t("To do this day {n}", { n: openCount(column.untimed) })}
                    </Pressable>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      {!narrow && expanded && anyUntimed && (
        <div className="tg-row tg-todos">
          <div className="tg-gutter" />
          {columns.map((column) => (
            <ul key={column.date} className="tg-todo-list" aria-label={t("To do on {date}", { date: landingText(column.date, today, null) })}>
              {column.untimed.map((item) => untimedRow(item, column.date))}
            </ul>
          ))}
        </div>
      )}

      <div ref={(el) => { body.current = el; press.ref.current = el; }} className={classNames("tg-row tg-body", plan && !narrow && "is-plannable")}
        style={{ "--h": `${px(lengthMinutes)}px` } as CSSProperties} data-testid="day-timeline-body"
        {...press.handlers}
        onPointerDown={(event) => {
          drawDay.current = dayOfElement(event.target as Element);
          pressedOnBlock.current = !!(event.target as Element).closest(BLOCK_SELECTOR);
          press.handlers.onPointerDown(event);
        }}
        onClick={tap}
        {...(plan ? taskDropHandlers(zone) : {})}>
        <div className="tg-gutter tg-hours" aria-hidden="true">
          {hours.map((h) => (
            <span key={h} className="tg-hour-label" style={{ "--top": `${px(h * 60)}px` } as CSSProperties}>
              {!(nowInGutter && Math.abs(nowMinutes - h * 60) <= HOUR_LABEL_CLEARANCE_MINUTES) && (narrow ? Number(hourLabel(h).split(":")[0]) : hourLabel(h))}
            </span>
          ))}
          {nowInGutter && <span className="tg-now-label" style={{ "--top": `${px(nowMinutes)}px` } as CSSProperties}>{clockLabel(new Date(nowMs).toISOString())}</span>}
        </div>
        {hours.map((h) => <div key={h} className="day-hour" style={{ "--top": `${px(h * 60)}px` } as CSSProperties} />)}
        {columns.map((column) => {
          const { date, window, placed, timedExternal } = column;
          const yOf = (minutes: number) => px(minutes);
          const colNow = (nowMs - window.startMs) / 60_000;
          const showNow = date === today && colNow >= 0 && colNow <= lengthMinutes;
          return (
            <div key={date} data-grid-day={date} ref={(el) => registerTaskDropZone(el, zone)}
              className={classNames("tg-col", date === today && "is-today", overDay === date && "is-over")}>
              {underlay && <div className="tg-underlay">{underlay(date, yOf)}</div>}
              <div ref={measureLane} className={classNames("day-lanes", !narrow && timedExternal.length > 0 && "has-ext")}>
                {!narrow && timedExternal.length > 0 && <ExternalBlocks events={timedExternal} window={window} hourPx={HOUR_PX} onOpen={onOpenExternal ?? (() => {})} />}
                {narrow ? stackOverlaps(placed).map((stack) => {
                  const item = stack.first.item;
                  const more = stack.all.length - 1;
                  return (
                    <Pressable key={`${item.kind}-${blockKey(item) ?? stack.topMinutes}`} type="button"
                      className={classNames("tg-stack", `day-block--${item.kind}`, item.past ? "is-past" : "is-coming", item.done && "is-done")}
                      style={{ "--top": `${px(stack.topMinutes)}px`, "--h": `${Math.max(px(stack.heightMinutes) - 2, MIN_BLOCK_PX)}px` } as CSSProperties}
                      aria-label={more > 0 ? t("{title} and {n} more", { title: itemTitle(item, t), n: more }) : `${itemTimeText(item)} ${itemTitle(item, t)}`}
                      onClick={() => (more > 0 ? setStackOpen(stack.all.map((p) => p.item)) : onOpen(item))}>
                      <span className="tg-stack-title">{itemTitle(item, t)}</span>
                      {more > 0 && <span className="tg-stack-more">+{more}</span>}
                    </Pressable>
                  );
                }) : placed.map(({ item, topMinutes, heightMinutes, lane, lanes }, index) => {
                  const id = blockKey(item);
                  // Only an open, timed task the reader may write moves; a done task's time is a record,
                  // a focus record is what happened, and neither shows a way to be dragged.
                  const span = itemSpan(window, item);
                  const fixed = !!plan?.canMove && !plan.canMove(item);
                  const movable = !fixed && !!plan?.onMoveBlock && !!span && !!id && isOpenTask(item) && taskRefById(item.ref!.id, taskRefs)?.task.writable === true;
                  const live = movable && blocks.gesture?.id === id ? blocks.gesture : null;
                  // Carried to another day's column: drawn there (below), not here.
                  if (live && live.date !== date) return null;
                  return (
                    <GridBlock key={id ? `${item.kind}-${id}` : `${item.kind}-${index}-${item.at}`} item={item} date={date} today={today}
                      top={live ? live.slot.startMinutes : topMinutes}
                      height={live ? (live.slot.until ? live.slot.endMinutes - live.slot.startMinutes : heightMinutes) : heightMinutes}
                      lane={lane} lanes={lanes} live={live?.slot ?? null} focusButton={days.length === 1}
                      movable={movable && !!span ? { span, blocks } : null} fixed={fixed} onOpen={onOpen} onToggle={onToggle} />
                  );
                })}
                {/* A block carried over from another day's column. */}
                {!narrow && blocks.gesture && blocks.gesture.date === date && !placed.some((p) => blockKey(p.item) === blocks.gesture!.id) && (() => {
                  const from = columns.find((c) => c.placed.some((p) => blockKey(p.item) === blocks.gesture!.id));
                  const carried = from?.placed.find((p) => blockKey(p.item) === blocks.gesture!.id);
                  if (!carried) return null;
                  const slot = blocks.gesture.slot;
                  return (
                    <GridBlock item={carried.item} date={date} today={today} top={slot.startMinutes}
                      height={slot.until ? slot.endMinutes - slot.startMinutes : carried.heightMinutes} lane={0} lanes={1} live={slot} focusButton={false} movable={null} onOpen={onOpen} />
                  );
                })()}
                {draft?.date === date && slotBlock(draft.slot, "day-block-slot--draft", formatLineTime(draft.slot.time, draft.slot.until), draftRef)}
                {preview?.date === date && (preview.title !== undefined
                  ? slotBlock(preview.slot, "day-block-slot--landing", formatLineTime(preview.slot.time, preview.slot.until), undefined, preview.title)
                  : slotBlock(preview.slot, "day-block-slot--preview", landingText(date, today, preview.slot)))}
                {showNow && (
                  <div className="day-now" role="separator" aria-label={t("Now")} style={{ "--top": `${px(colNow)}px` } as CSSProperties} />
                )}
              </div>
            </div>
          );
        })}
      </div>

      {stackOpen && (
        <Sheet label={t("At this time")} onClose={() => setStackOpen(null)}>
          <ul className="tg-stack-list">
            {stackOpen.map((item, index) => (
              <li key={blockKey(item) ?? index}>
                <Pressable type="button" className="tg-stack-row" disabled={!item.ref} onClick={() => { setStackOpen(null); onOpen(item); }}>
                  <span className="day-block-time">{itemTimeText(item)}</span>
                  <span className="tg-stack-row-title">{itemTitle(item, t)}</span>
                </Pressable>
              </li>
            ))}
          </ul>
        </Sheet>
      )}
    </div>
  );
}

type BlockProps = {
  item: DayItem;
  date: string;
  today: string;
  top: number;
  height: number;
  lane: number;
  lanes: number;
  /** Where the block is being dragged to, or null. */
  live: PlacedSlot | null;
  /** The timer button (one day: there is room for it). */
  focusButton: boolean;
  movable: { span: NonNullable<ReturnType<typeof itemSpan>>; blocks: ReturnType<typeof useBlockDrag> } | null;
  fixed?: boolean;
  onOpen: (item: DayItem) => void;
  onToggle?: (item: DayItem) => void;
};

/** One thing with a time: a task is a white card with an outline and a box to tick; a focus record a soft solid. */
function GridBlock({ item, date, today, top, height, lane, lanes, live, focusButton, movable, fixed, onOpen, onToggle }: BlockProps) {
  const t = useT();
  const id = blockKey(item);
  const blocks = movable?.blocks;
  // Shorter than the drawn minimum: one compact line, the full text on hover / long press.
  const compact = height < MIN_BLOCK_MINUTES * 1.5;
  const title = itemTitle(item, t);
  const topPx = `${px(top)}px`;
  const heightPx = `${Math.max(px(height) - 2, MIN_BLOCK_PX)}px`;
  const hasFocus = focusButton && isOpenTask(item) && !!item.ref;
  // Three or more side by side: on a phone only the title fits (day.css).
  const crowded = lanes > 2;
  const check = !!onToggle && item.kind === "task" && !!item.ref;
  // While dragged, the card says where it would land (「12/10 14:00–15:00」).
  const timeText = live ? `${landingText(date, today, null)} ${formatLineTime(live.time, live.until)}` : itemTimeText(item);
  return (
    <Fragment>
      <Pressable
        type="button"
        className={classNames("day-block", `day-block--${item.kind}`, item.past ? "is-past" : "is-coming", item.live && "is-live", compact && "is-compact",
          hasFocus && "has-focus", crowded && "is-crowded", check && "has-check", item.done && "is-done", movable && "is-movable", fixed && "is-fixed", live && "is-dragging", movable && blocks!.selectedId === id && "is-selected")}
        title={`${timeText} ${title}`.trim()}
        style={{ "--top": topPx, "--h": heightPx, "--lane": lane, "--lanes": lanes } as CSSProperties}
        disabled={fixed || !item.ref} onClick={() => onOpen(item)}
        {...(movable && id ? {
          ...blocks!.reveal(id),
          onPointerDown: blocks!.press(id, date, movable.span, false),
          onKeyDown: blocks!.keyDown(id, date, movable.span),
          onContextMenu: (event: React.MouseEvent) => { if ((event.nativeEvent as PointerEvent).pointerType !== "mouse") event.preventDefault(); },
          "aria-keyshortcuts": "Alt+ArrowUp Alt+ArrowDown Alt+Shift+ArrowUp Alt+Shift+ArrowDown",
          "aria-description": t("Alt + ↑ ↓ moves it by 30 minutes; Alt + Shift + ↑ ↓ changes its length"),
        } : {})}>
        <span className="day-block-time">{timeText}</span>
        <span className="day-block-title">{title}</span>
        {item.detail && !compact && height >= 60 && <span className="day-block-detail">{item.detail}</span>}
      </Pressable>
      {check && (
        <Pressable type="button" className="day-block-check" role="checkbox" aria-checked={item.done === true} style={{ "--top": topPx, "--h": heightPx, "--lane": lane, "--lanes": lanes } as CSSProperties}
          aria-label={item.done ? t("Reopen {title}", { title: item.title }) : t("Mark {title} done", { title: item.title })}
          onClick={() => onToggle!(item)}>
          {item.done && <Check size={12} aria-hidden="true" />}
        </Pressable>
      )}
      {movable && id && (
        <div className={classNames("day-block-grip", blocks!.revealed(id) && "is-shown", blocks!.selectedId === id && "is-selected")} data-testid="day-block-grip"
          style={{ "--top": topPx, "--h": heightPx, "--lane": lane, "--lanes": lanes } as CSSProperties} aria-hidden="true" {...blocks!.reveal(id)} onPointerDown={blocks!.press(id, date, movable.span, true)} />
      )}
      {hasFocus && (
        <Button variant="icon" size="sm" className={classNames("day-block-focus", crowded && "is-crowded")} aria-label={t("Start focus on {title}", { title: item.title })}
          style={{ "--top": topPx, "--h": heightPx, "--lane": lane, "--lanes": lanes } as CSSProperties} onClick={() => requestFocus(item.ref!.id)}><Timer size={16} aria-hidden="true" /></Button>
      )}
    </Fragment>
  );
}
