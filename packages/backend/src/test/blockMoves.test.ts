// Which paragraphs a save without a record moved (services/blockMoves/movedParagraphs.ts).
import { describe, expect, it } from "vitest";
import { movedParagraphs } from "../services/blockMoves/movedParagraphs.js";
import { splitUnits } from "../services/eventLog/index.js";
import { PROPS_SEED } from "./helpers/propsConfig.js";
import { random } from "./helpers/replayHistories.js";

const moved = (base: string, side: string) => {
  const b = splitUnits(base).units, s = splitUnits(side).units;
  return movedParagraphs(b, s).map(([i, j]) => { expect(s[j]!.key).toBe(b[i]!.key); return b[i]!.key; });
};
const note = (...paragraphs: string[]) => paragraphs.join("\n\n");

describe("the paragraphs a save without a record moved", () => {
  it("names the one that left its place, not the ones it passed", () => {
    expect(moved(note("甲", "乙", "丙"), note("丙", "甲", "乙"))).toEqual(["丙"]);
    expect(moved(note("甲", "乙", "丙"), note("乙", "丙", "甲"))).toEqual(["甲"]);
  });

  it("of two that swapped, keeps the one later in the base", () => {
    expect(moved(note("甲", "乙"), note("乙", "甲"))).toEqual(["甲"]);
  });

  it("names two blocks moved together", () => {
    expect(moved(note("a", "b", "c", "d", "e"), note("c", "d", "e", "a", "b"))).toEqual(["a", "b"]);
  });

  it("never names a repeated or an edited paragraph", () => {
    expect(moved(note("甲", "乙", "甲"), note("乙", "甲", "甲"))).toEqual([]);
    expect(moved(note("甲", "乙", "丙"), note("丙改", "甲", "乙"))).toEqual([]);
  });

  it("is not moved by paragraphs added or removed around it", () => {
    expect(moved(note("甲", "乙", "丙"), note("新", "甲", "丙"))).toEqual([]);
  });

  it("finds the fewest moves in any order of the paragraphs (PROPS_SEED=<printed seed> replays it)", () => {
    const next = random(PROPS_SEED);
    for (let run = 0; run < 500; run++) {
      const base = Array.from({ length: 1 + next(7) }, (_, i) => `p${i}`);
      const side = [...base];
      for (let k = side.length - 1; k > 0; k--) { const j = next(k + 1); [side[k], side[j]] = [side[j]!, side[k]!]; }
      // The longest run that kept its order, found by trying every subset.
      let kept = 0;
      for (let mask = 0; mask < 1 << side.length; mask++) {
        const some = side.filter((_, i) => mask & (1 << i)).map((p) => base.indexOf(p));
        if (some.every((v, i) => i === 0 || some[i - 1]! < v)) kept = Math.max(kept, some.length);
      }
      expect(moved(note(...base), note(...side)), `run ${run}: ${side.join()}`).toHaveLength(base.length - kept);
    }
  });
});
