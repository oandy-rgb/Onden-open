import { Text } from "@codemirror/state";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { PROPS_RUNS, PROPS_SEED } from "../../test/helpers/propsConfig";
import { typedBehind } from "./typedBehind";

/** An editor going on from `start` while the record holds `truth`, one text at a time; `arrive` puts a line into the record. */
function behindEditor(start: string, truth: string) {
  let behind: Parameters<typeof typedBehind>[0] = null;
  let shown = start;
  let text = truth;
  return {
    get shown() { return shown; },
    get record() { return text; },
    type(next: string) {
      const moved = typedBehind(behind, shown, next, text);
      text = moved.edit.apply(Text.of(text.split("\n"))).toString();
      behind = moved.behind;
      shown = next;
      expect(behind).toMatchObject({ at: next, to: text });
    },
    arrive(line: string, place: number) {
      const lines = text ? text.split("\n") : [];
      text = lines.toSpliced(place % (lines.length + 1), 0, line).join("\n");
    },
  };
}
/** What the record holds after the editor went through `steps` while the record held `truth`. */
function held(truth: string, [start, ...steps]: string[]): string {
  const editor = behindEditor(start!, truth);
  steps.forEach((step) => editor.type(step));
  return editor.record;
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

  it("words typed on an empty line the record has not got are a line of their own", () => {
    expect(held("B", ["B1\n", "B1\n<", "B1\n<x", "B1\n<", "B1\n", "B1\ny"])).toBe("B\ny");
    expect(held("a\nb", ["a\n\nc", "a\nx\nc"])).toBe("a\nx\nb");
  });
  it("several lines added at once leave every line of the record whole", () => {
    const before = "1\n- [ ] b\nA\nA\nS1";
    expect(held("B1\n- [ ] a\n- [ ] a\nA1", [before, "<2>\n1\n<1>\n- [ ] b\n<0>\nA\nA\nS1"])).toBe("<2>\nB1\n- [ ] a\n- [ ] a\nA1\n<1>\n<0>");
  });
  it("an empty record that gets a line after Enter was pressed: what is typed then is not joined to it", () => {
    const editor = behindEditor("M1", "");
    editor.type("M1\n");
    editor.arrive("M2", 0);
    editor.type("M1\n<x>");
    expect(editor.record).toBe("<x>\nM2");
  });

  // Empty lines among them, each way a line gets typed, and lines reaching the record between the new line and its words.
  const anyLine = fc.constantFrom("A1", "B1", "S1", "A11", "- [ ] a", "- [ ] b", "");
  const anyText = fc.array(anyLine, { maxLength: 5 });
  const op = fc.record({ how: fc.constantFrom("between", "empty", "many"), place: fc.nat(20), arrives: fc.option(fc.nat(9)) });
  it("a line typed is a line of its own, and the record's lines are all there, whole", () => {
    fc.assert(fc.property(anyText, anyText, fc.array(op, { minLength: 1, maxLength: 3 }), (before, truth, ops) => {
      const editor = behindEditor(before.join("\n"), truth.join("\n"));
      const typed: string[] = [], arrived: string[] = [];
      ops.forEach(({ how, place, arrives }, n) => {
        const lines = editor.shown.split("\n");
        const name = `<${n}>`;
        if (how === "many") {
          const other = `<${n}b>`;
          editor.type(lines.toSpliced(place % (lines.length + 1), 0, name).toSpliced((place * 7) % (lines.length + 1), 0, other).join("\n"));
          typed.push(name, other);
          return;
        }
        // "empty": an empty line there already; "between": Enter first
        const at = how === "empty" ? lines.indexOf("") : place % (lines.length + 1);
        if (at < 0) return;
        if (how === "between") editor.type(lines.toSpliced(at, 0, "").join("\n"));
        if (arrives !== null) { arrived.push(`M${n}`); editor.arrive(`M${n}`, arrives); }
        [...name].forEach((_, i) => editor.type(editor.shown.split("\n").with(at, name.slice(0, i + 1)).join("\n")));
        typed.push(name);
      });
      const got = editor.record.split("\n");
      expect(got.filter((l) => l.startsWith("<")).toSorted()).toEqual(typed.toSorted());
      expect(got.filter((l) => l && !/^[<M]/.test(l))).toEqual(truth.filter(Boolean));
      expect(got.filter((l) => l.startsWith("M")).toSorted()).toEqual(arrived.toSorted());
    }), { seed: PROPS_SEED, numRuns: Math.max(500, PROPS_RUNS) });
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
