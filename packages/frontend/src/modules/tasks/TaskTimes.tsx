// The task sheet's 「時間」: one row a time (the past ones pale, today's day in the accent) and under them
// 「＋ 再排一段」, or 今天｜明天｜其他 while it has no day. A row or a button only says which time or day to arrange.

import { Plus } from "lucide-react";
import { formatLineTime } from "@onden/markdown";
import { spanPassed, type PlannedSpan } from "@onden/markdown/task-spans";
import { Pressable } from "../../components/ui";
import { useT } from "../../lib/i18n";
import { describeDay, type TaskItem } from "../../lib/tasks";
import { deviceSpanNow } from "../../lib/taskShown";
import { classNames } from "../../lib/utils";
import { Pill } from "./RepeatRow";
import { dayLabel } from "./taskLabels";

type Props = {
  task: TaskItem;
  spans: readonly PlannedSpan[];
  today: string;
  selected: string | null;
  canAdd: boolean;
  onDay: (day: "today" | "tomorrow") => void;
  /** Arrange this time, or (null) another one. */
  onArrange: (span: PlannedSpan | null) => void;
};

export function TaskTimes({ task, spans, today, selected, canAdd, onDay, onArrange }: Props) {
  const t = useT();
  const now = deviceSpanNow();
  // 「今晚」 is the task's own mark, not a clock time; it reads where the time would.
  const unset = task.evening && !task.spans ? t("Tonight") : t("No set time");
  const waiting = spans.length === 1 && !spans[0]!.date ? spans[0]! : null; // a clock time, and no day for it yet
  return (
    <section className="tk-times" aria-label={t("Time")}>
      <h3 className="tk-sheet-label">{t("Time")}</h3>
      {spans.length > 0 && (
        <ul className="tk-time-list">
          {spans.map((span) => (
            <li key={span.id}>
              <Pressable type="button" className={classNames("tk-time-row", spanPassed(span, now) && "is-past", selected === span.id && "is-selected")}
                aria-pressed={selected === span.id} onClick={() => onArrange(span)}>
                <span className={classNames("tk-time-day", span.date === today && "is-today")}>{span.date ? dayLabel(describeDay(span.date, today), t) : t("No date")}</span>
                <span className="tk-time-clock">{span.start ? formatLineTime(span.start, span.end ?? null) : unset}</span>
              </Pressable>
            </li>
          ))}
        </ul>
      )}
      {spans.length === 0 || waiting ? (
        <div className="tk-pills">
          <Pill on={false} onClick={() => onDay("today")}>{t("Today")}</Pill>
          <Pill on={false} onClick={() => onDay("tomorrow")}>{t("Tomorrow")}</Pill>
          <Pill on={false} onClick={() => onArrange(waiting)}>{t("Other")}</Pill>
        </div>
      ) : (
        <Pressable type="button" className="tk-time-add" disabled={!canAdd} onClick={() => onArrange(null)}>
          <Plus size={16} aria-hidden="true" /> {t("Plan another time")}
        </Pressable>
      )}
    </section>
  );
}
