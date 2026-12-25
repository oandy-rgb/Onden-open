// The link trail: the places a link was followed from (behind) and the places stepped back from (ahead).
//
// The browser's history decides where the app is; the trail only says which of its places are on which side. Each
// place therefore keeps the depth of the history entry it names, and an arrival moves every place the arrival passed,
// however many entries that was: one Back can pass several (the page of a removed note is skipped), so counting steps
// would leave the trail out of step with the history. A removed note needs no rule of its own here.

export interface TrailPlace<V> {
  /** null = the notes list. */
  id: string | null;
  tab: string;
  view: V;
  /** Depth of the history entry this place is on; null when there is no history to ask (no URL sync). */
  at: number | null;
}

/** Each side is a stack: the nearest place is last. */
export interface Trail<V> { back: TrailPlace<V>[]; forward: TrailPlace<V>[] }

export type TrailDirection = "back" | "forward";

const LIMIT = 50;

export const emptyTrail = <V>(): Trail<V> => ({ back: [], forward: [] });

/** A link was followed from `from`: it is behind now, and nothing is ahead. */
export const followFrom = <V>(trail: Trail<V>, from: TrailPlace<V>): Trail<V> => ({ back: [...trail.back.slice(1 - LIMIT), from], forward: [] });

/** A new page: nothing is ahead. The way back stays. */
export const endForward = <V>(trail: Trail<V>): Trail<V> => (trail.forward.length ? { back: trail.back, forward: [] } : trail);

/**
 * The app went `direction` from `here` to the history entry at depth `arrived` (null: a step taken in state alone,
 * which is one place). Every place passed crosses to the other side, behind `here`. `target` is the place of the entry
 * arrived at, null when the trail holds none for it. Null result: the step passed no place of the trail.
 */
export function crossTrail<V>(trail: Trail<V>, direction: TrailDirection, here: TrailPlace<V>, arrived: number | null):
  { trail: Trail<V>; target: TrailPlace<V> | null } | null {
  const back = direction === "back";
  const from = [...(back ? trail.back : trail.forward)];
  const to = [...(back ? trail.forward : trail.back), here];
  const passed = (p: TrailPlace<V>) => arrived !== null && p.at !== null && (back ? p.at >= arrived : p.at <= arrived);
  let target: TrailPlace<V> | null = null;
  const first = from.at(-1);
  if (!first) return null;
  if (arrived === null || first.at === null) target = from.pop()!;
  else {
    if (!passed(first)) return null;
    while (from.length && passed(from.at(-1)!)) {
      const place = from.pop()!;
      if (place.at === arrived) { target = place; break; }
      to.push(place);
    }
  }
  const kept = to.slice(-LIMIT);
  return { trail: back ? { back: from, forward: kept } : { back: kept, forward: from }, target };
}
