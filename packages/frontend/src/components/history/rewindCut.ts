// The day History looks back to (「那天的樣子」): `at`, the instant sent to the server, is the end of `day`.
import { t } from "../../lib/i18n";
import { dateLabel, timeLabel } from "../../lib/timeLabels";

export type Cut = { at: string; day: string };

/** How a day looked when it ended (the present, for a day that is not over). `endAt` is the
 *  server's end of that day (FeedDay.end_at, in the zone and day start it cut the days with). */
export function cutForDayEnd(day: string, endAt: string, now: Date = new Date()): Cut {
  const end = new Date(endAt);
  return { at: (end.getTime() > now.getTime() ? now : end).toISOString(), day };
}

/** "10/23" from a YYYY-MM-DD workspace day. */
export const monthDayOf = (date: string): string => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;

/** "10/23 結束時". */
export const cutWhen = (cut: Cut): string => t("the end of {date}", { date: monthDayOf(cut.day) });
/** "10/23 下午06:00" for a moment. */
export const whenLabel = (iso: string): string => `${dateLabel(iso, "monthDay")} ${timeLabel(iso)}`;
