// The edit as a CodeMirror ChangeSet, so anchors move with the same mapPos the editor uses.
// The editor may send its real ChangeSet (JSON); it is trusted only after it is shown to turn the old
// body into the new one. Every other write (merge result, agent, import, restore) gets one derived by
// a line diff, then a character diff inside the changed lines — a character diff of the whole note is
// too slow for large notes (experiment §6). The line diff costs the square of the number of lines that
// differ, so past a budget the texts are first split at the lines both keep once (changedStretches).
// Past that budget the result differs from the whole line diff an older version makes: while devices run
// both, the block positions in a merged view (nobody has saved the note since) can differ for a while.

import { ChangeSet } from "@codemirror/state";
import { changedStretches } from "@onden/markdown/contract";
import { diffArrays, diffChars } from "diff";
import type { CarriedAnchor } from "./mapping.js";

/** What an editor save says about how the text changed (PATCH `body_change`): its ChangeSet, unverified,
 *  which device made the edit (recorded on the anchor events, proposal §3.1), and where it says it moved anchors to
 *  (`carried_anchors`, a hint: mapping.ts decides what to believe), and which blocks it moved (`moves`, unverified:
 *  services/blockMoves/verified.ts). */
export type EditorBodyChange = { changes: unknown; device: string | null; carried?: CarriedAnchor[]; moves?: unknown };

/** The request's `body_change`, or undefined when absent or not shaped like one. */
export function readEditorBodyChange(raw: unknown): EditorBodyChange | undefined {
  if (typeof raw !== "object" || raw === null || !("changes" in raw)) return undefined;
  const device = (raw as { device?: unknown }).device;
  const carried = readCarried((raw as { carried_anchors?: unknown }).carried_anchors);
  return {
    changes: (raw as { changes: unknown }).changes, device: typeof device === "string" && device.length > 0 && device.length <= 64 ? device : null,
    ...(carried.length > 0 ? { carried } : {}),
    ...("moves" in raw ? { moves: raw.moves } : {}),
  };
}

/** A list longer than this is not read at all. */
const CARRIED_MAX = 1000;

function readCarried(raw: unknown): CarriedAnchor[] {
  if (!Array.isArray(raw) || raw.length > CARRIED_MAX) return [];
  return raw.flatMap((entry: unknown) => {
    const { id, from, to } = (entry ?? {}) as { id?: unknown; from?: unknown; to?: unknown };
    return typeof id === "string" && Number.isInteger(from) && Number.isInteger(to) ? [{ id, from: from as number, to: to as number }] : [];
  });
}

type Op = { from: number; to: number; insert: string };

/** Beyond this many characters in a changed block the block is replaced as a whole. */
const CHAR_DIFF_BUDGET = 4e6;

/** Lines added plus removed beyond which the line diff is first tried in pieces. It takes a few hundred milliseconds here, and
 *  four times as long for every doubling: a find-and-replace over a long note would hold the save for minutes. */
const LINE_DIFF_BUDGET = 2000;

/** The lines of a text, each with its own line break. Cut by hand: a pattern took twice as long, on every save of a long note. */
function splitLines(t: string): string[] {
  const lines: string[] = [];
  for (let at = 0; at < t.length;) {
    const br = t.indexOf("\n", at);
    const end = br < 0 ? t.length : br + 1;
    lines.push(t.slice(at, end));
    at = end;
  }
  return lines;
}

/** How many characters the whole lines both texts start with take. */
function sameLinesAtStart(a: string, b: string): number {
  // The longest common start, by halving: comparing two slices is one fast native pass, reading character by character is not.
  let same = 0, differ = Math.min(a.length, b.length) + 1;
  while (differ - same > 1) {
    const mid = (same + differ) >> 1;
    if (a.slice(same, mid) === b.slice(same, mid)) same = mid; else differ = mid;
  }
  return same === 0 ? 0 : a.lastIndexOf("\n", same - 1) + 1;
}

/** The edit when the texts differ in the one line at `start` and nothing after it, as in most saves; undefined when they differ in more, or when the
 *  line diff could also see it as a line moved: the new line reads like the old one's next, or the old line like the new one's next. */
function oneLineChanged(before: string, after: string, start: number): Op | undefined {
  const lineEnd = (t: string, from: number) => t.indexOf("\n", from) + 1 || t.length;
  const to = lineEnd(before, start), newTo = lineEnd(after, start);
  if (before.slice(to) !== after.slice(newTo)) return undefined;
  // where a line was only added or removed at the end, one of these reads as nothing, and so does the next
  const old = before.slice(start, to), insert = after.slice(start, newTo), next = before.slice(to, lineEnd(before, to));
  return next === old || next === insert ? undefined : { from: start, to, insert };
}

/** The stretches of `before` to rewrite by a line diff, front to back; undefined when more than `budget` lines differ.
 *  The lines both start with are left out of the diff. It would take them as kept before anything else, so the answer is the same
 *  (every node must derive the same one). The lines both end with are not: a line that repeats could then be matched elsewhere. */
function lineBlocks(before: string, after: string, budget?: number): Op[] | undefined {
  const start = sameLinesAtStart(before, after);
  const oneLine = oneLineChanged(before, after, start);
  if (oneLine) return [oneLine];
  const oldLines = splitLines(before.slice(start)), newLines = splitLines(after.slice(start));
  const parts = budget === undefined ? diffArrays(oldLines, newLines) : diffArrays(oldLines, newLines, { maxEditLength: budget });
  if (!parts) return undefined;
  const blocks: Op[] = [];
  let ao = start, bo = start, ha = -1, hb = -1;
  const close = () => {
    if (ha < 0) return;
    blocks.push({ from: ha, to: ao, insert: after.slice(hb, bo) });
    ha = -1;
  };
  for (const p of parts) {
    const len = p.value.reduce((n: number, l: string) => n + l.length, 0);
    if (!p.added && !p.removed) { close(); ao += len; bo += len; continue; }
    if (ha < 0) { ha = ao; hb = bo; }
    if (p.removed) ao += len; else bo += len;
  }
  close();
  return blocks;
}

/** The hunks of changedStretches widened to whole lines of both texts (hunks that then touch are one). */
function changedLineStretches(before: string, after: string): Op[] {
  const out: Op[] = [];
  const hunks = changedStretches(before, after);
  const startsLine = (t: string, at: number) => at === 0 || t[at - 1] === "\n";
  let shift = 0; // new position minus old position, before the hunk at hand
  for (let i = 0; i < hunks.length; ) {
    let from = hunks[i]!.at;
    while (!startsLine(before, from)) from--;
    const newFrom = from + shift;
    let to = from;
    do {
      const h = hunks[i++]!;
      shift += h.ins.length - h.del;
      to = h.at + h.del;
      const next = hunks[i]?.at ?? before.length;
      while (to < next && !(startsLine(before, to) && startsLine(after, to + shift))) to++;
    } while (i < hunks.length && !(startsLine(before, to) && startsLine(after, to + shift) && to < hunks[i]!.at));
    out.push({ from, to, insert: after.slice(newFrom, to + shift) });
  }
  return out;
}

/** The stretches of `before` to rewrite, front to back, each with the text that takes its place. */
function changedBlocks(before: string, after: string): Op[] {
  return lineBlocks(before, after, LINE_DIFF_BUDGET) ?? piecewiseBlocks(before, after) ?? lineBlocks(before, after)!;
}

/** Too many lines differ: the texts split at lines that are in both exactly once, then diffed piece by piece. A line that both
 *  texts keep must stay out of the change (its block anchor moves with it), so this answers only when it can: undefined when a
 *  piece has the same line on both sides and too many differences, and the whole texts are diffed however long that takes
 *  (notes made mostly of repeated lines). */
function piecewiseBlocks(before: string, after: string): Op[] | undefined {
  const out: Op[] = [];
  for (const block of changedLineStretches(before, after)) {
    const old = before.slice(block.from, block.to);
    // blank lines aside: they are no block
    const kept = new Set(splitLines(old).filter((line) => line.trim() !== ""));
    if (!splitLines(block.insert).some((line) => kept.has(line))) { out.push(block); continue; }
    const inside = lineBlocks(old, block.insert, LINE_DIFF_BUDGET);
    if (!inside) return undefined;
    for (const b of inside) out.push({ from: b.from + block.from, to: b.to + block.from, insert: b.insert });
  }
  return out;
}

/** Whether joining `cur`, the equal stretch and the edit after it (one added or removed run, or one of each) would join across a line break. */
function breaksLine(cur: Op & { removed: string }, equal: string, next: ReturnType<typeof diffChars>): boolean {
  const edit = next.slice(0, next[1]?.added || next[1]?.removed ? 2 : 1);
  return [cur.insert, cur.removed, equal, ...edit.map((p) => p.value)].some((text) => text.includes("\n"));
}

/** `joinNear`: a short equal stretch between two edits of one line is joined into one edit (anchors: one typed edit). Never across a line break:
 *  joined, a change at the end of a line and the paragraph added under it were one edit, and the anchor covered both. The edit log
 *  (services/bodyEdits.ts) keeps them apart: a joined stretch would give characters that did not change a new identity. */
function charOps(oldText: string, newText: string, joinNear: boolean): Op[] {
  const parts = diffChars(oldText, newText);
  const ops: Op[] = [];
  let o = 0;
  let cur: (Op & { removed: string }) | null = null;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]!;
    const len = p.value.length;
    if (!p.added && !p.removed) {
      // A short equal stretch between two edits is one typed edit, not two.
      if (joinNear && cur && len < 4 && i + 1 < parts.length && !breaksLine(cur, p.value, parts.slice(i + 1, i + 3))) { cur.insert += p.value; cur.to = o + len; } else cur = null;
      o += len;
      continue;
    }
    if (!cur) { cur = { from: o, to: o, insert: "", removed: "" }; ops.push(cur); }
    if (p.removed) { o += len; cur.to = o; cur.removed += p.value; } else cur.insert += p.value;
  }
  return ops;
}

/** A ChangeSet turning `before` into `after` (not necessarily the minimal one). A pure function of the two texts: no clock, no
 *  randomness, the size budget only (the edit log relies on it, services/bodyEdits.ts). `joinNear: false` keeps edits a few
 *  characters apart as separate edits. */
export function deriveChangeSet(before: string, after: string, { joinNear = true }: { joinNear?: boolean } = {}): ChangeSet {
  if (before === after) return ChangeSet.empty(before.length);
  const ops: Op[] = [];
  for (const block of changedBlocks(before, after)) {
    const oldH = before.slice(block.from, block.to), newH = block.insert;
    if (oldH.length * newH.length > CHAR_DIFF_BUDGET) ops.push(block);
    else for (const c of charOps(oldH, newH, joinNear)) ops.push({ from: c.from + block.from, to: c.to + block.from, insert: c.insert });
  }
  return ChangeSet.of(ops, before.length);
}

/** Whether `changes` turns `before` into `after`, compared stretch by stretch: the note is not built again to compare it. */
function turnsInto(changes: ChangeSet, before: string, after: string): boolean {
  let same = true, keptFrom = 0, keptTo = 0;
  const keeps = (until: number) => before.slice(keptFrom, until) === after.slice(keptTo, keptTo + until - keptFrom);
  changes.iterChanges((fromA, toA, fromB, toB, inserted) => {
    same &&= keeps(fromA) && inserted.toString() === after.slice(fromB, toB);
    keptFrom = toA;
    keptTo = toB;
  });
  return same && keeps(before.length);
}

/** `fromJSON` takes any number as a stretch's length; one that is negative or not whole would move the later stretches elsewhere. */
const wholeStretches = (json: unknown): boolean =>
  Array.isArray(json) && json.every((part: unknown) => Number.isInteger(Array.isArray(part) ? part[0] : part) && Number(Array.isArray(part) ? part[0] : part) >= 0);

/**
 * The editor's ChangeSet if (and only if) it turns `before` into `after`; otherwise null.
 * The editor's word is never taken for the text: a stale offline queue or an old client can send
 * a ChangeSet for another version.
 */
export function verifiedEditorChanges(json: unknown, before: string, after: string): ChangeSet | null {
  if (!wholeStretches(json)) return null;
  try {
    const cs = ChangeSet.fromJSON(json);
    if (cs.length !== before.length || cs.newLength !== after.length) return null;
    return turnsInto(cs, before, after) ? cs : null;
  } catch {
    return null;
  }
}
