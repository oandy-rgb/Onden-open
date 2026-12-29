// The running focus's clock in plain words: 「剩 12:30」. The rest of what the focus screens say is
// focusReportText.ts, apart so that the boot JS holds only the clock.

import { t } from "../i18n";
import { focusElapsedMs, focusRemainingMs, formatFocusClock } from "./focusClock";

/** The running clock: 「剩 12:30」, 「已過 12:30」 for no timer, 「時間到」 once over. */
export function focusClockText(startedAt: string, minutes: number, nowMs: number): string {
  const left = focusRemainingMs(startedAt, minutes, nowMs);
  if (left === null) return t("{time} so far", { time: formatFocusClock(focusElapsedMs(startedAt, nowMs)) });
  return left > 0 ? t("{time} left", { time: formatFocusClock(left, "up") }) : t("Time is up");
}
