// Where every line of a merged body comes from: properties of the product's body merge (`mergeBody`, the entry the
// writes, restore and sync call), over two writers' random edits (helpers/bodyMergeWriters.ts).
//
//   1. every merged line is a line of base or of a writer, or one base line with both writers' additions (rule F03);
//      a conflict keeps the incoming text, so this holds for conflicts too: nothing nobody wrote;
//   2. nothing a writer wrote disappears: it is in the merged body or in a conflict's text;
//   3. which writer is "incoming" does not change the outcome: both clean with the same body, or both conflicts;
//   4. no line is held twice;
//   5. the merge never invents text: every line it offers (the body, and each conflict's sides) is written by someone;
//   6. swapping the writers offers the same lines: the body plus what each conflict left out, as one set of lines.
// Each property has a negative control: a merge known to be wrong (rule 2's splice, a merge that keeps incoming, a
// line with one character added) must fail it, so a check that stopped looking would turn red here.
//
// Each run takes a NEW seed (printed on stderr) unless PROPS_SEED is set, and PROPS_RUNS cases per property
// (default 3000). A red run is a finding: replay it with the printed line, then fix the merge or pin the shrunk
// counterexample as a literal it.fails with an explanation. Do not pin the seed back.

import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { mergeBody } from "../../services/eventLog/bodyMergeMoves.js";
import type { BodyMerge } from "../../services/eventLog/bodyMerge.js";
import { baseDoc, doubledLines, mergedFromPieces, renderParagraphs, tagsIn, unwrittenLines, write, writerEdits } from "../helpers/bodyMergeWriters.js";

const SEED = process.env.PROPS_SEED ? Number(process.env.PROPS_SEED) | 0 : Math.floor(Math.random() * 2 ** 31);
// PROPS_RUNS is the shared run count (helpers/propsConfig.ts); unset, this file runs 3000, not the shared 200: one seed per run must find rare cases.
const RUNS = Number(process.env.PROPS_RUNS) > 0 ? Number(process.env.PROPS_RUNS) : 3000;
process.stderr.write(`[bodyMergeProvenance] seed=${SEED} runs=${RUNS} (replay: PROPS_SEED=${SEED} PROPS_RUNS=${RUNS})\n`);

const writers = fc.tuple(baseDoc, writerEdits, writerEdits).map(([doc, x, y]) => ({
  base: renderParagraphs(doc), a: renderParagraphs(write(doc, x, "甲")), b: renderParagraphs(write(doc, y, "乙")),
}));

type Case = { base: string; a: string; b: string };
type Merge = (base: string, incoming: string, current: string) => BodyMerge;

function check(property: (c: Case) => void) {
  try {
    fc.assert(fc.property(writers, property), { seed: SEED, numRuns: RUNS });
  } catch (error) {
    throw new Error(`${error instanceof Error ? error.message : String(error)}\n\nreplay: PROPS_SEED=${SEED} PROPS_RUNS=${RUNS}`, { cause: error });
  }
}

const offered = (r: BodyMerge) => r.merged + r.conflicts.map((c) => c.incoming + c.current).join("");
/** The non-blank lines of the body and of what each conflict left out (its current side), sorted: what the merge puts in
 *  front of the user. A conflict keeps the incoming side in the body, so swapping the writers moves text between the
 *  body and the conflict, never out of this set. */
const offeredLines = (r: BodyMerge) => [r.merged, ...r.conflicts.map((c) => c.current)].join("\n").split("\n").map((l) => l.replace(/\r$/, "")).filter((l) => l.trim() !== "").sort();
/** KNOWN (bodyMergeMoves.test.ts, "known same-line defect"): two writers only adding characters to ONE line can have one
 *  writer's addition cut in two by the other writer's ("乙1" → "乙" + "甲0!" + "1"), every character still there. That is
 *  the same-line rule F03, which the owner chose to keep as it is on 2026-11-22 (option A; decisions-core-sync.md, merge rule 3);
 *  only exactly that is let through: inside one line, the tag's two halves around the other writer's tagged text. */
const cutByOther = (tag: string, text: string) => {
  const other = tag.startsWith("甲") ? "乙" : "甲";
  for (let k = 1; k < tag.length; k++) if (new RegExp(`${tag.slice(0, k)}${other}\\d+[^\\n]*?${tag.slice(k)}`).test(text)) return true;
  return false;
};

describe("mergeBody: every merged line was written by someone", () => {
  it("1. each line of the result is from base or a writer, or one line with both writers' additions", () => {
    check(({ base, a, b }) => {
      for (const [x, y] of [[a, b], [b, a]]) expect(unwrittenLines(base, x!, y!, mergeBody(base, x!, y!).merged)).toEqual([]);
    });
  });

  // FOUND by a fresh seed (520056918, issue #1974's full run; shrunk by fast-check). B presses Enter twice in base's one
  // line and both writers add at the same place; the merged line "乙0很甲0很ad the p" is the MIDDLE piece B split off,
  // with A's addition at that same place: rule F03, the same as when B splits once ("乙0很甲0很ad the paper. 1"). The
  // check only knew a line's first or last piece, so it called the middle one unwritten; it now takes a piece from
  // anywhere in a line and lets no extra character through (mergedFromPieces). The merge did not change.
  it("1, found by seed 520056918: a writer splits the line both writers add to: every merged line is one somebody wrote", () => {
    const cases: Case[] = [
      { base: "Read the paper. 1\n", a: "Re甲0很ad the paper. 1\n", b: "Re\n乙0很ad the p\naper. 1\n" }, // shrunk
      { base: "TODO: follow up 1\n", a: "甲0加的一行。\nTODO甲1（補充）: follow up 1\n", b: "TO乙0 \nokDO: foll\now up 1\n" }, // as found
    ];
    for (const { base, a, b } of cases) {
      const ab = mergeBody(base, a, b), ba = mergeBody(base, b, a);
      expect(ab.clean && ba.clean).toBe(true);
      expect(ba.merged).toBe(ab.merged);
      for (const [x, y, r] of [[a, b, ab], [b, a, ba]] as const) expect(unwrittenLines(base, x, y, r.merged)).toEqual([]);
    }
    expect(mergeBody(cases[0]!.base, cases[0]!.a, cases[0]!.b).merged).toBe("Re\n乙0很甲0很ad the p\naper. 1\n");
  });

  it("1, negative control: the check still finds a line nobody wrote", () => {
    const { base, a, b } = { base: "Read the paper. 1\n", a: "Re甲0很ad the paper. 1\n", b: "Re\n乙0很ad the p\naper. 1\n" };
    // One character nobody typed, and rule 2's splice. (A writer's addition cut short is property 2's to find.)
    expect(unwrittenLines(base, a, b, "Re\n乙0很甲0很ad the pX\naper. 1\n")).toEqual(["乙0很甲0很ad the pX"]);
    expect(unwrittenLines("段落1。\n", "段落1甲0很。\n", "段落1乙0很。\n\n乙1寫的新段落。\n", "段落1乙0很。\n\n乙1寫的新段落甲0很。\n")).toEqual(["乙1寫的新段落甲0很。"]);
    expect(mergedFromPieces("乙0很甲0很ad the p", "Re甲0很ad the paper. 1", "乙0很ad the p")).toBe(true);
    expect(mergedFromPieces("乙0很甲0很ad the p", "Re甲0很ad the paper. 1", "乙1很ad the p")).toBe(false); // "0" after 乙 is nobody's
    expect(mergedFromPieces("甲0很ad the p", "Re甲0很ad the paper. 1", "")).toBe(true);
    expect(mergedFromPieces("甲0ad the p", "Re甲0很ad the paper. 1", "")).toBe(false); // A's run has a gap
  });

  it("2. nothing a writer wrote disappears: it is in the body or in a conflict", () => {
    check(({ base, a, b }) => {
      for (const [x, y] of [[a, b], [b, a]]) {
        const kept = offered(mergeBody(base, x!, y!));
        for (const t of [...tagsIn(a, "甲"), ...tagsIn(b, "乙")]) if (!cutByOther(t, kept)) expect(kept, `${t} is gone`).toContain(t);
      }
    });
  });

  it("3. swapping the writers gives the same clean body, or a conflict both ways", () => {
    check(({ base, a, b }) => {
      const ab = mergeBody(base, a, b), ba = mergeBody(base, b, a);
      expect(ba.clean).toBe(ab.clean);
      if (ab.clean) expect(ba.merged).toBe(ab.merged);
    });
  });

  it("4. no line is held twice", () => {
    check(({ base, a, b }) => {
      for (const [x, y] of [[a, b], [b, a]]) expect(doubledLines(base, x!, y!, mergeBody(base, x!, y!).merged)).toEqual([]);
    });
  });
  it("5. the merge never invents text: every line it offers, the body and each conflict's sides, is one somebody wrote", () => {
    check(({ base, a, b }) => {
      for (const [x, y] of [[a, b], [b, a]]) {
        const r = mergeBody(base, x!, y!);
        expect(unwrittenLines(base, x!, y!, [r.merged, ...r.conflicts.flatMap((c) => [c.incoming, c.current, c.base])].join("\n"))).toEqual([]);
      }
    });
  });

  it("6. swapping the writers offers the same lines: the body with what each conflict left out", () => {
    check(({ base, a, b }) => { expect(offeredLines(mergeBody(base, b, a))).toEqual(offeredLines(mergeBody(base, a, b))); });
  });

  // Negative controls for the properties as a whole: the run's seed and enough runs that each wrong merge is found (they
  // are found within a few hundred cases; rule 2's splice is the rarest, about 1 case in 700, so 20 000 runs miss it with
  // a chance of about e^-28 on any seed).
  const CONTROL_RUNS = Math.max(RUNS, 20_000);
  const fails = (property: (c: Case) => void) => fc.check(fc.property(writers, property), { seed: SEED, numRuns: CONTROL_RUNS }).failed;
  it("5, negative control: rule 2's merge, which splices one writer's addition into the other's new paragraph, fails 5", () => {
    expect(fails(({ base, a, b }) => { expect(unwrittenLines(base, a, b, mergeBody(base, a, b, 2).merged)).toEqual([]); })).toBe(true);
  });
  it("6, negative control: a merge that keeps the incoming side where both wrote, without a conflict, fails 6", () => {
    const keepsIncoming: Merge = (base, x, y) => {
      const r = mergeBody(base, x, y);
      return r.clean && x !== base && y !== base ? { merged: x, clean: true, conflicts: [] } : r;
    };
    expect(fails(({ base, a, b }) => { expect(offeredLines(keepsIncoming(base, b, a))).toEqual(offeredLines(keepsIncoming(base, a, b))); })).toBe(true);
  });
});
