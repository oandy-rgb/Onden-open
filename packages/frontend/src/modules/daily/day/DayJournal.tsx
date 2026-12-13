// The Tasks calendar's 日記 panel (業主 2026-12-13: the Journal page is gone from the navigation; its day lives here):
// the day being looked at, as the Journal page drew it — 去年今天, the day's note in full (read-only: a tap opens it
// to write in; with none, 「寫點什麼…」 starts it through dayNotes.openDay), what happened that day and who mentions
// it. No line to the Tasks page: this is it. The day is the calendar's (DayPane), one day for the grid and the words.

import { Button } from "../../../components/ui";
import { useT } from "../../../lib/i18n";
import { dayIdLabel } from "../../../lib/timeLabels";
import { useWriteDay } from "../useWriteDay";
import DayNoteBody from "./DayNoteBody";
import DayBelow from "./DaySections";
import LastYearCard from "./LastYearCard";
import { useDayNote } from "./useDayNote";
import "../JournalScreen.css";

type Props = {
  date: string; today: string; tasksOn: boolean; onOpenNode: (id: string) => void;
  /** The date as a heading; false where the day's ‹ › row above already says it (a phone's 日記 tab). */
  dateHeading?: boolean;
};

export default function DayJournal({ date, today, tasksOn, onOpenNode, dateHeading = true }: Props) {
  const t = useT();
  const { nodes, day, captures, byDate } = useDayNote(date);
  const { writeDay, starting } = useWriteDay((d) => byDate.get(d), onOpenNode);
  return (
    <section className="cal-journal" data-date={date} aria-label={t("Journal of {date}", { date: dayIdLabel(date, "long") })}>
      {dateHeading && <h3 className="cal-journal-date">{dayIdLabel(date, "long")}{date === today && <span className="cal-nav-today"> · {t("Today")}</span>}</h3>}
      <LastYearCard date={date} onOpenNode={onOpenNode} />
      <div className="day-page-note">
        <DayNoteBody day={day} nodes={nodes} onOpenNode={onOpenNode} empty={(
          <Button variant="ghost" className="journal-placeholder" disabled={starting}
            onClick={() => (day ? onOpenNode(day.id) : void writeDay(date))}>{t("Write something…")}</Button>
        )} />
      </div>
      <DayBelow date={date} today={today} day={day} captures={captures} nodes={nodes} tasksOn={tasksOn} onOpenNode={onOpenNode} />
    </section>
  );
}
