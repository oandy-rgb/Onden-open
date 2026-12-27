// The move records of several edits in a row as if they were one (docs/architecture/proposals/blocks-moves-conflicts-2026-12-24.md §4.3): the blocks that
// stand in the last text as they stood in the first, and were dragged on the way. PURE.
import type { BodyEditOp } from "../../spine/bodyEditOps.js";
import type { BlockMoveRecord } from "../../spine/bodyEditMoves.js";
import type { Drag } from "./records.js";

type RecordedEdit = { ops: readonly BodyEditOp[]; moves: readonly BlockMoveRecord[] | null; by: Drag["by"] };

/** Characters [from, from + len) of the first text, untouched since and at `at` now. */
type Held = { from: number; len: number; at: number };

/** `held`, in the order of `at`, cut at [start, end) of the text it is of: what lies before it, in it and after it. */
function cut(held: readonly Held[], start: number, end: number): { inside: Held[]; outside: Held[] } {
  const inside: Held[] = [], outside: Held[] = [];
  const part = (h: Held, a: number, b: number) => (b > a ? [{ from: h.from + a - h.at, len: b - a, at: a }] : []);
  for (const h of held) {
    const stop = h.at + h.len;
    outside.push(...part(h, h.at, Math.min(stop, start)), ...part(h, Math.max(h.at, end), stop));
    inside.push(...part(h, Math.max(h.at, start), Math.min(stop, end)));
  }
  return { inside, outside };
}

/** What is untouched after one more edit. A dragged block is deleted in one place and typed in another by `ops`; its record says that it is the same. */
function after(held: readonly Held[], { ops, moves }: Pick<RecordedEdit, "ops" | "moves">): Held[] {
  let still = [...held];
  const out: Held[] = [];
  for (const m of moves ?? []) {
    const { inside, outside } = cut(still, m.from, m.from + m.len);
    out.push(...inside.map((h) => ({ ...h, at: h.at - m.from + m.at })));
    still = outside;
  }
  let grown = 0, done = 0;
  for (const [pos, del, ins] of ops) {
    const { inside } = cut(still, done, pos);
    out.push(...inside.map((h) => ({ ...h, at: h.at + grown })));
    grown += ins.length - del;
    done = pos + del;
  }
  out.push(...cut(still, done, Infinity).inside.map((h) => ({ ...h, at: h.at + grown })));
  out.sort((a, b) => a.at - b.at);
  return out.reduce<Held[]>((joined, h) => {
    const last = joined.at(-1);
    if (last && last.at + last.len === h.at && last.from + last.len === h.from) last.len += h.len;
    else joined.push({ ...h });
    return joined;
  }, []);
}

/** The records of `edits`, each made on the text the one before it left, as one edit from the first text to the last would have them. A block that was
 *  written in, before or after it was dragged, has none; one dragged twice has the last. */
export function movesAcross(edits: readonly RecordedEdit[]): Drag[] {
  let held: Held[] = [{ from: 0, len: Number.MAX_SAFE_INTEGER, at: 0 }];
  const dragged = new Map<string, Drag>();
  for (const edit of edits) {
    for (const m of edit.moves ?? []) {
      const was = held.find((h) => h.at <= m.from && m.from + m.len <= h.at + h.len);
      if (!was) continue;
      const from = was.from + m.from - was.at;
      dragged.set(`${from}:${m.len}`, { ...m, from, by: edit.by });
    }
    held = after(held, edit);
  }
  return [...dragged.values()].flatMap((m) => {
    const now = held.find((h) => h.from <= m.from && m.from + m.len <= h.from + h.len);
    return now ? [{ ...m, at: now.at + m.from - now.from }] : [];
  });
}
