// The walk of Eg-walker (Gentle and Kleppmann) over edits already in causal order: before an edit is applied, the sequence is set back to what its
// writer saw (their ancestors applied, everything else "not yet inserted" or "not deleted"), so the edit's positions mean what they meant to them.
// The order of concurrent inserts is FugueMax's right origin with (origin, sequence, ordinal, character) ascending (docs/decisions/body-insert-order.md).
// The scan in `integrate` follows josephg/eg-walker-reference (BSD-2-Clause, its notice in packages/backend/notices/eg-walker-reference.txt), as the
// research prototype did (docs/research/eg-walker-bench); no file of it is copied here. An item is a run of characters; a later kind of item (a marker of no width, say) would be another kind of run,
// with its identity taken from the same place (proposal §6: kept possible, not built).
import type { BodyEditOp } from "../../spine/bodyEditOps.js";
import { NONE, NOT_YET, Sequence, UNFIT, type Cursor } from "./sequence.js";

export type Identity = { origin: string; seq: number; ordinal: number };
/** One edit in causal order: `parents` are positions of earlier steps (none: made on the base). */
export type Step = { identity: Identity; parents: readonly number[]; ops: readonly BodyEditOp[] };

/** Origins compare by code unit (they are lower case), then the numbers. */
export function compareIdentity(a: Identity, b: Identity): number {
  if (a.origin !== b.origin) return a.origin < b.origin ? -1 : 1;
  return a.seq - b.seq || a.ordinal - b.ordinal;
}

const isHigh = (code: number) => code >= 0xd800 && code <= 0xdbff;

/** What one step did, as ids of characters: enough to undo and redo it. */
type Span = [lv: number, length: number];
type Done = { inserted: Span[]; deleted: Span[] };

export function mergeInOrder(base: string, steps: readonly Step[]): string | typeof UNFIT {
  const sequence = new Sequence(base);
  const done: Done[] = [];
  // Every inserted character gets the next number (`lv`); `starts[i]` is step i's first, to find a character's writer again.
  const starts: number[] = [];
  let next = 0;
  let current: readonly number[] = [];

  const stepOf = (lv: number): number => {
    let lo = 0, hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid]! <= lv) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const isBefore = (a: number, b: number): boolean => (compareIdentity(steps[stepOf(a)]!.identity, steps[stepOf(b)]!.identity) || a - b) < 0;

  const shift = (step: number, by: -1 | 1) => {
    for (const spans of [done[step]!.inserted, done[step]!.deleted]) {
      for (const [lv, length] of spans) for (const run of sequence.covering(lv, length)) sequence.setState(run, run.state + by);
    }
  };

  const insert = (pos: number, text: string, record: Done) => {
    const cursor = sequence.seek(pos);
    const left = pos === 0 ? undefined : sequence.before(cursor);
    if (left && isHigh(left.text.charCodeAt(left.text.length - 1))) throw UNFIT;
    const originLeft = left ? left.lv + left.length - 1 : NONE;
    const originRight = sequence.firstKnownFrom(cursor)?.lv ?? NONE;
    integrate(sequence, next, originLeft, originRight, cursor, isBefore);
    sequence.insert(cursor, { lv: next, length: text.length, text, state: 0, deleted: false, originLeft, originRight });
    record.inserted.push([next, text.length]);
    next += text.length;
  };

  const remove = (pos: number, length: number, record: Done) => {
    for (let left = length; left > 0; ) {
      const cursor = sequence.seek(pos);
      if (pos > 0 && left === length) {
        const before = sequence.before(cursor)!;
        if (isHigh(before.text.charCodeAt(before.text.length - 1))) throw UNFIT;
      }
      let run = sequence.at(cursor);
      while (run && run.state !== 0) {
        cursor.index++;
        run = sequence.at(cursor);
      }
      if (!run) throw UNFIT;
      if (left < run.length) sequence.split(run, left);
      sequence.setState(run, 1);
      run.deleted = true;
      record.deleted.push([run.lv, run.length]);
      left -= run.length;
      if (left === 0 && isHigh(run.text.charCodeAt(run.text.length - 1))) throw UNFIT;
    }
  };

  try {
    steps.forEach((step, i) => {
      const { onlyFirst, onlySecond } = difference(steps, current, step.parents);
      for (const s of onlyFirst) shift(s, -1);
      for (const s of onlySecond) shift(s, 1);
      const record: Done = { inserted: [], deleted: [] };
      starts.push(next);
      // An edit's positions are all in its parent's text: what earlier entries added or removed moves the later ones.
      let offset = 0;
      for (const [pos, del, ins] of step.ops) {
        if (del > 0) remove(pos + offset, del, record);
        if (ins !== "") insert(pos + offset, ins, record);
        offset += ins.length - del;
      }
      done.push(record);
      current = [i];
    });
  } catch (error) {
    if (error === UNFIT) return UNFIT;
    throw error;
  }
  return sequence.text();
}

/** Where a new item goes among the concurrent items standing at its insertion point; moves `cursor` there. */
function integrate(sequence: Sequence, lv: number, originLeft: number, originRight: number, cursor: Cursor, isBefore: (a: number, b: number) => boolean): void {
  const first = sequence.at(cursor);
  if (!first || first.state !== NOT_YET) return;
  const left = sequence.order(originLeft, -Infinity);
  const right = sequence.order(originRight, Infinity);
  const scan: Cursor = { chunk: cursor.chunk, index: cursor.index };
  let skippingSubtree = false;
  for (let other = sequence.at(scan); other && other.state === NOT_YET; other = sequence.at(scan)) {
    const theirLeft = compareOrder(sequence.order(other.originLeft, -Infinity), left);
    if (theirLeft < 0) break;
    if (theirLeft === 0) {
      const theirRight = compareOrder(sequence.order(other.originRight, Infinity), right);
      if (theirRight === 0 && isBefore(lv, other.lv)) break;
      skippingSubtree = theirRight < 0;
    }
    scan.index++;
    if (!skippingSubtree) {
      cursor.chunk = scan.chunk;
      cursor.index = scan.index;
    }
  }
}

type Order = readonly [number, number, number];
const compareOrder = (a: Order, b: Order): number => (a[0] === b[0] ? a[1] - b[1] || a[2] - b[2] : a[0] - b[0]);

/** The steps that are ancestors (or members) of one version and not of the other; a version is a list of steps. */
function difference(steps: readonly Step[], first: readonly number[], second: readonly number[]): { onlyFirst: number[]; onlySecond: number[] } {
  const onlyFirst: number[] = [];
  const onlySecond: number[] = [];
  if (first.length === second.length && first.every((v, i) => v === second[i])) return { onlyFirst, onlySecond };
  const side = new Map<number, number>(); // 1: first, 2: second, 3: both
  const queue: number[] = []; // ascending, so the latest step is taken first (a step's ancestors all come before it)
  let oneSided = 0;
  const mark = (step: number, bits: number) => {
    const had = side.get(step);
    if (had === undefined) {
      let lo = 0, hi = queue.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (queue[mid]! < step) lo = mid + 1;
        else hi = mid;
      }
      queue.splice(lo, 0, step);
      if (bits !== 3) oneSided++;
    } else if (had !== 3 && (had | bits) === 3) oneSided--;
    side.set(step, (had ?? 0) | bits);
  };
  for (const s of first) mark(s, 1);
  for (const s of second) mark(s, 2);
  while (oneSided > 0) {
    const step = queue.pop()!;
    const bits = side.get(step)!;
    if (bits !== 3) {
      oneSided--;
      (bits === 1 ? onlyFirst : onlySecond).push(step);
    }
    for (const parent of steps[step]!.parents) mark(parent, bits);
  }
  return { onlyFirst, onlySecond };
}

