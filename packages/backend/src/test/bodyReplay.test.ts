// The Eg-walker replay (services/bodyReplay): what it promises without a reference to compare with. The comparison with the authors'
// implementations and the public editing traces is in docs/research/eg-walker-bench/bench/src/product (npm run test:product there).
import { describe, expect, it } from "vitest";
import { replayMerge, REPLAY_BUDGET } from "../services/bodyReplay/index.js";
import { applyBodyEditOps } from "../spine/bodyEditOps.js";
import { sha256Hex } from "../utils.js";
import { fixedCase, PROPS_SEED } from "./helpers/propsConfig.js";
import { random, randomHistory, RIGHT_ORIGIN_CASE, textOf, type History } from "./helpers/replayHistories.js";

const SEEDS = 600;
const base = { key: "g:0", text: "ab" };
type ReplayEdit = Parameters<typeof replayMerge>[0]["edits"][number];

const edit = (key: string, ops: ReplayEdit["ops"], ...parents: string[]): ReplayEdit => ({ key: `s:${key}`, parents: parents.length ? parents : [base.key], ops });
const shuffled = <T>(list: readonly T[], next: (below: number) => number): T[] => {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = next(i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
};
const loneHalf = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

describe("ties: two writers at one point (docs/decisions/body-insert-order.md)", () => {
  const both = (first: ReplayEdit, second: ReplayEdit) => [textOf(base, [first, second]), textOf(base, [second, first])];

  it("the smaller node id stands on the left, whatever the list order and whatever case it is written in", () => {
    expect(both(edit("n1:9:1", [[1, 0, "AB"]]), edit("n2:1:1", [[1, 0, "CD"]]))).toEqual(["aABCDb", "aABCDb"]);
    expect(both(edit("B:1:1", [[1, 0, "Y"]]), edit("a:1:1", [[1, 0, "X"]]))).toEqual(["aXYb", "aXYb"]);
  });

  it("then the node's own sequence number, then the version's place in its transaction, as numbers", () => {
    expect(both(edit("n:10:1", [[0, 0, "Y"]]), edit("n:9:1", [[0, 0, "X"]]))).toEqual(["XYab", "XYab"]);
    expect(both(edit("n:5:10", [[2, 0, "Y"]]), edit("n:5:9", [[2, 0, "X"]]))).toEqual(["abXY", "abXY"]);
  });

  it("an insert remembers what stood to its right (FugueMax), not only when both neighbours are the same", () => {
    expect(textOf(RIGHT_ORIGIN_CASE.base, RIGHT_ORIGIN_CASE.edits)).toBe("ACDB");
  });

  it("what one writer typed stays together, typed forwards or backwards", () => {
    const forwards = [edit("n1:1:1", [[1, 0, "1"]]), edit("n1:2:1", [[2, 0, "2"]], "s:n1:1:1"), edit("n1:3:1", [[3, 0, "3"]], "s:n1:2:1")];
    const backwards = [edit("n2:1:1", [[1, 0, "z"]]), edit("n2:2:1", [[1, 0, "y"]], "s:n2:1:1"), edit("n2:3:1", [[1, 0, "x"]], "s:n2:2:1")];
    expect(textOf(base, [...forwards, ...backwards])).toBe("a123xyzb");
    expect(textOf(base, [...backwards, ...forwards])).toBe("a123xyzb");
  });
});

describe("deletes", () => {
  it("two writers removing overlapping ranges remove each character once; what was typed inside stays", () => {
    const b = { key: "g:0", text: "0123456789" };
    const edits = [edit("a:1:1", [[2, 5, ""]]), edit("b:1:1", [[4, 5, ""]]), edit("c:1:1", [[5, 0, "new"]])];
    expect(textOf(b, edits)).toBe("01new9");
  });

  it("an emoji both removed, with words typed either side of it", () => {
    const b = { key: "g:0", text: "中😀文" };
    const edits = [edit("a:1:1", [[1, 2, "甲"]]), edit("b:1:1", [[1, 2, "乙"]])];
    expect(textOf(b, edits)).toBe("中甲乙文");
  });

  it("a version with several places reads all positions from its parent's text", () => {
    const b = { key: "g:0", text: "abcdef" };
    expect(textOf(b, [edit("a:1:1", [[0, 1, "AA"], [2, 2, ""], [6, 0, "!"]])])).toBe("AAbef!");
  });
});

const replayed = (history: History) => ({ ...history, text: textOf(history.base, history.edits) });

// Fresh histories each run (PROPS_SEED=<printed seed> replays them).
describe(`random histories of two to four writers (${SEEDS} of them)`, () => {
  const histories = Array.from({ length: SEEDS }, (_, i) => replayed(randomHistory(PROPS_SEED + i)));

  it("the histories do branch, merge, overlap their deletes and use emoji", () => {
    const concurrent = histories.filter((h) => h.edits.filter((e) => e.parents.includes(h.base.key)).length > 1);
    expect(concurrent.length).toBeGreaterThan(SEEDS / 2);
    expect(histories.filter((h) => h.edits.some((e) => e.parents.length > 1)).length).toBeGreaterThan(SEEDS / 4);
    const overlapping = histories.filter((h) => {
      const removed = h.edits.flatMap((e) => e.ops.flatMap(([pos, del]) => [...e.before.slice(pos, pos + del)]));
      return new Set(removed).size < removed.length;
    });
    expect(overlapping.length).toBeGreaterThan(SEEDS / 10);
    expect(histories.filter((h) => /\p{Extended_Pictographic}/u.test(h.text)).length).toBeGreaterThan(SEEDS / 2);
  });

  it("the order of the list does not matter", () => {
    const next = random(PROPS_SEED);
    for (const h of histories) for (let k = 0; k < 3; k++) expect(textOf(h.base, shuffled(h.edits, next))).toBe(h.text);
  });

  it("holds every character nobody removed, once, and no other", () => {
    for (const h of histories) {
      const expected = new Set([...h.base.text, ...h.edits.flatMap((e) => e.ops.flatMap((op) => [...op[2]]))]);
      for (const e of h.edits) for (const [pos, del] of e.ops) for (const c of e.before.slice(pos, pos + del)) expected.delete(c);
      // "\n" is the one character used more than once.
      const found = [...h.text].filter((c) => c !== "\n");
      expect(found.sort()).toEqual([...expected].filter((c) => c !== "\n").sort());
      expect(h.text).not.toMatch(loneHalf);
    }
  });

  it("keeps the order every writer saw", () => {
    for (const h of histories) {
      const at = new Map([...h.text].map((c, i) => [c, i]));
      for (const e of h.edits) {
        const positions = [...e.after].filter((c) => c !== "\n" && at.has(c)).map((c) => at.get(c)!);
        expect(positions, e.key).toEqual([...positions].sort((a, b) => a - b));
      }
    }
  });

  it("any version on the way is its own writer's text: a replay can start and stop anywhere", () => {
    for (const h of histories.slice(0, 100)) {
      const byKey = new Map(h.edits.map((e) => [e.key, e]));
      for (const e of h.edits) {
        const ancestors = new Set<string>();
        const walk = (key: string) => {
          const found = byKey.get(key);
          if (!found || ancestors.has(key)) return;
          ancestors.add(key);
          found.parents.forEach(walk);
        };
        walk(e.key);
        expect(textOf(h.base, h.edits.filter((x) => ancestors.has(x.key)))).toBe(e.after);
      }
    }
  });

});

// The rule cannot change once edits are stored: positions are measured in the text it produced. These texts were compared with the reference
// implementation and diamond-types; a change that moves them is a change of rule, not a refactor.
describe("the rule as it was fixed", () => {
  it("gives the same texts it gave when the rule was fixed", () => {
    const texts = Array.from({ length: SEEDS }, (_, i) => replayed(randomHistory(fixedCase(i + 1, "the histories whose texts are pinned below"))).text);
    expect(sha256Hex(JSON.stringify(texts))).toBe("12999afc717285e60bda35453663887ab41faf8d71de88993a2a9fc8472454e5");
  });
});

describe("a single line of history is just the edits applied in turn", () => {
  it("over a long chain", () => {
    const next = random(PROPS_SEED);
    let text = "起點 start";
    const chainBase = { key: "g:0", text };
    const edits: ReplayEdit[] = [];
    for (let i = 1; i <= 800; i++) {
      const pos = next(text.length + 1);
      const del = text.length > 40 ? next(Math.min(3, text.length - pos) + 1) : 0;
      const ops: ReplayEdit["ops"] = [[pos, del, del === 0 || next(2) ? "字x" : ""]];
      text = applyBodyEditOps(text, ops)!;
      edits.push({ key: `s:n:${i}:1`, parents: [i === 1 ? chainBase.key : `s:n:${i - 1}:1`], ops });
    }
    expect(textOf(chainBase, edits)).toBe(text);
  });
});

describe("refusals", () => {
  const reason = (edits: ReplayEdit[], b = base, budget = REPLAY_BUDGET) => {
    const result = replayMerge({ base: b, edits }, budget);
    return result.ok ? result.text : result.reason;
  };

  it("an edit that does not fit its parent's text", () => {
    expect(reason([edit("a:1:1", [[3, 0, "x"]])])).toBe("edit_unsound");
    expect(reason([edit("a:1:1", [[1, 2, ""]])])).toBe("edit_unsound");
    expect(reason([edit("a:1:1", [[1, 0, "x"]]), edit("a:2:1", [[9, 0, "y"]], "s:a:1:1")])).toBe("edit_unsound");
  });

  it("an edit that cuts a character in two, or inserts half of one", () => {
    const b = { key: "g:0", text: "😀x" };
    for (const ops of [[[1, 0, "y"]], [[1, 2, ""]], [[0, 1, ""]], [[0, 0, "\ud83d"]]] as ReplayEdit["ops"][]) expect(reason([edit("a:1:1", ops)], b), JSON.stringify(ops)).toBe("edit_unsound");
  });

  it("a history that is not one", () => {
    expect(reason([edit("a:1:1", [], "s:gone:1:1")])).toBe("edit_unsound");
    expect(reason([edit("a:1:1", [], "s:a:2:1"), edit("a:2:1", [], "s:a:1:1")])).toBe("edit_unsound");
    expect(reason([{ key: "g:other", parents: [base.key], ops: [] }])).toBe("edit_unsound");
    expect(reason([{ key: "s:a:1:1", parents: [], ops: [] }])).toBe("edit_unsound");
    expect(reason([edit("a:1:1", []), edit("A:1:1", [])])).toBe("edit_unsound");
    expect(reason([edit("a:1:1", []), edit("a:1:1", [])])).toBe("edit_unsound");
  });

  it("rows read from the database that are not edits at all, without throwing", () => {
    for (const broken of [{ ops: null }, { ops: undefined }, { ops: "x" }, { parents: null }, { parents: undefined }]) {
      expect(reason([{ ...edit("a:1:1", []), ...broken } as unknown as ReplayEdit]), JSON.stringify(broken)).toBe("edit_unsound");
    }
  });

  it("the reason does not depend on where in the list the bad edit stands", () => {
    const many = Array.from({ length: REPLAY_BUDGET.steps }, (_, i) => edit(`a:${i + 1}:1`, [[0, 0, "x"]]));
    const bad = edit("b:1:1", [[0, 0, ""]]);
    expect([reason([bad, ...many]), reason([...many, bad])]).toEqual(["edit_unsound", "edit_unsound"]);
  });

  it("work over the budget is refused before it is done", () => {
    const many = Array.from({ length: REPLAY_BUDGET.steps / 2 + 1 }, (_, i) => edit(`a:${i + 1}:1`, [[0, 0, "x"]]));
    expect(reason(many)).toBe("too_large");
    expect(reason(many.slice(1))).toHaveLength(base.text.length + many.length - 1);
    expect(reason([edit("a:1:1", [[0, 0, "x".repeat(10)]])], base, { steps: 10, characters: 11 })).toBe("too_large");
    expect(reason([], { key: "g:0", text: "x".repeat(REPLAY_BUDGET.characters + 1) })).toBe("too_large");
  });

  it("no edits: the base", () => {
    expect(reason([])).toBe("ab");
  });
});
