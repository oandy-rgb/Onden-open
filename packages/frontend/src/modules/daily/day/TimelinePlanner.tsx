// The time grid you can plan on. Planning a time is changing the first words of
// a task's line in its note (`- [ ] 14:00–14:30 title`), so this only picks a
// slot — a tap on an empty stretch, a held-and-drawn stretch on a phone, or a
// task carried onto an hour — and asks for what goes there: the tasks module's
// quick-add (a new task, said in words, with the slot's length and clock to
// adjust) or an existing task it lists. The writes are createQuickTask (new),
// scheduleTaskAt (an existing task onto an hour, with 復原) and planTaskOn /
// moveTaskToDay (onto a day only: a narrow column).
// With the tasks module off it is the plain grid.

import { Suspense, useState, type ComponentProps } from "react";
import { useWorkspaceTasksRead } from "../../../lib/data";
import { Popover, Sheet, usePopover } from "../../../components/ui";
import { useT } from "../../../lib/i18n";
import { QuickAddPanel } from "../../taskParts";
import TimeGrid, { type GridDraft } from "./TimeGrid";
import { scheduleTaskAt } from "./dayTaskWrites";
import { taskOfBlock } from "./dayItemText";
import { blockTimes } from "../../../lib/taskShown";
import { putTaskOnDay } from "./moveTaskToDay";
import type { PlacedSlot } from "./timelineSlots";

/** "14:30" → 870. */
const clockMinutes = (clock: string) => { const [h, m] = clock.split(":").map(Number); return (h ?? 0) * 60 + (m ?? 0); };

type Props = Omit<ComponentProps<typeof TimeGrid>, "plan" | "draft" | "draftRef"> & {
  enabled: boolean;
  /** A phone layout: the slot's input is a bottom sheet instead of a popover. */
  phone: boolean;
};

export default function TimelinePlanner({ enabled, phone, ...grid }: Props) {
  const t = useT();
  const tasks = useWorkspaceTasksRead().value;
  const [draft, setDraft] = useState<GridDraft | null>(null);
  const close = () => setDraft(null);
  const popover = usePopover<HTMLDivElement>({ open: !!draft && !phone, onClose: close, placement: "bottom-start" });

  const dropTask = (id: string, date: string, slot: PlacedSlot | null) => {
    const task = tasks.find((row) => row.id === taskOfBlock(id).id);
    // A done task is not moved: its time is a record of when it was.
    if (!task || task.status === "done") return;
    return slot ? scheduleTaskAt(id, date, slot) : putTaskOnDay(id, date);
  };
  // A task with a start and an end (「22:00–23:00」) keeps its length when carried to another hour.
  const lengthOf = (id: string) => {
    const { id: taskId, span } = taskOfBlock(id);
    const task = tasks.find((row) => row.id === taskId);
    const times = task && blockTimes(task, span);
    const length = times?.time && times.until ? clockMinutes(times.until) - clockMinutes(times.time) : 0;
    return length > 0 ? length : null;
  };

  // The slot's content is the tasks module's quick-add (one way to say a task, here and in the ＋ menu);
  // it is given the slot and the one write that is the grid's own: planning an existing task.
  const form = draft && (
    <div className="day-plan">
      <Suspense fallback={null}>
        <QuickAddPanel key={`${draft.date}:${draft.slot.startMinutes}`} slot={{ date: draft.date, time: draft.slot.time, until: draft.slot.until }}
          onSchedule={(id, day, times) => scheduleTaskAt(id, day, times)} onDone={close} onClose={close} />
      </Suspense>
    </div>
  );

  return (
    <>
      <TimeGrid {...grid} draft={draft} draftRef={popover.anchor}
        plan={enabled ? { onSlot: (date, slot) => setDraft({ date, slot }), onDropTask: dropTask, lengthOf, onMoveBlock: (id, date, slot) => scheduleTaskAt(id, date, slot) } : undefined} />
      {draft && !phone && <Popover popover={popover} label={t("Plan a time")} className="day-plan-popover">{form}</Popover>}
      {draft && phone && <Sheet label={t("Plan a time")} onClose={close}>{form}</Sheet>}
    </>
  );
}
