// The History page's way to pick a day: ‹ month › over ui/MonthGrid, the month the calendar page
// draws. Here a dot means that notes were edited that day. ‹ › only page through: the chosen day
// stays chosen (and stays in the list below) until another is pressed.
import { useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { addMonths } from "@onden/markdown";
import { useT } from "../../lib/i18n";
import { fetchActivity, type HistorySpace } from "../../lib/history";
import { addDays, monthId } from "../../lib/localDate";
import { monthLabel } from "../../lib/timeLabels";
import { Button, MonthGrid } from "../ui";
import { useLoad } from "./useLoad";

const monthParts = (date: string) => date.split("-").map(Number) as [number, number, number];
const monthOfDay = (date: string) => { const [year, month] = monthParts(date); return { year, month: month - 1 }; };

// A month grid draws at most 6 days of the month before and ends within 42 days of the 1st: asking
// for these days covers every cell without knowing how the grid lays them out.
const DOT_DAYS_BEFORE = 6;
const DOT_DAYS_FROM_FIRST = 42;

/** Which month shows, and which of its days had edits. */
export function useHistoryMonth(selected: string, space: HistorySpace) {
  // The day whose month shows after ‹ › (or the keyboard) paged away; else the chosen day's month.
  const [paged, setPaged] = useState<string | null>(null);
  const shown = paged ?? selected;
  const { year, month } = monthOfDay(shown);
  const until = addDays(`${monthId(year, month)}-01`, DOT_DAYS_FROM_FIRST - 1);
  const [activity, reload] = useLoad(() => fetchActivity(DOT_DAYS_BEFORE + DOT_DAYS_FROM_FIRST, until, space), [until, space]);
  const marked = new Set(activity.status === "ready" ? activity.value.filter((d) => d.you + d.agents > 0).map((d) => d.date) : []);
  return {
    shown,
    marked,
    activity,
    reload,
    /** Show the month `date` is in; null follows the chosen day again. */
    showMonth: setPaged,
  };
}

type Props = {
  selected: string;
  today: string;
  calendar: ReturnType<typeof useHistoryMonth>;
  onPick: (date: string) => void;
};

export default function WorkspaceHistoryMonth({ selected, today, calendar, onPick }: Props) {
  const t = useT();
  const { shown, marked, showMonth } = calendar;
  const { year, month } = monthOfDay(shown);
  const now = monthOfDay(today);
  const thisMonth = monthId(year, month) >= monthId(now.year, now.month);
  // A day that has not come yet has nothing to show, so paging stops at today.
  const step = (months: number) => {
    const next = addMonths(shown, months);
    showMonth(next > today ? today : next);
  };
  return (
    <div className="wh-month">
      <div className="ui-month-nav">
        <Button variant="icon" size="sm" className="wh-touch" onClick={() => step(-1)} aria-label={t("Previous month")}><ChevronLeft size={16} aria-hidden="true" /></Button>
        <span className="ui-month-title" aria-live="polite">{monthLabel(year, month)}</span>
        <Button variant="icon" size="sm" className="wh-touch" disabled={thisMonth} onClick={() => step(1)} aria-label={t("Next month")}><ChevronRight size={16} aria-hidden="true" /></Button>
      </div>
      <MonthGrid
        value={selected}
        today={today}
        show={shown}
        hideNav
        marked={marked}
        allowed={(date) => date <= today}
        onPick={(date) => { showMonth(null); onPick(date); }}
        // Not clamped: the grid has already moved there (PageDown can reach next month), and the title names what it draws.
        onMonthChange={showMonth}
      />
    </div>
  );
}
