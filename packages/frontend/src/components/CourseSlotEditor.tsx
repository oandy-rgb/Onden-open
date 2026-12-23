// Edit a note's weekly time slots (CourseSlotLine opens it): one row per slot — the weekday, the start, the end — 「新增時段」
// for another, a delete on each row. Saved as one write of SCHEDULE_ATTR.schedule made from the value it opened with, so the
// server merges it slot by slot into what another device saved meanwhile (backend attributeWrites; @onden/markdown
// mergeNoteSchedule). It closes only when the write is confirmed (the server's answer or the offline queue holding it); a
// refused write keeps the rows as typed (the data layer has said why). Day overrides are kept as they are: no editor yet.
import { useState, type FormEvent } from "react";
import { Trash2 } from "lucide-react";
import { newBlockId } from "@onden/markdown";
import {
  SCHEDULE_ATTR, SCHEDULE_MAX_SLOTS, decodeNoteSchedule, encodeNoteSchedule, type ScheduleSlot, type ScheduleWeekday,
} from "@onden/markdown/note-schedule";
import type { ContentNode } from "../lib/api";
import { propertyWriter } from "../lib/data";
import { useT } from "../lib/i18n";
import { WEEKDAY_WORDS, inWeekOrder, slotPhrase } from "../lib/courseSlots";
import { Button, Modal, Pressable, Select, TimeField } from "./ui";
import "./CourseSlots.css";

const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;

/** A row being edited: times may be unset ("") until chosen. */
type Row = { id: string; weekday: ScheduleWeekday; start: string; end: string; from?: string; until?: string };

/** Why a row cannot be saved yet, in words; null when it can. */
function rowProblem(row: Row, t: ReturnType<typeof useT>): string | null {
  if (!row.start || !row.end) return t("Choose when it starts and ends.");
  if (row.end <= row.start) return t("It has to end after it starts.");
  return null;
}

export default function CourseSlotEditor({ node, onClose }: { node: ContentNode; onClose: () => void }) {
  const t = useT();
  const [opened] = useState(() => node.attrs?.[SCHEDULE_ATTR.schedule] ?? null);
  const [rows, setRows] = useState<Row[]>(() => inWeekOrder(decodeNoteSchedule(opened)?.slots ?? []));
  const [busy, setBusy] = useState(false);
  const [tried, setTried] = useState(false);
  const problems = rows.map((row) => rowProblem(row, t));
  const blocked = problems.some((p) => p !== null);

  const change = (id: string, patch: Partial<Row>) => setRows((all) => all.map((row) => row.id === id ? { ...row, ...patch } : row));
  const add = () => setRows((all) => {
    // A new row starts where the last one did, a day later: the next class of the week is usually like it.
    const last = all[all.length - 1];
    const weekday = (last ? (last.weekday % 7) + 1 : 1) as ScheduleWeekday;
    return [...all, { id: newBlockId(), weekday, start: last?.start ?? "", end: last?.end ?? "" }];
  });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (busy || blocked) return;
    setBusy(true);
    const before = decodeNoteSchedule(opened);
    const slots: ScheduleSlot[] = rows.map(({ id, weekday, start, end, from, until }) => ({
      id, weekday, start, end, ...(from ? { from } : {}), ...(until ? { until } : {}),
    }));
    try {
      // Deleting the last slot is still a merged write of an empty list, never a remove: a remove carries no base, so it
      // would drop a slot another device added meanwhile. Nothing opened and nothing added is no write at all.
      if (opened !== null || slots.length > 0) {
        await propertyWriter.set(node.id, SCHEDULE_ATTR.schedule, encodeNoteSchedule({ slots, overrides: before?.overrides ?? [] }), { base: opened });
      }
      onClose();
    } catch {
      setBusy(false); // reported by the writer; the rows stay as typed
    }
  };

  return (
    <Modal label={t("Class times")} className="confirm-dialog-backdrop" busy={busy} onClose={onClose}>
      <form className="confirm-dialog ui-surface--modal course-slot-editor" data-testid="course-slot-editor" onSubmit={(e) => void submit(e)}>
        <h3 className="confirm-dialog-title">{t("Class times")}</h3>
        <p className="confirm-dialog-message">{t("The times this repeats every week. Changes apply to every week.")}</p>
        {rows.length === 0 && <p className="confirm-dialog-message">{t("No class times yet.")}</p>}
        <ul className="course-slot-rows">
          {rows.map((row, n) => (
            <li key={row.id} className="course-slot-row" aria-label={row.start && row.end && !problems[n] ? slotPhrase(row as ScheduleSlot, t) : t("New class time")}>
              <Select aria-label={t("Day of the week")} value={row.weekday} disabled={busy}
                onChange={(e) => change(row.id, { weekday: Number(e.target.value) as ScheduleWeekday })}>
                {WEEKDAYS.map((d) => <option key={d} value={d}>{t(WEEKDAY_WORDS[d])}</option>)}
              </Select>
              <TimeField label={t("Starts at")} hourLabel={t("Hour")} minuteLabel={t("Minute")} value={row.start}
                onChange={(start) => change(row.id, { start })} />
              <span aria-hidden>–</span>
              <TimeField label={t("Ends at")} hourLabel={t("Hour")} minuteLabel={t("Minute")} value={row.end}
                onChange={(end) => change(row.id, { end })} />
              <Pressable className="course-slot-remove" aria-label={t("Remove this class time")} title={t("Remove this class time")} disabled={busy}
                onClick={() => setRows((all) => all.filter((r) => r.id !== row.id))}>
                <Trash2 size={16} aria-hidden />
              </Pressable>
              {tried && problems[n] && <p className="course-slot-problem" role="alert">{problems[n]}</p>}
            </li>
          ))}
        </ul>
        {rows.length < SCHEDULE_MAX_SLOTS && (
          <Button variant="ghost" size="sm" onClick={add} disabled={busy} data-testid="course-slot-new">{t("Add a class time")}</Button>
        )}
        <div className="confirm-dialog-actions">
          <Button variant="secondary" type="button" onClick={onClose} disabled={busy}>{t("Cancel")}</Button>
          <Button variant="primary" type="submit" disabled={busy}>{busy ? t("Saving…") : t("Save")}</Button>
        </div>
      </form>
    </Modal>
  );
}
