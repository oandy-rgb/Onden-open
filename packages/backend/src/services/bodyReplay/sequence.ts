// The items of the text in document order, including the deleted and the not yet inserted ones: what the replay positions are looked up in.
// A run is a stretch of characters of one insert that are all in the same state; runs sit in chunks that know their visible width, so a position is
// found without walking every run.

/** A run not inserted in the version being looked at. 0: inserted and visible; n: deleted n times. */
export const NOT_YET = -1;
/** No origin: the start or the end of the text. */
export const NONE = -1;
/** The base text's characters count up from here, below every inserted one. */
const BASE = -(2 ** 40);
const CHUNK = 64;

/** Thrown for an edit that does not fit the text it was made on. */
export const UNFIT = Symbol("unfit");

export type TextRun = {
  /** The first character's number; the others follow. */
  lv: number;
  length: number;
  text: string;
  state: number;
  /** Deleted by some edit of the whole history: not part of the result. */
  deleted: boolean;
  /** The first character's left neighbour when it was typed; each later character's is the one before it. */
  originLeft: number;
  /** The first item after it that existed when it was typed: the same for every character of the run (FugueMax). */
  originRight: number;
};
type Held = TextRun & { chunk: Chunk };
type Chunk = { runs: Held[]; visible: number; at: number };
/** A place between runs. */
export type Cursor = { chunk: number; index: number };

const width = (run: TextRun) => (run.state === 0 ? run.length : 0);

export class Sequence {
  private chunks: Chunk[] = [{ runs: [], visible: 0, at: 0 }];
  /** Every run by its number, to find the characters an edit made or removed. */
  private byNumber: Held[] = [];

  constructor(base: string) {
    if (base !== "") this.insert({ chunk: 0, index: 0 }, { lv: BASE, length: base.length, text: base, state: 0, deleted: false, originLeft: NONE, originRight: NONE });
  }

  /** The run after the cursor; the cursor moves over chunk ends. */
  at(cursor: Cursor): TextRun | undefined {
    for (;;) {
      const chunk = this.chunks[cursor.chunk]!;
      if (cursor.index < chunk.runs.length) return chunk.runs[cursor.index];
      if (cursor.chunk + 1 >= this.chunks.length) return undefined;
      cursor.chunk++;
      cursor.index = 0;
    }
  }

  before(cursor: Cursor): TextRun | undefined {
    if (cursor.index > 0) return this.chunks[cursor.chunk]!.runs[cursor.index - 1];
    for (let c = cursor.chunk - 1; c >= 0; c--) if (this.chunks[c]!.runs.length > 0) return this.chunks[c]!.runs.at(-1);
    return undefined;
  }

  /** The first run from the cursor on that exists in the version being looked at. */
  firstKnownFrom(cursor: Cursor): TextRun | undefined {
    const scan = { ...cursor };
    let run = this.at(scan);
    while (run && run.state === NOT_YET) {
      scan.index++;
      run = this.at(scan);
    }
    return run;
  }

  /** The place right after the `visible`-th visible character, splitting a run there. */
  seek(visible: number): Cursor {
    if (visible === 0) return { chunk: 0, index: 0 };
    let seen = 0;
    for (let c = 0; c < this.chunks.length; c++) {
      const chunk = this.chunks[c]!;
      if (seen + chunk.visible < visible) {
        seen += chunk.visible;
        continue;
      }
      for (let i = 0; i < chunk.runs.length; i++) {
        const run = chunk.runs[i]!;
        const w = width(run);
        if (seen + w < visible) {
          seen += w;
          continue;
        }
        if (visible - seen < w) this.split(run, visible - seen);
        // The split may have moved the run to another chunk.
        const holder = (run as Held).chunk;
        return { chunk: holder.at, index: holder.runs.indexOf(run as Held) + 1 };
      }
    }
    throw UNFIT;
  }

  insert(cursor: Cursor, run: TextRun): void {
    const chunk = this.chunks[cursor.chunk]!;
    const held: Held = { ...run, chunk };
    chunk.runs.splice(cursor.index, 0, held);
    chunk.visible += width(held);
    this.byNumber.splice(this.indexOf(held.lv) + 1, 0, held);
    this.divide(chunk);
  }

  /** Cut a run after `length` characters. */
  split(run: TextRun, length: number): void {
    const held = run as Held;
    const tail: Held = { ...held, lv: held.lv + length, length: held.length - length, text: held.text.slice(length), originLeft: held.lv + length - 1 };
    held.length = length;
    held.text = held.text.slice(0, length);
    held.chunk.runs.splice(held.chunk.runs.indexOf(held) + 1, 0, tail);
    this.byNumber.splice(this.indexOf(tail.lv) + 1, 0, tail);
    this.divide(held.chunk);
  }

  setState(run: TextRun, state: number): void {
    const { chunk } = run as Held;
    chunk.visible -= width(run);
    run.state = state;
    chunk.visible += width(run);
  }

  /** The runs that are exactly the characters `lv … lv+length-1`. */
  covering(lv: number, length: number): TextRun[] {
    const out: TextRun[] = [];
    for (let at = lv; at < lv + length; ) {
      let run = this.holding(at);
      if (run.lv < at) {
        this.split(run, at - run.lv);
        run = this.holding(at);
      }
      if (run.lv + run.length > lv + length) this.split(run, lv + length - run.lv);
      out.push(run);
      at = run.lv + run.length;
    }
    return out;
  }

  /** Where a character stands in the document, comparable; `none` for no origin. */
  order(lv: number, none: number): [number, number, number] {
    if (lv === NONE) return [none, 0, 0];
    const run = this.holding(lv);
    return [run.chunk.at, run.chunk.runs.indexOf(run), lv - run.lv];
  }

  text(): string {
    return this.chunks.map((c) => c.runs.map((r) => (r.deleted ? "" : r.text)).join("")).join("");
  }

  /** The index in `byNumber` of the last run starting at or before `lv`, or -1. */
  private indexOf(lv: number): number {
    let lo = 0, hi = this.byNumber.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.byNumber[mid]!.lv <= lv) lo = mid + 1;
      else hi = mid;
    }
    return lo - 1;
  }

  private holding(lv: number): Held {
    return this.byNumber[this.indexOf(lv)]!;
  }

  private divide(chunk: Chunk): void {
    if (chunk.runs.length <= CHUNK) return;
    const rest: Chunk = { runs: chunk.runs.splice(CHUNK / 2), visible: 0, at: 0 };
    for (const run of rest.runs) {
      run.chunk = rest;
      rest.visible += width(run);
    }
    chunk.visible -= rest.visible;
    this.chunks.splice(chunk.at + 1, 0, rest);
    for (let i = chunk.at + 1; i < this.chunks.length; i++) this.chunks[i]!.at = i;
  }
}
