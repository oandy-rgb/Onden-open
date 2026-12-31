// A preference kept per key (a space, a note): one dated entry for each, merged entry by entry. Two devices changing
// different keys both keep theirs; for one key the later change wins. Something taken back stays as a dated mark for a month,
// otherwise the merge would bring the other device's older copy of it back.

import { SPACE_PREF_MAX } from "@onden/markdown/contract";

export type DatedMarks<E extends { at: number }> = Record<string, E>;

const MARK_MS = 30 * 24 * 3600 * 1000;
/** A time further ahead than this is a clock that runs fast (or a damaged value): it counts as now, so one device can never win for good. */
const CLOCK_SLACK_MS = 5 * 60 * 1000;

export function createDatedMarks<E extends { at: number }>(spec: {
  isKey: (key: string) => boolean;
  /** The most entries kept (default: SPACE_PREF_MAX, the server's bound for a per-space preference). */
  max?: number;
  /** The entry a stored object holds (its time already checked), or null when it is not one. */
  read: (raw: Record<string, unknown>, at: number) => E | null;
  /** The entry only says something was taken back. */
  forgotten: (entry: E) => boolean;
  /** Orders two entries of the same time, so merging answers the same whichever device saves first. */
  tie: (entry: E) => string;
}) {
  const fixed = (entry: E, now: number): E => (entry.at > now + CLOCK_SLACK_MS ? { ...entry, at: now } : entry);

  /** Old marks go, and past `max` the oldest entries do. */
  const compact = (marks: DatedMarks<E>, now: number): DatedMarks<E> => {
    const kept = Object.entries(marks).filter(([, e]) => !spec.forgotten(e) || now - e.at < MARK_MS);
    kept.sort(([ka, a], [kb, b]) => b.at - a.at || (ka < kb ? -1 : ka > kb ? 1 : 0));
    return Object.fromEntries(kept.filter((_, i) => i < (spec.max ?? SPACE_PREF_MAX)));
  };

  return {
    parse(value: unknown): DatedMarks<E> | null {
      if (!value || typeof value !== "object" || Array.isArray(value)) return null;
      const now = Date.now();
      const out: DatedMarks<E> = {};
      for (const [key, raw] of Object.entries(value)) {
        const at = (raw as { at?: unknown } | null)?.at;
        if (!spec.isKey(key) || typeof at !== "number" || !Number.isSafeInteger(at) || at <= 0) continue;
        const entry = spec.read(raw as Record<string, unknown>, at);
        if (entry) out[key] = fixed(entry, now);
      }
      return out;
    },
    merge(theirs: DatedMarks<E> | null, mine: DatedMarks<E>): DatedMarks<E> {
      const merged: DatedMarks<E> = { ...theirs };
      const now = Date.now();
      for (const [key, entry] of Object.entries(mine)) {
        const next = fixed(entry, now);
        const other = merged[key];
        if (!other || next.at > other.at || (next.at === other.at && spec.tie(next) >= spec.tie(other))) merged[key] = next;
      }
      return compact(merged, now);
    },
    /** `marks` with this key's entry replaced by `entry`, dated later than what it replaces even if the clock stood still. */
    put(marks: DatedMarks<E> | null, key: string, entry: Omit<E, "at">, now = Date.now()): DatedMarks<E> {
      const at = Math.max(now, (marks?.[key]?.at ?? 0) + 1);
      return compact({ ...marks, [key]: { ...entry, at } as E }, now);
    },
  };
}
