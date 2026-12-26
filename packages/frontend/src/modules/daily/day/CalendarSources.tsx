// The 日程 calendar's left column under the month (業主 2026-12-13, Google Calendar's 「我的日曆／其他日曆」): what is
// drawn, ticked on and off. 我的 — tasks, classes (a course note's weekly slots), focus records, the tasks due; 空間 —
// each space the reader is in (two or more); 訂閱的行事曆 — each subscribed calendar in its colour, with ＋ to
// Settings where they are added. A phone shows the same ticks in a bottom sheet (DayPane). Only what is drawn changes (lib/tasks/calendarFilter); nothing is written.

import type { CSSProperties } from "react";
import { Plus } from "lucide-react";
import { Button, Pressable } from "../../../components/ui";
import { useT } from "../../../lib/i18n";
import { openSettings } from "../../../lib/settingsRequest";
import { isShown, setShown, useCalendarFilter, type CalendarFilter, type CalendarKind } from "../../../lib/tasks";

type Row = { id: string; label: string; color?: string };

const KIND_LABELS: Record<CalendarKind, string> = { task: "Tasks", course: "Classes", focus: "Focus records", due: "Due" };

type Props = {
  /** The kinds there is something of here (no 上課 row when no note has class times). */
  kinds: readonly CalendarKind[];
  /** The reader's spaces (empty with fewer than two: nothing to choose). */
  spaces: readonly { id: string; name: string }[];
  /** Subscribed calendars; null: the feature is off (no group at all). */
  calendars: readonly { id: string; name: string; color: string }[] | null;
  /** Called before going to Settings, so whatever floats over the page can close. */
  onLeave?: () => void;
};

export default function CalendarSources({ kinds, spaces, calendars, onLeave }: Props) {
  const t = useT();
  const filter = useCalendarFilter();
  return (
    <div className="cal-sources">
      <CheckGroup title={t("Mine")} list="kinds" filter={filter} rows={kinds.map((kind) => ({ id: kind, label: t(KIND_LABELS[kind]) }))} />
      {spaces.length >= 2 && <CheckGroup title={t("Spaces")} list="spaces" filter={filter} rows={spaces.map((sp) => ({ id: sp.id, label: sp.name }))} />}
      {calendars && (
        <CheckGroup title={t("Subscribed calendars")} list="calendars" filter={filter}
          rows={calendars.map((cal) => ({ id: cal.id, label: cal.name, color: cal.color }))}
          add={<Button variant="icon" size="sm" className="cal-sources-add" onClick={() => { onLeave?.(); openSettings("modules"); }} aria-label={t("Add a calendar")} title={t("Add a calendar")}><Plus size={16} aria-hidden="true" /></Button>} />
      )}
    </div>
  );
}

function CheckGroup({ title, list, filter, rows, add }: { title: string; list: keyof CalendarFilter; filter: CalendarFilter; rows: readonly Row[]; add?: React.ReactNode }) {
  if (rows.length === 0 && !add) return null;
  return (
    <section className="cal-sources-group" aria-label={title}>
      <h3 className="cal-sources-title">{title}{add}</h3>
      <ul className="cal-sources-list">
        {rows.map((row) => {
          const on = isShown(filter, list, row.id);
          return (
            <li key={row.id}>
              <Pressable type="button" role="checkbox" aria-checked={on} className="cal-source" data-source={`${list}:${row.id}`}
                style={row.color ? ({ "--source-color": row.color } as CSSProperties) : undefined}
                onClick={() => setShown(list, row.id, !on)}>
                <span className="cal-source-box" aria-hidden="true" />
                <span className="cal-source-label">{row.label}</span>
              </Pressable>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
