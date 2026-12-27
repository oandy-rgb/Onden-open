// A version a person is offered beside the shown text (services/paragraphUnion.ts noteWith): no paragraph both texts hold is missing from it, and
// none stands in it more often than in one of them, whatever the two sides dragged, edited, added and deleted (#3623).
import fc from "fast-check";
import { describe, it } from "vitest";
import { mergeSavedTextByParagraphs } from "../../services/noteMerge/index.js";
import { noteWith } from "../../services/paragraphUnion.js";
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
/** The same with the paragraphs that hold a line of CODE as code blocks, a blank line inside. */
const CODE = ["total = price * count", "print(total)", "for row in rows: load(row)", "return rows[0]"];
const fenced = (paragraphs: readonly string[]) => text(paragraphs.map((p) => (CODE.some((c) => p.includes(c)) ? `\`\`\`\n# run\n\n${p}\n\`\`\`` : p)));

/** Paragraphs that read alike: told apart by a word or two. */
const ALIKE = [
  ["First paragraph.", "Second paragraph.", "Third paragraph.", "Fourth paragraph.", "Fifth paragraph."],
  ["Week 1: read", "Week 2: read", "Week 3: read", "Week 4: read", "Week 5: read"],
  ["第一段文字。", "第二段文字。", "第三段文字。", "第四段文字。", "第五段文字。"],
];

describe("a version offered beside the shown text", () => {
  const holds = (among: ReadonlyArray<readonly string[]>, written: typeof text) =>
    check(fc.property(fc.constantFrom(...among).chain((p) => fc.shuffledSubarray([...p], { minLength: 2 })), edits, edits, (base, mine, theirs) => {
      const incoming = edited(base, mine, "q"), current = edited(base, theirs, "z");
      const offered = noteWith(written(base), written(incoming), written(current));
      for (const p of base) {
        const times = (t: string) => t.split(p).length - 1;
        const [a, b, n] = [times(written(incoming)), times(written(current)), times(offered)];
        if (n > Math.max(a, b)) throw new Error(`more often than in either: ${p}\n${JSON.stringify({ incoming, current, offered })}`);
        if (a && b && !n) throw new Error(`missing: ${p}\n${JSON.stringify({ incoming, current, offered })}`);
      }
    }));

  it("holds every paragraph both hold, and none more often than either", () => holds([PARAGRAPHS], text));
  it("the same where some of them are code blocks, each taken whole", () => holds([[...PARAGRAPHS.slice(0, 3), ...CODE]], fenced));
  it("the same among paragraphs that read alike", () => holds(ALIKE, text));
});

const HOW = [
  (p: string, w: string) => `${p} ${w}`, (p: string, w: string) => `${w} ${p}`, (p: string, w: string) => `${p.slice(0, Math.ceil(p.length * 0.6))}${w}`,
  (p: string, w: string) => p.replace(/.$/, `, ${w}.`), (p: string, w: string) => `${p.slice(0, 3)}${w}${p.slice(5)}`,
];

describe("one paragraph both sides changed, among others that read alike", () => {
  it("only that one is asked about, and what either side did elsewhere stays in the text", () => {
    const how = fc.constantFrom(...HOW);
    check(fc.property(fc.constantFrom(...ALIKE), fc.shuffledSubarray([0, 1, 2, 3, 4], { minLength: 3, maxLength: 3 }), how, how, how, how, (base, [both, mine, theirs], a, b, c, d) => {
      const sent = [...base], held = [...base];
      sent[both!] = a(base[both!]!, "qa");
      held[both!] = b(base[both!]!, "zb");
      sent[mine!] = c(base[mine!]!, "qc");
      held[theirs!] = d(base[theirs!]!, "zd");
      const want = [...sent];
      want[theirs!] = held[theirs!]!;
      const got = mergeSavedTextByParagraphs(text(base), text(sent), text(held), undefined);
      if (got.merged !== text(want) || got.conflicts.length !== 1) throw new Error(JSON.stringify({ sent, held, got: got.merged, conflicts: got.conflicts.length }));
    }));
  });
});
