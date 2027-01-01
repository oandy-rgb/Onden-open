import { Text } from "@codemirror/state";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { PROPS_RUNS, PROPS_SEED } from "../../test/helpers/propsConfig";
import { typedBehind } from "./typedBehind";

/** What the record holds after the editor went through `steps` while the record held `truth`. */
function held(truth: string, steps: string[]): string {
  let behind: Parameters<typeof typedBehind>[0] = null;
  let text = truth;
  steps.reduce((before, after) => {
    const moved = typedBehind(behind, before, after, text);
    text = moved.edit.apply(Text.of(text.split("\n"))).toString();
    behind = moved.behind;
    expect(behind).toMatchObject({ at: after, to: text });
    return after;
  });
  return text;
}

describe("typing on a text the record has moved on from", () => {
  it("a line added after one that is the last line of the record stays a line", () => {
    expect(held("B5\nS1", ["S1\nB1", "S1\nB8\nB1"])).toBe("B5\nS1\nB8");
  });
  it("a line added between two that were written over by one", () => {
    expect(held("R1", ["P1\nQ1", "P1\nnew\nQ1"])).toBe("R1\nnew");
  });
  it("typed letter by letter, and a letter taken back", () => {
    expect(held("B5\nS1", ["S1\nB1", "S1\n\nB1", "S1\na\nB1", "S1\nax\nB1", "S1\na\nB1", "S1\nab\nB1"])).toBe("B5\nS1\nab");
  });
  it("a new last line, and letters at the end of the last line", () => {
    expect(held("top\none\nmore", ["one", "one\n", "one\nx", "one\nxy"])).toBe("top\none\nmore\nxy");
    expect(held("top\none", ["one", "one!"])).toBe("top\none!");
  });
  it("the last line deleted: nothing of the lines around it goes with it", () => {
    expect(held("one\ntwo\nthree", ["one\ntwo", "one"])).toBe("one\nthree");
    expect(held("zero\none\ntwo", ["one\ntwo", "one"])).toBe("zero\none");
    expect(held("one\ntwo more", ["one\ntwo", "one"])).toBe("one\n more");
  });
  it("everything deleted, and typed anew", () => {
    expect(held("one\ntwo", ["one", "", "a"])).toBe("two\na");
    expect(held("", ["one", "one\ntwo"])).toBe("two");
  });
  it("words typed in an empty note, where the record has words already, are a line of their own", () => {
    expect(held("one", ["", "a", "ab"])).toBe("one\nab");
  });

  // Lines share letters and endings on purpose: that is where a difference by letters cuts a line in two.
  const line = fc.tuple(fc.constantFrom("A", "B", "S"), fc.constantFrom("1", "2", "11")).map((p) => p.join(""));
  const text = fc.array(line, { maxLength: 5 });
  it("lines added one after another stay whole, and so does every line the record has", () => {
    fc.assert(fc.property(text, text, fc.array(fc.nat(9), { minLength: 1, maxLength: 4 }), (before, truth, places) => {
      const steps = [before];
      places.forEach((place, i) => {
        const now = steps.at(-1)!;
        steps.push(now.toSpliced(place % (now.length + 1), 0, `new ${i}`));
      });
      const got = held(truth.join("\n"), steps.map((s) => s.join("\n"))).split("\n");
      expect(got.filter((l) => !l.startsWith("new"))).toEqual(truth);
      expect(got.filter((l) => l.startsWith("new")).toSorted()).toEqual(places.map((_, i) => `new ${i}`));
    }), { seed: PROPS_SEED, numRuns: Math.max(500, PROPS_RUNS) });
  });

  // Any texts and any typing, line breaks and deletions among them (`held` also checks what each call hands to the next).
  const letters = fc.array(fc.constantFrom("a", "b", "😀", "\n"), { maxLength: 8 }).map((l) => l.join(""));
  it("a letter typed is there once, in whatever the record holds by then", () => {
    fc.assert(fc.property(letters, letters, fc.array(fc.tuple(fc.nat(20), fc.boolean()), { minLength: 1, maxLength: 6 }), (before, truth, keys) => {
      const steps = [[...before]];
      keys.forEach(([at, back], i) => {
        const now = steps.at(-1)!;
        const own = back ? now.findIndex((c) => c === "a" || c === "b" || c === "\n") : -1;
        steps.push(own < 0 ? now.toSpliced(at % (now.length + 1), 0, String(i)) : now.toSpliced(own, 1));
      });
      const got = held(truth, steps.map((s) => s.join("")));
      expect([...got.replace(/\D/gu, "")].toSorted()).toEqual(steps.at(-1)!.filter((c) => /\d/.test(c)).toSorted());
      expect(got.isWellFormed()).toBe(true);
    }), { seed: PROPS_SEED, numRuns: Math.max(500, PROPS_RUNS) });
  });
});
