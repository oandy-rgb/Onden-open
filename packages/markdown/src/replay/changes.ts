import type { EditOp } from "./walker.js";
import type { LiveEdit } from "./replica.js";

const isHigh = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLow = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/** A change of an editor (replaced ranges of the text before it, front to back) as an edit's entries. A range that would cut a character made of two
 *  UTF-16 units in half is widened to the whole character, which is then deleted and written again: the replay refuses half characters. */
export function editsOfChanges(ranges: readonly { from: number; to: number; insert: string }[], before: { sliceString(from: number, to: number): string; length: number }): EditOp[] {
  const code = (at: number) => before.sliceString(at, at + 1).charCodeAt(0);
  const cuts = (at: number) => at > 0 && at < before.length && isHigh(code(at - 1)) && isLow(code(at));
  const out: { from: number; to: number; insert: string }[] = [];
  for (let { from, to, insert } of ranges) {
    if (cuts(from)) insert = before.sliceString(--from, from + 1) + insert;
    if (cuts(to)) insert += before.sliceString(to, ++to);
    const last = out.at(-1);
    if (last && from <= last.to) {
      last.insert += insert.slice(Math.max(0, last.to - from));
      last.to = Math.max(last.to, to);
    } else out.push({ from, to, insert });
  }
  return out.map((r) => [r.from, r.to - r.from, r.insert]);
}

/** What an edit is read off: a ChangeSet of the editor's (CodeMirror), of which only this is used. */
type Changes = { iterChanges(each: (fromA: number, toA: number, fromB: number, toB: number, inserted: { toString(): string }) => void): void };

/** `writer`'s `n`-th edit, made on the edits `parents`: `changes` to the text `before`. Its `ops` are empty where nothing changes. */
export function liveEditOf(writer: string, n: number, parents: readonly string[], changes: Changes, before: Parameters<typeof editsOfChanges>[1]): LiveEdit {
  const ranges: { from: number; to: number; insert: string }[] = [];
  changes.iterChanges((from, to, _fromB, _toB, inserted) => { ranges.push({ from, to, insert: inserted.toString() }); });
  return { id: `${writer}:${n}`, parents: [...parents], ops: editsOfChanges(ranges, before) };
}
