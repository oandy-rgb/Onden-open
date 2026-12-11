// The time grid's arithmetic that is not drawing (TimeGrid): how tall an hour is, which minute a
// point is on, how a column too narrow for lanes stacks overlapping blocks, and what a carried task
// would become, in words. Pure; minutes are counted from the day's window start, as on the timeline.

import { nearDayLabel } from "../../../lib/timeLabels";
import type { PlacedSlot } from "./timelineSlots";

/** Pixels per hour: the same in every column and every view, so a gap is always an empty stretch. */
export const HOUR_PX = 48;
export const px = (minutes: number) => (minutes * HOUR_PX) / 60;
/** The minute at `offsetPx` below the top of the hours (the inverse of `px`). */
export const minutesAtOffset = (offsetPx: number) => (offsetPx * 60) / HOUR_PX;
/** A block is never drawn shorter than this (day.css), so overlaps are decided on it too. */
export const MIN_BLOCK_PX = 22;
export const MIN_BLOCK_MINUTES = (MIN_BLOCK_PX * 60) / HOUR_PX;

/** Where a carried task would land, as the card beside the pointer says it: 「12/10 14:00」 on an
 *  hour, 「12/10」 on a day (a narrow column, a month cell). */
export function landingText(date: string, today: string, slot: Pick<PlacedSlot, "time"> | null): string {
  const day = nearDayLabel(date, today);
  return slot ? `${day} ${slot.time}` : day;
}

type Span = { topMinutes: number; heightMinutes: number };

/** Blocks that overlap, drawn as one: the first of them (where it starts, down to where the last one ends),
 *  the rest counted (「+2」) and listed when it is opened. */
type StackedBlock<T> = { first: T; all: T[]; topMinutes: number; heightMinutes: number };

/** For a column too narrow for lanes side by side (a phone held upright, a week): every run of items that
 *  overlap — as drawn, at least `minMinutes` tall — becomes one block. Sorted by start. */
export function stackOverlaps<T extends Span>(placed: readonly T[], minMinutes = MIN_BLOCK_MINUTES): StackedBlock<T>[] {
  const sorted = [...placed].sort((a, b) => a.topMinutes - b.topMinutes);
  const stacks: StackedBlock<T>[] = [];
  let end = -Infinity;
  for (const item of sorted) {
    const bottom = item.topMinutes + Math.max(item.heightMinutes, minMinutes);
    const last = stacks[stacks.length - 1];
    if (last && item.topMinutes < end) {
      last.all.push(item);
      end = Math.max(end, bottom);
      last.heightMinutes = end - last.topMinutes;
    } else {
      stacks.push({ first: item, all: [item], topMinutes: item.topMinutes, heightMinutes: bottom - item.topMinutes });
      end = bottom;
    }
  }
  return stacks;
}
