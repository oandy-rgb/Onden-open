// A note's weekly time slots in the grey line under its title (NoteMetaLine): 「每週二 10:10–12:00」, and while one of
// them is on, 「開今天的課堂筆記」. A note made into a course is a folder note (it holds the course's notes), so a folder
// note with no slots offers 「＋ 上課時間」 to someone who may edit it; a note with slots shows them to everyone who reads
// it, and the slots open their editor (CourseSlotEditor, loaded when opened). Never drawn on a timeline here: the day's
// meetings for a calendar come from slotsOnDay (@onden/markdown), the same reading.
//
// The class note is found by its mark (SCHEDULE_ATTR.classNote = course, slot and day), never by its title: renamed or
// moved, the same button still opens it, and a second press on the same day never makes another.
import { Suspense, useRef, useState } from "react";
import { CalendarClock, NotebookPen, Plus } from "lucide-react";
import { SCHEDULE_ATTR, classNoteKey, decodeNoteSchedule } from "@onden/markdown/note-schedule";
import type { ContentNode } from "../lib/api";
import { addToast, useHoldsNotes, useNoteIdMarked } from "../lib/appStore";
import { noteWriter, writeErrors } from "../lib/data";
import { writeInEditor } from "../lib/editorCaretStore";
import { useT } from "../lib/i18n";
import { lazyWithReload } from "../lib/lazyWithReload";
import { nowDateTimeId } from "../lib/localDate";
import { classNoteTitle, inWeekOrder, meetingNow, slotPhrase } from "../lib/courseSlots";
import { randomUUID } from "../lib/uuid";
import { useNowMs } from "../hooks/useNowMs";
import { Pressable } from "./ui";
import "./CourseSlots.css";

const CourseSlotEditor = lazyWithReload(() => import("./CourseSlotEditor"), { floats: true });

export default function CourseSlotLine({ node, canEdit, onOpenNote }: {
  node: ContentNode;
  canEdit: boolean;
  /** Open the day's class note once it exists. */
  onOpenNote?: (id: string) => void;
}) {
  const t = useT();
  const schedule = decodeNoteSchedule(node.attrs?.[SCHEDULE_ATTR.schedule]);
  const holdsNotes = useHoldsNotes(node.id);
  // The calendar day and the wall clock in the workspace's zone (a class is on a calendar day, whatever hour the day starts).
  const nowMs = useNowMs();
  const [day = "", clock = ""] = nowDateTimeId(new Date(nowMs)).split("T");
  const meeting = schedule ? meetingNow(node, day, clock.split(":", 2).join(":")) : null;
  const key = meeting ? classNoteKey(node.id, meeting.slotId, day) : null;
  const classNoteId = useNoteIdMarked(SCHEDULE_ATTR.classNote, key);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  // One id per (slot, day) attempt: a retry after a lost answer sends the same create, and the server keeps one.
  const attempt = useRef<{ key: string; id: string } | null>(null);

  if (!schedule && !(canEdit && holdsNotes)) return null;

  function writeIn(id: string) {
    onOpenNote?.(id);
    if (canEdit) writeInEditor(id);
  }

  async function openClassNote() {
    if (!key || busy) return;
    if (classNoteId) { writeIn(classNoteId); return; }
    if (attempt.current?.key !== key) attempt.current = { key, id: randomUUID() };
    const id = attempt.current.id;
    setBusy(true);
    try {
      await noteWriter.create({
        id, title: classNoteTitle(day, t), markdown: "", parent_id: node.id,
        attributes: [{ key: SCHEDULE_ATTR.classNote, value: key }], existingNoteIsFine: true,
      });
      writeIn(id);
    } catch (e) {
      writeErrors.report(e, addToast); // already reported by the writer: ignored there
    } finally {
      setBusy(false);
    }
  }

  const phrase = schedule && schedule.slots.length > 0 ? inWeekOrder(schedule.slots).map((slot) => slotPhrase(slot, t)).join(t(", ")) : null;
  return (
    <>
      {phrase ? (
        canEdit ? (
          <Pressable className="course-slot-line" onClick={() => setEditing(true)} title={t("Change the class times")} data-testid="course-slot-line">
            <CalendarClock size={12} aria-hidden />{phrase}
          </Pressable>
        ) : (
          <span className="course-slot-line" data-testid="course-slot-line"><CalendarClock size={12} aria-hidden />{phrase}</span>
        )
      ) : canEdit ? (
        <Pressable className="course-slot-line course-slot-add" onClick={() => setEditing(true)} data-testid="course-slot-add">
          <Plus size={12} aria-hidden />{t("Class times")}
        </Pressable>
      ) : null}
      {key && (canEdit || classNoteId) && (
        <Pressable className="course-slot-today" onClick={() => void openClassNote()} disabled={busy} data-testid="course-slot-today">
          <NotebookPen size={12} aria-hidden />{t("Open today's class notes")}
        </Pressable>
      )}
      {editing && (
        <Suspense fallback={null}>
          <CourseSlotEditor node={node} onClose={() => setEditing(false)} />
        </Suspense>
      )}
    </>
  );
}
