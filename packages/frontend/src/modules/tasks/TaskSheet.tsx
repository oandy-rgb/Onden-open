// The sheet of one task (a bottom sheet on a phone, a dialog on a computer): a circle that finishes it, its
// title, ⋯ and ✕; where it was written; 時間 (every time it is planned for); then 截止 and 提醒. Picking or
// adding a time opens 「安排時間」: the next layer on a phone, a second column on a computer. What is done to the
// task as a whole (先擱著, 不做了, 刪除…) is in ⋯. Every choice is one write through `actions.change`.

import { useDismiss } from "../../hooks/useEscapeKey";
import { Suspense, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Ellipsis } from "lucide-react";
import { Button, DatePicker, Menu, MenuItem, Pressable, Sheet, SheetHeader, TextField, SearchField, TimeField, usePopover } from "../../components/ui";
import type { PlannedSpan } from "@onden/markdown/task-spans";
import { addToast } from "../../lib/appStore";
import { ArrangeTime } from "../dayParts";
import { ChoiceRow as Row } from "./ChoiceRow";
import { Pill, RepeatRow } from "./RepeatRow";
import { TaskTimes } from "./TaskTimes";
import { requestFocus } from "../../lib/focus";
import { useT } from "../../lib/i18n";
import { classNames } from "../../lib/utils";
import { addDays, dateTimeId } from "../../lib/localDate";
import {
  canAddSpan, describeDay, isOpen, sheetSpans, spanChanges, spansAfterShelving, thisFriday, undoSpanChanges, whenChanges,
  type TaskChanges, type TaskItem, type WhenChoice,
} from "../../lib/tasks";
import { dayLabel } from "./taskLabels";
import "./tasks.css";
import { isEnterKey } from "../../lib/keys";
import { useFieldDraft } from "../../hooks/useFieldDraft";

export type NoteChoice = { id: string; title: string };

export type TaskActions = {
  /** Resolves once the screen shows the change. */
  change: (task: TaskItem, changes: TaskChanges) => unknown;
  complete: (task: TaskItem) => void;
  /** `blockRef`: the `^id` of the task's line, to open the note scrolled to it. */
  openNote: (noteId: string, blockRef?: string | null) => void;
  /** Open the task's own node in the editor (a standalone task's content). */
  openBody: (taskId: string) => void;
  remove: (task: TaskItem) => void;
  /** 不做了: cancelled (a note with no box: taken off its day); the page tells it with an Undo. */
  drop: (task: TaskItem) => void;
  /** Absent until the data layer can move a task into / out of a note. */
  place?: (task: TaskItem, noteId: string) => void;
  unplace?: (task: TaskItem) => void;
};

type Props = {
  task: TaskItem;
  today: string;
  notes: readonly NoteChoice[];
  actions: TaskActions;
  onClose: () => void;
};

type RowId = "deadline" | "remind";

export default function TaskSheet({ task, today, notes, actions, onClose }: Props) {
  const t = useT();
  const [pickingDate, setPickingDate] = useState<null | "deadline" | "remind">(null);
  // Back and Esc fold the open month away first, then close the sheet.
  useDismiss(() => setPickingDate(null), pickingDate !== null);
  const [openRow, setOpenRow] = useState<RowId | null>(null);
  const [placing, setPlacing] = useState(false);
  const [noteQuery, setNoteQuery] = useState("");
  // 「安排時間」: the day whose hours are shown and the time being edited; null: not open.
  const [arranging, setArranging] = useState<{ date: string; spanId: string | null } | null>(null);
  useDismiss(() => setArranging(null), arranging !== null);
  const [menuOpen, setMenuOpen] = useState(false);
  const menu = usePopover<HTMLButtonElement>({ open: menuOpen, onClose: () => setMenuOpen(false), placement: "bottom-end" });

  const spans = sheetSpans(task);
  const change = (changes: TaskChanges) => actions.change(task, changes);
  const row = (id: RowId) => ({ open: openRow === id, unset: t("Not set"), onToggle: () => { setPickingDate(null); setOpenRow(openRow === id ? null : id); } });
  // A ready-made choice is the whole answer: it writes and the row closes. Editors (a date, a clock) keep it open.
  const choose = (changes: TaskChanges) => { setPickingDate(null); setOpenRow(null); change(changes); };
  const plan = (choice: WhenChoice) => change(whenChanges(choice, today));
  const setSpans = (next: PlannedSpan[]) => {
    if (next.length < spans.length) addToast(t("Time removed"), "success", { label: t("Undo"), onClick: () => { void change(undoSpanChanges(task, next)); } });
    return change(spanChanges(task, next));
  };
  // Shelving takes every time still ahead off the task, so it gets the same 復原 as a deleted time.
  const shelve = () => {
    setArranging(null);
    if (spans.length > 0) {
      const left = spansAfterShelving(task);
      addToast(t("Shelved"), "success", { label: t("Undo"), onClick: () => { void change({ ...undoSpanChanges(task, left), someday: false, evening: task.evening }); } });
    }
    void plan({ kind: "someday" });
  };
  // The title typed so far, saved on Enter / leaving the box, and also when the sheet closes or the page is hidden
  // with it unsaved. It goes to the task it was typed on (the `change` of that render).
  const title = useFieldDraft<typeof change>({
    target: change, targetKey: task.id, committed: task.title,
    commit: (changeTask, text, { base }) => { const next = text.trim(); if (next && next !== base) changeTask({ title: next }); },
  });
  const commitTitle = () => {
    // An emptied title goes back to the task's own.
    if (!title.text.trim()) title.discard();
    else void title.flush();
  };

  const deadline = task.deadline;
  const deadlinePreset = !deadline ? "none"
    : deadline === today ? "today"
    : deadline === addDays(today, 1) ? "tomorrow"
    : deadline === thisFriday(today) ? "friday" : "date";
  // 「那天早上」 needs a day to mean: the task's, or its deadline's.
  const taskDay = task.whenDate ?? deadline;
  const reminderDay = taskDay ?? today;
  const remindPreset = !task.remindAt ? "none" : task.remindAt === `${reminderDay}T09:00` ? "morning" : "time";
  // Only a wall-clock reminder ("2026-10-30T09:00") has a day and a time to show here; an instant
  // (quick add stores one, with a zone) is another clock's reading and shows as the pill's text only.
  const wallClock = task.remindAt && !/(?:Z|[+-]\d{2}:?\d{2})$/.test(task.remindAt) ? task.remindAt : null;
  const remindDay = wallClock?.split("T")[0] ?? null;
  const remindTime = wallClock?.slice(11, 16) || "09:00";
  const matches = useMemo(() => {
    const q = noteQuery.trim().toLowerCase();
    return notes.filter((n) => !q || n.title.toLowerCase().includes(q)).slice(0, 8);
  }, [notes, noteQuery]);

  const fromNote = task.noteId !== null;
  const dateText = (date: string | null) => (date ? dayLabel(describeDay(date, today), t) : "");
  // "Tomorrow 09:00": an instant (quick add stores one, with a zone) is read in the workspace's zone, never as the raw stamp.
  const remindLabel = (at: string) => {
    const instant = /(?:Z|[+-]\d{2}:?\d{2})$/.test(at);
    if (instant && Number.isNaN(new Date(at).getTime())) return t("Pick a time…");
    const [day = "", clock = ""] = (instant ? dateTimeId(new Date(at)) : at.replace("T", " ")).split(" ");
    return `${dateText(day)} ${/\d{2}:\d{2}/.exec(clock)?.[0] ?? ""}`.trim();
  };

  const closeMenu = (run: () => void) => () => { run(); onClose(); };
  // 「今晚」 and the shelf change the task's one day; a task planned more than once is arranged time by time.
  const oneDay = !task.spans;
  const moreMenu = (
    <>
      <Button ref={menu.anchor} variant="ghost" aria-haspopup="menu" aria-expanded={menuOpen} aria-label={t("More")} title={t("More")}
        onClick={() => setMenuOpen((open) => !open)}><Ellipsis size={20} aria-hidden="true" /></Button>
      {menuOpen && (
        <Menu popover={menu} label={t("More")}>
          {task.status !== "done" && <MenuItem onSelect={closeMenu(() => requestFocus(task.id))}>{t("Start focus")}</MenuItem>}
          {isOpen(task.status) && oneDay && !task.evening && <MenuItem onSelect={() => { void plan({ kind: "evening" }); }}>{t("Do tonight")}</MenuItem>}
          {isOpen(task.status) && (task.someday
            ? <MenuItem onSelect={() => { void plan({ kind: "anytime" }); }}>{t("Back from the shelf")}</MenuItem>
            : <MenuItem onSelect={shelve}>{t("Shelve for now")}</MenuItem>)}
          {fromNote
            ? actions.unplace && <MenuItem onSelect={closeMenu(() => actions.unplace!(task))}>{t("Take out of note")}</MenuItem>
            : (
              <>
                {actions.place && <MenuItem onSelect={() => { setArranging(null); setPlacing(true); }}>{t("Put in a note…")}</MenuItem>}
                <MenuItem onSelect={closeMenu(() => actions.openBody(task.id))}>{t("Write details")}</MenuItem>
              </>
            )}
          {isOpen(task.status) && <MenuItem onSelect={closeMenu(() => actions.drop(task))}>{t("Won't do")}</MenuItem>}
          <MenuItem danger onSelect={closeMenu(() => actions.remove(task))}>{t("Delete task")}</MenuItem>
        </Menu>
      )}
    </>
  );

  const arrange = arranging && (
    <Suspense fallback={null}>
      <ArrangeTime taskId={task.id} spans={spans} date={arranging.date} selected={arranging.spanId} today={today} canAdd={canAddSpan(task)}
        onShow={(date, spanId) => setArranging({ date, spanId })} onChange={setSpans}>
        <RepeatRow task={task} change={change} />
      </ArrangeTime>
    </Suspense>
  );

  const main = (
    <div className="tk-sheet-main">
      <SheetHeader className="tk-sheet-head" onClose={onClose} actions={moreMenu} title={
        <span className="tk-sheet-top">
          {/* The circle finishes the task; the header's ✕ only closes the sheet. Two different things, two different names. */}
          <Pressable type="button" className="tk-box" aria-label={t("Mark as done")} title={t("Mark as done")} onClick={() => { actions.complete(task); onClose(); }}>
            <span className="tk-box-mark" aria-hidden />
          </Pressable>
          <TextField
            className="tk-sheet-title"
            value={title.text}
            aria-label={t("Task title")}
            onChange={(e) => title.edit(e.target.value)}
            onBlur={commitTitle}
            onKeyDown={(e) => { if (isEnterKey(e)) { e.preventDefault(); commitTitle(); e.currentTarget.blur(); } }}
          />
        </span>
      } />
      {fromNote && (
        <Pressable type="button" className="tk-sheet-from" onClick={() => { onClose(); actions.openNote(task.noteId!, task.blockRef); }}>
          {t("From {title}", { title: task.noteTitle || t("Untitled") })}<ChevronRight size={16} aria-hidden />
        </Pressable>
      )}
      {task.someday && <p className="tk-sheet-source">{t("Shelved")}</p>}

      <TaskTimes task={task} spans={spans} today={today} selected={arranging?.spanId ?? null} canAdd={canAddSpan(task)}
        onDay={(day) => { void plan({ kind: day }); }}
        onArrange={(span) => setArranging({ date: span?.date ?? today, spanId: span?.id ?? null })} />

      <div className="tk-sheet-rows">
        <Row label={t("Deadline")} value={deadline ? dateText(deadline) : null} {...row("deadline")}>
          <div className="tk-pills">
          <Pill on={deadlinePreset === "today"} onClick={() => choose({ deadline: today })}>{t("Today")}</Pill>
          <Pill on={deadlinePreset === "tomorrow"} onClick={() => choose({ deadline: addDays(today, 1) })}>{t("Tomorrow")}</Pill>
          <Pill on={deadlinePreset === "friday"} onClick={() => choose({ deadline: thisFriday(today) })}>{dateText(thisFriday(today))}</Pill>
          <Pill on={deadlinePreset === "date" || pickingDate === "deadline"} onClick={() => setPickingDate(pickingDate === "deadline" ? null : "deadline")}>
            {deadlinePreset === "date" ? dateText(deadline) : t("Pick a date…")}
          </Pill>
          {deadline && <Pill on={false} onClick={() => choose({ deadline: null })}>{t("Clear")}</Pill>}
          </div>
          {pickingDate === "deadline" && (
            <DatePicker inline today={today} label={t("Deadline date")} value={deadline}
              onChange={(date) => { if (date) change({ deadline: date }); }} />
          )}
        </Row>
        <Row label={t("Reminder")} value={task.remindAt ? remindLabel(task.remindAt) : null} {...row("remind")}>
          <div className="tk-pills">
          {(taskDay || remindPreset === "morning") && <Pill on={remindPreset === "morning"} onClick={() => choose({ remind_at: `${reminderDay}T09:00` })}>{t("That morning, 9:00")}</Pill>}
          <Pill on={remindPreset === "time" || pickingDate === "remind"} onClick={() => setPickingDate(pickingDate === "remind" ? null : "remind")}>
            {remindPreset === "time" ? remindLabel(task.remindAt!) : t("Pick a time…")}
          </Pill>
          {task.remindAt && <Pill on={false} onClick={() => choose({ remind_at: null })}>{t("Clear")}</Pill>}
          </div>
        {pickingDate === "remind" && (
          <>
            <DatePicker inline today={today} label={t("Reminder day")} value={remindDay ?? null}
              onChange={(date) => { if (date) change({ remind_at: `${date}T${remindTime}` }); }} />
            <TimeField className="tk-sheet-input" hourLabel={t("Hour")} minuteLabel={t("Minute")} label={t("Reminder clock time")} value={remindTime}
              onChange={(v) => { if (v) change({ remind_at: `${remindDay ?? reminderDay}T${v}` }); }} />
          </>
        )}
        </Row>
      </div>
      {placing && actions.place && (
        <div className="tk-sheet-notes">
          <SearchField label={t("Search notes…")} value={noteQuery} onValueChange={setNoteQuery} />
          <ul>
            {matches.map((n) => (
              <li key={n.id}><Pressable type="button" onClick={() => { actions.place!(task, n.id); onClose(); }}>{n.title || t("Untitled")}</Pressable></li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );

  // On a narrow card 「安排時間」 is the next layer, with this back to the task; on a wide one it sits beside it (tasks.css).
  const back = <Button variant="icon" aria-label={t("Back")} onClick={() => setArranging(null)}><ChevronLeft size={20} aria-hidden="true" /></Button>;

  return (
    <Sheet label={t("Edit {title}", { title: task.title })} className="tk-sheet-layer" onClose={onClose}
      cardClassName={classNames("tk-sheet", arranging && "tk-sheet--split")} initialFocus="dialog">
      <div className="tk-sheet-columns">
        {main}
        {arrange && (
          <div className="tk-sheet-side">
            <div className="tk-sheet-layer-head">{back}<h2 className="ui-sheet-header__title">{t("Plan times")}</h2></div>
            {arrange}
          </div>
        )}
      </div>
    </Sheet>
  );
}
