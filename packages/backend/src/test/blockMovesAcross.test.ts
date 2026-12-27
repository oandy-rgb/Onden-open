// The move records of several saves in a row read as one (services/blockMoves/across.ts). Every character of the random texts is a different one, so
// that the text itself says whether a dragged block still stands as it did. Replay a red run: MOVES_ACROSS_SEED=<n>.
import { describe, expect, it } from "vitest";
import { movesAcross } from "../services/blockMoves/across.js";
import { applyBodyEditOps } from "../spine/bodyEditOps.js";
import { makeRng } from "./helpers/distSim/rng.js";
import { seedFrom } from "./helpers/propsConfig.js";

type RecordedEdit = Parameters<typeof movesAcross>[0][number];
const by = { wall: 1, counter: 0, origin: "a", seq: 1 };

/** [from, from + len) of `text` put where `to` is, with its record. */
function drag(text: string, from: number, len: number, to: number, kind: "block" | "section" = "block"): { text: string; edit: RecordedEdit } {
  const block = text.slice(from, from + len);
  const ops: RecordedEdit["ops"] = to <= from ? [[to, 0, block], [from, len, ""]] : [[from, len, ""], [to, 0, block]];
  return { text: applyBodyEditOps(text, [...ops])!, edit: { ops, moves: [{ from, len, at: to <= from ? to : to - len, kind }], by } };
}

describe("the moves of several edits as one", () => {
  it("a block dragged, text typed before it, dragged again: once, from where it first stood to where it is", () => {
    const one = drag("aa|bb|cc", 6, 2, 0, "section");
    expect(one.text).toBe("ccaa|bb|");
    const typed: RecordedEdit = { ops: [[0, 0, "XY"]], moves: null, by };
    expect(movesAcross([one.edit, typed])).toEqual([{ from: 6, len: 2, at: 2, kind: "section", by }]);
    const two = drag("XYccaa|bb|", 2, 2, 7), later = { ...by, wall: 2, seq: 2 };
    expect(two.text).toBe("XYaa|ccbb|");
    expect(movesAcross([one.edit, typed, { ...two.edit, by: later }])).toEqual([{ from: 6, len: 2, at: 5, kind: "block", by: later }]);
  });

  it("one written in has no record, whether before or after it was dragged; none for no edits", () => {
    const write: RecordedEdit = { ops: [[7, 0, "X"]], moves: null, by };
    expect(movesAcross([write, drag("aa|bb|cXc", 6, 3, 0).edit])).toEqual([]);
    expect(movesAcross([drag("aa|bb|cc", 6, 2, 0).edit, { ops: [[1, 0, "X"]], moves: null, by }])).toEqual([]);
    expect(movesAcross([])).toEqual([]);
  });

  it("random saves: exactly the dragged blocks that stand whole in both texts, at their places in each", () => {
    const seed = seedFrom("MOVES_ACROSS_SEED");
    let found = 0;
    for (let run = 0; run < 2000; run++) {
      const rng = makeRng(seed + run);
      let next = 0x4e00;
      const fresh = (n: number) => String.fromCharCode(...Array.from({ length: n }, () => next++));
      const first = fresh(4 + rng.int(20));
      let text = first;
      const edits: RecordedEdit[] = [], blocks = new Set<string>();
      for (let k = 1 + rng.int(6); k > 0 && text.length > 1; k--) {
        const from = rng.int(text.length), len = 1 + rng.int(Math.min(6, text.length - from));
        if (rng.chance(0.5)) {
          const to = rng.int(text.length + 1);
          if (to >= from && to <= from + len) continue; // no move
          blocks.add(text.slice(from, from + len));
          const done = drag(text, from, len, to);
          edits.push(done.edit);
          text = done.text;
        } else {
          const ops: RecordedEdit["ops"] = [rng.chance(0.5) ? [from, len, fresh(rng.int(3))] : [from, 0, fresh(1 + rng.int(2))]];
          edits.push({ ops, moves: null, by });
          text = applyBodyEditOps(text, [...ops])!;
        }
      }
      const got = movesAcross(edits), where = `MOVES_ACROSS_SEED=${seed} run ${run}: ${first} -> ${text}`;
      const want = [...blocks].filter((b) => first.includes(b) && text.includes(b));
      expect(got.map((m) => first.slice(m.from, m.from + m.len)).sort(), where).toEqual(want.sort());
      expect(got.map((m) => text.slice(m.at, m.at + m.len)).sort(), where).toEqual(want);
      found += got.length;
    }
    expect(found).toBeGreaterThan(500);
  });
});
