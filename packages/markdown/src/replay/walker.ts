// The walk of Eg-walker (Gentle and Kleppmann) over edits already in causal order: before an edit is applied, the sequence is set back to what its
// writer saw (their ancestors applied, everything else "not yet inserted" or "not deleted"), so the edit's positions mean what they meant to them.
// The order of concurrent inserts is FugueMax's right origin with (origin, sequence, ordinal, character) ascending (docs/decisions/body-insert-order.md).
// The scan in `integrate` follows josephg/eg-walker-reference (BSD-2-Clause, its notice in packages/backend/notices/eg-walker-reference.txt), as the
// research prototype did (docs/research/eg-walker-bench); no file of it is copied here. An item is a run of characters; a later kind of item (a marker of no width, say) would be another kind of run,
// with its identity taken from the same place (proposal §6: kept possible, not built).
import { NONE, NOT_YET, Sequence, UNFIT, type Cursor, type TextRun } from "./sequence.js";

/** One edit: at `pos` (UTF-16 code units, in the text it is made on) remove `del` code units, then insert `ins`. An edit's entries are front to
 *  back and do not overlap (the backend's spine/bodyEditOps.ts has the same shape and the checks of it). */
export type EditOp = [pos: number, del: number, ins: string];

export type Identity = { origin: string; seq: number; ordinal: number };
/** One edit in causal order: `parents` are positions of earlier steps (none: made on the base). */
export type Step = { identity: Identity; parents: readonly number[]; ops: readonly EditOp[] };

/** Origins compare by code unit (they are lower case), then the numbers. */
export function compareIdentity(a: Identity, b: Identity): number {
  if (a.origin !== b.origin) return a.origin < b.origin ? -1 : 1;
  return a.seq - b.seq || a.ordinal - b.ordinal;
}

const isHigh = (code: number) => code >= 0xd800 && code <= 0xdbff;

/** What one step did, as ids of characters: enough to undo and redo it. */
type Span = [lv: number, length: number];
type Done = { inserted: Span[]; deleted: Span[] };

/** Thrown when an edit asks for more work than `limit` leaves. */
export const TOO_COSTLY = Symbol("too costly");

/** The walk, one edit at a time. After `add` has thrown (`UNFIT`, `TOO_COSTLY`) the walker is half changed: take it back with what `mark` gave,
 *  or drop it. */
export class Walker {
  private readonly sequence: Sequence;
  private readonly steps: Step[] = [];
  private readonly done: Done[] = [];
  // Every inserted character gets the next number (`lv`); `starts[i]` is step i's first, to find a character's writer again.
  private readonly starts: number[] = [];
  private next = 0;
  private current: readonly number[] = [];
  /** What all the steps so far have cost, in runs and steps looked at; `add` stops when it passes `limit`. */
  work = 0;
  limit = Infinity;

  constructor(base: string) {
    this.sequence = new Sequence(base);
  }

  text(): string {
    return this.sequence.text();
  }

  /** The text with only the steps `painted` says yes to: one left out types nothing and deletes nothing, and every character keeps its place in
   *  the whole history. */
  textOf(painted: (step: number) => boolean): string {
    const gone = new Set<TextRun>();
    for (let i = 0; i < this.done.length; i++) {
      if (!painted(i)) continue;
      for (const [lv, length] of this.done[i]!.deleted) for (const run of this.sequence.covering(lv, length)) gone.add(run);
    }
    // the base text's characters are numbered below zero
    return this.sequence.text((run) => !gone.has(run) && (run.lv < 0 || painted(this.stepOf(run.lv))));
  }

  /** The steps that typed what step `i` deleted. The base text is no step's. */
  deletedFrom(i: number): number[] {
    // one span is a piece of one insert, so its first character names its writer: a large deletion costs its pieces, not its characters.
    // The base's characters are below zero.
    return this.done[i]!.deleted.filter(([lv]) => lv >= 0).map(([lv]) => this.stepOf(lv));
  }

  /** Whether some line of the result, taken with the line breaks before and after it, holds something of the steps `one` says yes to (a character
   *  they typed on it, or a place on it where they deleted) and something of the steps `other` says yes to (a character, or one of those line
   *  breaks). A line break `one` typed puts nothing on a line. The base text is no step's. */
  shareALine(one: (step: number) => boolean, other: (step: number) => boolean): boolean {
    const deletedByOne = new Set<TextRun>();
    for (let i = 0; i < this.done.length; i++) {
      if (!one(i)) continue;
      for (const [lv, length] of this.done[i]!.deleted) for (const run of this.sequence.covering(lv, length)) deletedByOne.add(run);
    }
    let hasOne = false, hasOther = false;
    for (const run of this.sequence.all()) {
      if (deletedByOne.has(run)) hasOne = true;
      if (!run.deleted) {
        const step = run.lv < 0 ? -1 : this.stepOf(run.lv);
        const isOne = step >= 0 && one(step), isOther = step >= 0 && other(step);
        for (const [n, piece] of run.text.split("\n").entries()) {
          if (n > 0) {
            // the break ends one line and starts the next: it is on both
            if (hasOne && isOther) return true;
            hasOne = false;
            hasOther = isOther;
          }
          if (piece === "") continue;
          hasOne ||= isOne;
          hasOther ||= isOther;
          if (hasOne && hasOther) return true;
        }
      }
      if (hasOne && hasOther) return true;
    }
    return false;
  }

  /** Remembers this moment. `undo` returns to it (also after a throw half way through a step), at the cost of what was done since; `keep`
   *  stops remembering. */
  mark(): { undo: () => void; keep: () => void } {
    const { sequence, next, current, work } = this;
    const count = this.steps.length;
    sequence.record();
    return {
      keep: () => sequence.keep(),
      undo: () => {
        sequence.undo();
        this.steps.length = count;
        this.done.length = Math.min(this.done.length, count);
        this.starts.length = Math.min(this.starts.length, count);
        this.next = next;
        this.current = current;
        this.work = work;
      },
    };
  }

  /** The text as it was right after step `at`, for an `at` that alone was the head then. Leaves the walker looking at that version: a later
   *  `add` is as good as before. */
  textAt(at: number): string {
    this.switchTo([at]);
    return this.sequence.shownText((n) => this.charge(n));
  }

  private switchTo(version: readonly number[]): void {
    const { onlyFirst, onlySecond } = difference(this.steps, this.current, version, (n) => this.charge(n));
    for (const s of onlyFirst) this.shift(s, -1);
    for (const s of onlySecond) this.shift(s, 1);
    this.current = version;
  }

  /** Applies a step whose parents are all here. */
  add(step: Step): void {
    const { sequence } = this;
    const i = this.steps.length;
    this.steps.push(step);
    this.switchTo(step.parents);
    const record: Done = { inserted: [], deleted: [] };
    this.removedByLast = [];
    this.done.push(record);
    this.starts.push(this.next);
    // An edit's positions are all in its parent's text: what earlier entries added or removed moves the later ones.
    let offset = 0;
    for (const [pos, del, ins] of step.ops) {
      if (del > 0) this.remove(pos + offset, del, record);
      if (ins !== "") this.insert(pos + offset, ins, record);
      offset += ins.length - del;
      this.charge(1 + sequence.takeWork());
    }
    this.current = [i];
  }

  /** `add`, answering what the step did to the result: entries front to back, positions in the result as it was before. */
  apply(step: Step): EditOp[] {
    const { sequence } = this;
    this.add(step);
    const i = this.steps.length - 1;
    const touched: { at: [number, number, number]; lv: number; length: number; removed: boolean }[] = [];
    for (const [spans, removed] of [[this.done[i]!.inserted, false], [this.removedByLast, true]] as const) {
      for (const [lv, length] of spans) for (const run of sequence.covering(lv, length)) touched.push({ at: sequence.order(run.lv, 0), lv: run.lv, length: run.length, removed });
    }
    touched.sort((a, b) => compareOrder(a.at, b.at));
    const runs = touched.map((t) => sequence.covering(t.lv, t.length)[0]!);
    const before = sequence.liveBefore(runs);
    const ops: EditOp[] = [];
    let moved = 0; // inserted minus removed, by the touched runs before this one
    for (const [n, t] of touched.entries()) {
      const run = runs[n]!;
      const pos = before[n]! - moved;
      const last = ops.at(-1);
      const del = t.removed ? t.length : 0;
      const ins = t.removed ? "" : run.text;
      if (last && last[0] + last[1] === pos) {
        last[1] += del;
        last[2] += ins;
      } else ops.push([pos, del, ins]);
      moved += ins.length - del;
    }
    this.charge(sequence.takeWork() + touched.length);
    return ops;
  }

  /** The characters the last step took out of the result (those nobody had taken out before). */
  private removedByLast: Span[] = [];

  private charge(cost: number): void {
    this.work += cost;
    if (this.work > this.limit) throw TOO_COSTLY;
  }

  private stepOf(lv: number): number {
    let lo = 0, hi = this.starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.starts[mid]! <= lv) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  private readonly isBefore = (a: number, b: number): boolean =>
    (compareIdentity(this.steps[this.stepOf(a)]!.identity, this.steps[this.stepOf(b)]!.identity) || a - b) < 0;

  private shift(step: number, by: -1 | 1): void {
    for (const spans of [this.done[step]!.inserted, this.done[step]!.deleted]) {
      for (const [lv, length] of spans) {
        const runs = this.sequence.covering(lv, length);
        this.charge(runs.length);
        for (const run of runs) this.sequence.setState(run, run.state + by);
      }
    }
  }

  private insert(pos: number, text: string, record: Done): void {
    const { sequence } = this;
    const cursor = sequence.seek(pos);
    const left = pos === 0 ? undefined : sequence.before(cursor);
    if (left && isHigh(left.text.charCodeAt(left.text.length - 1))) throw UNFIT;
    const originLeft = left ? left.lv + left.length - 1 : NONE;
    const originRight = sequence.firstKnownFrom(cursor)?.lv ?? NONE;
    integrate(sequence, this.next, originLeft, originRight, cursor, this.isBefore, (n) => this.charge(n));
    sequence.insert(cursor, { lv: this.next, length: text.length, text, state: 0, deleted: false, originLeft, originRight });
    record.inserted.push([this.next, text.length]);
    this.next += text.length;
  }

  private remove(pos: number, length: number, record: Done): void {
    const { sequence } = this;
    for (let left = length; left > 0; ) {
      const cursor = sequence.seek(pos);
      if (pos > 0 && left === length) {
        const before = sequence.before(cursor)!;
        if (isHigh(before.text.charCodeAt(before.text.length - 1))) throw UNFIT;
      }
      const run = sequence.toVisible(cursor);
      this.charge(sequence.takeWork()); // inside the loop: one deletion can cross many runs, and the budget must stop it there
      if (!run) throw UNFIT;
      if (left < run.length) sequence.split(run, left);
      sequence.setState(run, 1);
      if (!run.deleted) {
        sequence.remove(run);
        this.removedByLast.push([run.lv, run.length]);
      }
      record.deleted.push([run.lv, run.length]);
      left -= run.length;
      if (left === 0 && isHigh(run.text.charCodeAt(run.text.length - 1))) throw UNFIT;
    }
  }
}

export function mergeInOrder(base: string, steps: readonly Step[]): string | typeof UNFIT {
  const walker = new Walker(base);
  try {
    for (const step of steps) walker.add(step);
  } catch (error) {
    if (error === UNFIT) return UNFIT;
    throw error;
  }
  return walker.text();
}

/** Where a new item goes among the concurrent items standing at its insertion point; moves `cursor` there. */
function integrate(sequence: Sequence, lv: number, originLeft: number, originRight: number, cursor: Cursor, isBefore: (a: number, b: number) => boolean, charge: (cost: number) => void): void {
  const first = sequence.at(cursor);
  if (!first || first.state !== NOT_YET) return;
  // Nothing moves during the scan, and neighbours there mostly share their origins: each is looked up once.
  const seenOrders = new Map<number, Order>();
  const orderOf = (of: number, none: number): Order => {
    if (of === NONE) return [none, 0, 0];
    let found = seenOrders.get(of);
    if (!found) seenOrders.set(of, (found = sequence.order(of, none)));
    return found;
  };
  const left = orderOf(originLeft, -Infinity);
  const right = orderOf(originRight, Infinity);
  const scan: Cursor = { chunk: cursor.chunk, index: cursor.index };
  let skippingSubtree = false;
  for (let other = sequence.at(scan); other && other.state === NOT_YET; other = sequence.at(scan)) {
    charge(1);
    const theirLeft = compareOrder(orderOf(other.originLeft, -Infinity), left);
    if (theirLeft < 0) break;
    if (theirLeft === 0) {
      const theirRight = compareOrder(orderOf(other.originRight, Infinity), right);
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
function difference(steps: readonly Step[], first: readonly number[], second: readonly number[], charge: (cost: number) => void): { onlyFirst: number[]; onlySecond: number[] } {
  const onlyFirst: number[] = [];
  const onlySecond: number[] = [];
  if (first.length === second.length && first.every((v, i) => v === second[i])) return { onlyFirst, onlySecond };
  const side = new Map<number, number>(); // 1: first, 2: second, 3: both
  const queue = latestFirst(); // the latest step is taken first (a step's ancestors all come before it)
  let oneSided = 0;
  // Every parent read is work, wherever it leads: an edit may name many, and a step is walked again at every change of sides.
  const mark = (step: number, bits: number) => {
    charge(1);
    const had = side.get(step);
    if (had === undefined) {
      queue.push(step);
      if (bits !== 3) oneSided++;
    } else if (had !== 3 && (had | bits) === 3) oneSided--;
    side.set(step, (had ?? 0) | bits);
  };
  for (const s of first) mark(s, 1);
  for (const s of second) mark(s, 2);
  while (oneSided > 0) {
    charge(1);
    const step = queue.pop();
    const bits = side.get(step)!;
    if (bits !== 3) {
      oneSided--;
      (bits === 1 ? onlyFirst : onlySecond).push(step);
    }
    for (const parent of steps[step]!.parents) mark(parent, bits);
  }
  return { onlyFirst, onlySecond };
}


/** A binary heap of step numbers, the largest out first: a list kept in order would move itself along at every step put into it. */
function latestFirst() {
  const heap: number[] = [];
  return {
    push(step: number): void {
      let at = heap.push(step) - 1;
      for (let up = (at - 1) >> 1; at > 0 && heap[up]! < step; at = up, up = (at - 1) >> 1) heap[at] = heap[up]!;
      heap[at] = step;
    },
    /** Only on a heap that holds something. */
    pop(): number {
      const top = heap[0]!, last = heap.pop()!;
      let at = 0;
      for (let down = 1; down < heap.length; at = down, down = 2 * at + 1) {
        if (down + 1 < heap.length && heap[down + 1]! > heap[down]!) down++;
        if (heap[down]! <= last) break;
        heap[at] = heap[down]!;
      }
      if (heap.length > 0) heap[at] = last;
      return top;
    },
  };
}
