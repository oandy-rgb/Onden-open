// A version a person is offered beside the shown text (services/paragraphUnion.ts mergeWholeBlocks): no paragraph both texts hold is missing from it, and
// none stands in it more often than in one of them, whatever the two sides dragged, edited, added and deleted (#3623).
import fc from "fast-check";
import { describe, it } from "vitest";
import { mergeWholeBlocks } from "../../services/paragraphUnion.js";
import { check } from "../helpers/propsConfig.js";

const PARAGRAPHS = ["Buy milk and bread.", "Pay the rent before noon.", "Homework for algebra.", "Call the dentist.", "Water the plants.", "Return library books."];

type Edit = { kind: "after" | "before" | "add" | "delete" | "drag"; at: number; to: number };
const edits = fc.array(fc.record<Edit>({
  kind: fc.constantFrom("after", "before", "add", "delete", "drag", "drag"), at: fc.nat(20), to: fc.nat(20),
}), { minLength: 1, maxLength: 7 });

/** `base` after `done`; every added word is `who` and a number, so no two are alike. */
function edited(base: readonly string[], done: readonly Edit[], who: string): string[] {
  const out = [...base];
  done.forEach(({ kind, at, to }, n) => {
    const word = `${who}${n}`, i = at % Math.max(1, out.length);
    if (kind === "add" || !out.length) out.splice(i, 0, word);
    else if (kind === "after") out[i] += ` ${word}`;
    else if (kind === "before") out[i] = `${word} ${out[i]}`;
    else {
      const [taken] = out.splice(i, 1);
      if (kind === "drag") out.splice(to % (out.length + 1), 0, taken!);
    }
  });
  return out;
}

const text = (paragraphs: readonly string[]) => `${paragraphs.join("\n\n")}\n`;

describe("a version offered beside the shown text", () => {
  it("holds every paragraph both hold, and none more often than either", () => {
    check(fc.property(fc.integer({ min: 2, max: PARAGRAPHS.length }), edits, edits, (size, mine, theirs) => {
      const base = PARAGRAPHS.slice(0, size), incoming = edited(base, mine, "q"), current = edited(base, theirs, "z");
      const offered = mergeWholeBlocks(text(base), text(incoming), text(current));
      for (const p of base) {
        const times = (t: string) => t.split(p).length - 1;
        const [a, b, n] = [times(text(incoming)), times(text(current)), times(offered)];
        if (n > Math.max(a, b)) throw new Error(`more often than in either: ${p}\n${JSON.stringify({ incoming, current, offered })}`);
        if (a && b && !n) throw new Error(`missing: ${p}\n${JSON.stringify({ incoming, current, offered })}`);
      }
    }));
  });
});
