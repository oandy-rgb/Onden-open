// The days one note changed, above the note: picking a day shows how the note looked at its end.
import { useEffect, useRef } from "react";
import type { ChangedDay } from "../../lib/history";
import { useT } from "../../lib/i18n";
import { nearDayLabel } from "../../lib/timeLabels";
import { observeSize } from "../../lib/observeSize";
import { Pressable } from "../ui";

type Props = {
  /** Oldest first. */
  days: ChangedDay[];
  /** The day of the version on screen. */
  current: string | undefined;
  today: string;
  disabled: boolean;
  onPick: (day: ChangedDay) => void;
};

export default function NoteDayStrip({ days, current, today, disabled, onPick }: Props) {
  const t = useT();
  const list = useRef<HTMLOListElement>(null);
  // A long history scrolls: keep the shown day in view. Also when the strip gets its size: in the dialog
  // this effect runs before the dialog is shown, when there is nothing to scroll yet.
  useEffect(() => {
    const show = () => list.current?.querySelector('[aria-current="date"]')?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    show();
    return observeSize(list.current, show);
  }, [current, days.length]);
  return (
    <ol className="nh-days" ref={list} aria-label={t("Days this note changed")}>
      {days.map((d) => (
        <li key={d.day}>
          <Pressable className="nh-day" aria-current={d.day === current ? "date" : undefined} disabled={disabled} onClick={() => onPick(d)}>
            {d.day === today ? t("Today") : nearDayLabel(d.day, today)}
          </Pressable>
        </li>
      ))}
    </ol>
  );
}
