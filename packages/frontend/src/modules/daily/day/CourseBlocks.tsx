// A day's classes on the time grid (業主 2026-12-13): each course note's weekly slots that meet that day (slotsOnDay,
// @onden/markdown — the reading the note's own 「每週二 10:10–12:00」 line uses), drawn as solid blocks under the
// tasks in the grid's underlay. A class is a fixed time, not a task: it is never dragged; a tap opens the course note.
// Its colour is the note's own (`_color`) or a fixed one picked from the card colours by the note's id (`tone`).

import { useMemo, type CSSProperties, type ReactNode } from "react";
import { SCHEDULE_ATTR, slotsOnDay } from "@onden/markdown/note-schedule";
import { Pressable } from "../../../components/ui";
import { useAllNodes } from "../../../lib/appStore";
import { CARD_COLORS } from "../../../lib/cardColors";
import { clockInstant, dayWindow } from "../../../lib/dayWindow";
import { useT } from "../../../lib/i18n";
import { displayTitle } from "../../../lib/noteLabel";
import { MIN_BLOCK_PX } from "./timeGridLayout";

const TONES = CARD_COLORS.flatMap((c) => (c.value ? [c.value] : []));

/** Minutes after the day window's start of `time` on `date`, or null when it is not on that window. */
function minutesOn(date: string, time: string, startMs: number): number | null {
  const at = clockInstant(date, time);
  return at ? (Date.parse(at) - startMs) / 60_000 : null;
}

/** The course notes (those with weekly slots) and, for a day, the underlay that draws their classes; `any`: there are some. */
export function useCourseBlocks(onOpenNode: (id: string) => void): { any: boolean; underlay: (date: string, y: (minutes: number) => number) => ReactNode } {
  const t = useT();
  const nodes = useAllNodes();
  const courses = useMemo(() => nodes.filter((n) => !!n.attrs?.[SCHEDULE_ATTR.schedule]), [nodes]);
  const titles = useMemo(() => new Map(courses.map((n) => [n.id, displayTitle(n.title)])), [courses]);
  const underlay = (date: string, y: (minutes: number) => number) => {
    const { startMs } = dayWindow(date);
    return slotsOnDay(courses, date).map((slot) => {
      const start = minutesOn(date, slot.start, startMs);
      const end = minutesOn(date, slot.end, startMs);
      if (start === null || end === null || end <= start || start < 0) return null;
      const title = slot.label ?? titles.get(slot.noteId) ?? "";
      const color = slot.color ?? TONES[slot.tone % TONES.length]!;
      return (
        <Pressable key={`${slot.noteId}:${slot.slotId}:${slot.start}`} type="button" className="tg-course"
          style={{ "--top": `${y(start)}px`, "--h": `${Math.max(y(end) - y(start) - 2, MIN_BLOCK_PX)}px`, "--course": color } as CSSProperties}
          aria-label={t("Class {title}, {start}–{end}", { title, start: slot.start, end: slot.end })} onClick={() => onOpenNode(slot.noteId)}>
          <span className="tg-course-time">{slot.start}–{slot.end}</span>
          <span className="tg-course-title">{title}</span>
        </Pressable>
      );
    });
  };
  return { any: courses.length > 0, underlay };
}
