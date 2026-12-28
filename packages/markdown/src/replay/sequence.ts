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
/** Runs in one block of the by-number list: a block is cut in two past twice this. */
const BLOCK = 64;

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
/** `known`: how many of its runs exist in the version being looked at (any state but NOT_YET). `visible` and `known` let a lookup step over a whole
 *  chunk that holds nothing it wants: without them, other writers' text that this version does not have yet would be walked one run at a time. */
type Chunk = { runs: Held[]; visible: number; known: number; live: number; at: number };
/** One change made while recording, with what it takes to take it back. */
type Undo = ["insert", Held] | ["split", head: Held, tail: Held] | ["state", Held, was: number] | ["remove", Held];
/** A place between runs. */
export type Cursor = { chunk: number; index: number };

const width = (run: TextRun) => (run.state === 0 ? run.length : 0);
const exists = (run: TextRun) => (run.state === NOT_YET ? 0 : 1);
/** Its width in the result: every edit applied, whichever version is being looked at. */
const liveWidth = (run: TextRun) => (run.deleted ? 0 : run.length);

export class Sequence {
  private chunks: Chunk[] = [{ runs: [], visible: 0, known: 0, live: 0, at: 0 }];
  /** What the lookups since the last `takeWork` cost: runs looked at, and a sixteenth of the chunks stepped over (each is one addition). */
  private work = 0;
  /** Every run by its number, to find the characters an edit made or removed: in blocks, so filing a new one moves at most a block along and not
   *  every run numbered after it (cutting the base text files a run before all the inserted ones). */
  private byNumber: Held[][] = [[]];
  /** The block of `byNumber` found last: lookups come in runs of neighbours. */
  private lastBlock = 0;
  /** The changes since `record`, while someone may still take them back. */
  private journal: Undo[] | null = null;

  constructor(base: string) {
    if (base !== "") this.insert({ chunk: 0, index: 0 }, { lv: BASE, length: base.length, text: base, state: 0, deleted: false, originLeft: NONE, originRight: NONE });
  }

  /** From here on changes are noted, until `keep` or `undo`. */
  record(): void {
    this.journal = [];
  }

  keep(): void {
    this.journal = null;
  }

  /** Takes back every change since `record`, newest first: it costs what making them did, not the size of the text. */
  undo(): void {
    const journal = this.journal ?? [];
    this.journal = null;
    for (let i = journal.length - 1; i >= 0; i--) {
      const done = journal[i]!;
      if (done[0] === "state") this.setState(done[1], done[2]);
      else if (done[0] === "remove") {
        done[1].deleted = false;
        done[1].chunk.live += liveWidth(done[1]);
      } else if (done[0] === "insert") this.drop(done[1]);
      else {
        const [, head, tail] = done;
        this.drop(tail);
        head.chunk.visible -= width(head);
        head.chunk.live -= liveWidth(head);
        head.length += tail.length;
        head.text += tail.text;
        head.chunk.visible += width(head);
        head.chunk.live += liveWidth(head);
      }
    }
    this.work = 0;
    // chunks emptied by this would pile up if the same kind of batch were refused again and again
    const kept = this.chunks.filter((chunk) => chunk.runs.length > 0);
    if (kept.length === this.chunks.length) return;
    this.chunks = kept.length > 0 ? kept : [this.chunks[0]!];
    for (let i = 0; i < this.chunks.length; i++) this.chunks[i]!.at = i;
  }

  private drop(run: Held): void {
    const { chunk } = run;
    chunk.runs.splice(chunk.runs.indexOf(run), 1);
    chunk.visible -= width(run);
    chunk.known -= exists(run);
    chunk.live -= liveWidth(run);
    const at = this.blockOf(run.lv);
    const block = this.byNumber[at]!;
    block.splice(Sequence.indexIn(block, run.lv), 1);
    if (block.length === 0 && this.byNumber.length > 1) this.byNumber.splice(at, 1);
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
    return this.forward({ ...cursor }, (chunk) => chunk.known > 0, (run) => run.state !== NOT_YET);
  }

  /** Moves the cursor on to the first visible run from it on, and answers that run. */
  toVisible(cursor: Cursor): TextRun | undefined {
    return this.forward(cursor, (chunk) => chunk.visible > 0, (run) => run.state === 0);
  }

  /** Moves the cursor to the first run from it on that is `wanted`; a later chunk that `has` none is stepped over whole. */
  private forward(cursor: Cursor, has: (chunk: Chunk) => boolean, wanted: (run: TextRun) => boolean): TextRun | undefined {
    let runs = 0, chunks = 0;
    let found: TextRun | undefined;
    for (let c = cursor.chunk, i = cursor.index; c < this.chunks.length && !found; c++, i = 0) {
      const chunk = this.chunks[c]!;
      if (c !== cursor.chunk && !has(chunk)) { chunks++; continue; }
      for (; i < chunk.runs.length; i++, runs++) {
        if (!wanted(chunk.runs[i]!)) continue;
        found = chunk.runs[i];
        cursor.chunk = c;
        cursor.index = i;
        break;
      }
    }
    this.look(runs, chunks);
    return found;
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
        this.look(i, c);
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
    chunk.known += exists(held);
    chunk.live += liveWidth(held);
    this.file(held);
    this.journal?.push(["insert", held]);
    this.divide(chunk);
  }

  /** Cut a run after `length` characters. */
  split(run: TextRun, length: number): void {
    const held = run as Held;
    const tail: Held = { ...held, lv: held.lv + length, length: held.length - length, text: held.text.slice(length), originLeft: held.lv + length - 1 };
    held.length = length;
    held.text = held.text.slice(0, length);
    held.chunk.runs.splice(held.chunk.runs.indexOf(held) + 1, 0, tail);
    held.chunk.known += exists(tail);
    this.file(tail);
    this.journal?.push(["split", held, tail]);
    this.divide(held.chunk);
  }

  setState(run: TextRun, state: number): void {
    const { chunk } = run as Held;
    this.journal?.push(["state", run as Held, run.state]);
    chunk.visible -= width(run);
    chunk.known -= exists(run);
    run.state = state;
    chunk.visible += width(run);
    chunk.known += exists(run);
  }

  /** The run leaves the result. */
  remove(run: TextRun): void {
    this.journal?.push(["remove", run as Held]);
    (run as Held).chunk.live -= liveWidth(run);
    run.deleted = true;
  }

  /** How many characters of the result stand before each of these runs, which are in document order: one walk over the text for all. */
  liveBefore(runs: readonly TextRun[]): number[] {
    const out: number[] = [];
    let before = 0, chunk = 0, index = 0, inChunk = 0, looked = 0;
    for (const run of runs as readonly Held[]) {
      for (; chunk < run.chunk.at; chunk++, index = 0, inChunk = 0) before += this.chunks[chunk]!.live;
      for (; run.chunk.runs[index] !== run; index++, looked++) inChunk += liveWidth(run.chunk.runs[index]!);
      out.push(before + inChunk);
    }
    this.look(looked, chunk);
    return out;
  }

  private look(runs: number, chunks: number): void {
    this.work += runs + (chunks >> 4);
  }

  /** The lookups' cost since the last call. */
  takeWork(): number {
    const work = this.work;
    this.work = 0;
    return work;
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

  /** The text as the version being looked at has it; `charge`d a unit for every sixteen runs. */
  shownText(charge: (cost: number) => void): string {
    let runs = 0;
    const text = this.chunks.map((c) => { runs += c.runs.length; return c.runs.map((r) => (r.state === 0 ? r.text : "")).join(""); }).join("");
    charge(runs >> 4);
    return text;
  }

  /** The result's text; with `keeps`, the text of the runs it says yes to, in the same order. */
  text(keeps: (run: TextRun) => boolean = (run) => !run.deleted): string {
    return this.chunks.map((c) => c.runs.map((r) => (keeps(r) ? r.text : "")).join("")).join("");
  }

  /** Every run, in document order: those of the result and those deleted from it. */
  all(): TextRun[] {
    return this.chunks.flatMap((c) => c.runs);
  }

  /** The block of `byNumber` that holds `lv`, or would: the last one starting at or before it. */
  private blockOf(lv: number): number {
    const blocks = this.byNumber, at = this.lastBlock;
    if (at < blocks.length && (at === 0 || blocks[at]![0]!.lv <= lv) && (at + 1 >= blocks.length || blocks[at + 1]![0]!.lv > lv)) return at;
    let lo = 1, hi = blocks.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.byNumber[mid]![0]!.lv <= lv) lo = mid + 1;
      else hi = mid;
    }
    return (this.lastBlock = lo - 1);
  }

  /** The index in a block of the last run starting at or before `lv`, or -1. */
  private static indexIn(block: readonly Held[], lv: number): number {
    let lo = 0, hi = block.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (block[mid]!.lv <= lv) lo = mid + 1;
      else hi = mid;
    }
    return lo - 1;
  }

  private file(run: Held): void {
    const at = this.blockOf(run.lv);
    const block = this.byNumber[at]!;
    block.splice(Sequence.indexIn(block, run.lv) + 1, 0, run);
    if (block.length > 2 * BLOCK) this.byNumber.splice(at + 1, 0, block.splice(BLOCK));
  }

  private holding(lv: number): Held {
    const block = this.byNumber[this.blockOf(lv)]!;
    return block[Sequence.indexIn(block, lv)]!;
  }

  private divide(chunk: Chunk): void {
    if (chunk.runs.length <= CHUNK) return;
    const rest: Chunk = { runs: chunk.runs.splice(CHUNK / 2), visible: 0, known: 0, live: 0, at: 0 };
    for (const run of rest.runs) {
      run.chunk = rest;
      rest.visible += width(run);
      rest.known += exists(run);
      rest.live += liveWidth(run);
    }
    chunk.visible -= rest.visible;
    chunk.known -= rest.known;
    chunk.live -= rest.live;
    this.chunks.splice(chunk.at + 1, 0, rest);
    this.look(0, this.chunks.length - chunk.at);
    for (let i = chunk.at + 1; i < this.chunks.length; i++) this.chunks[i]!.at = i;
  }
}
