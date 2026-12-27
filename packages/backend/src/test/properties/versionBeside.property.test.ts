// A version a person is offered beside the shown text (services/paragraphUnion.ts noteWith): no paragraph both texts hold is missing from it, and
// none stands in it more often than in one of them, whatever the two sides dragged, edited, added and deleted (#3623).
import fc from "fast-check";
import { describe, it } from "vitest";
import { mergeSavedTextByParagraphs } from "../../services/noteMerge/index.js";
import { noteWith } from "../../services/paragraphUnion.js";
import { fenceScanner } from "@onden/markdown";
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
/** The same with the paragraphs that hold a line of CODE as code blocks, and those of FORMULAS as formulas: a blank line and a line that reads as a list item inside. */
const CODE = ["total = price * count", "print(total)", "for row in rows: load(row)", "return rows[0]"];
const FORMULAS = ["area = width * height / 2", "a^2 + b^2 = c^2 + 2ab cos(theta)"];
const fenced = (paragraphs: readonly string[]) => text(paragraphs.map((p) =>
  CODE.some((c) => p.includes(c)) ? `\`\`\`\n# run\n\n${p}\n- 1\n\`\`\`` : FORMULAS.some((f) => p.includes(f)) ? `$$\n${p}\n\n- 1\n$$` : p));
/** The same as list items, those of CODE and FORMULAS standing in the item before them. */
const inItems = (paragraphs: readonly string[]) => `${paragraphs.map((p) => {
  const mark = CODE.some((c) => p.includes(c)) ? "```" : FORMULAS.some((f) => p.includes(f)) ? "$$" : null;
  return mark ? `- item of ${p}\n  ${mark}\n  ${p}\n\n  - 1\n  ${mark}` : `- ${p}`;
}).join("\n")}\n`;
/** The code and formula blocks of a text, each with the list item it stands in. */
function blocksOf(markdown: string): string[] {
  const scan = fenceScanner({ math: true }), blocks: string[][] = [];
  let before = "";
  for (const line of markdown.split("\n")) {
    const at = scan(line);
    if (at === "open") blocks.push(line.startsWith(" ") ? [before] : []);
    if (at !== "outside") blocks.at(-1)!.push(line);
    before = line;
  }
  return blocks.map((lines) => lines.join("\n"));
}

/** Paragraphs that read alike: told apart by a word or two. */
const ALIKE = [
  ["First paragraph.", "Second paragraph.", "Third paragraph.", "Fourth paragraph.", "Fifth paragraph."],
  ["Week 1: read", "Week 2: read", "Week 3: read", "Week 4: read", "Week 5: read"],
  ["第一段文字。", "第二段文字。", "第三段文字。", "第四段文字。", "第五段文字。"],
];

describe("a version offered beside the shown text", () => {
  const holds = (among: ReadonlyArray<readonly string[]>, written: typeof text) =>
    check(fc.property(fc.constantFrom(...among).chain((p) => fc.shuffledSubarray([...p], { minLength: 2 })), edits, edits, fc.boolean(), (base, mine, theirs, windows) => {
      const incoming = edited(base, mine, "q"), current = edited(base, theirs, "z");
      const saved = (t: string) => (windows ? t.replaceAll("\n", "\r\n") : t);
      const offered = noteWith(saved(written(base)), saved(written(incoming)), saved(written(current))).replaceAll("\r\n", "\n");
      const whole = new Set([...blocksOf(written(incoming)), ...blocksOf(written(current))]);
      for (const block of blocksOf(offered)) if (!whole.has(block)) throw new Error(`torn: ${block}\n${JSON.stringify({ incoming, current, offered })}`);
      for (const p of base) {
        const times = (t: string) => t.split(p).length - 1;
        const [a, b, n] = [times(written(incoming)), times(written(current)), times(offered)];
        if (n > Math.max(a, b)) throw new Error(`more often than in either: ${p}\n${JSON.stringify({ incoming, current, offered })}`);
        if (a && b && !n) throw new Error(`missing: ${p}\n${JSON.stringify({ incoming, current, offered })}`);
      }
    }));

  it("holds every paragraph both hold, and none more often than either", () => holds([PARAGRAPHS], text));
  it("the same where some of them are code blocks or formulas, each taken whole", () => holds([[...PARAGRAPHS.slice(0, 3), ...CODE], [...PARAGRAPHS.slice(0, 3), ...FORMULAS]], fenced));
  it("the same where they stand in list items, each kept with its item", () => holds([[...PARAGRAPHS.slice(0, 3), ...CODE], [...PARAGRAPHS.slice(0, 3), ...FORMULAS]], inItems));
  it("the same among paragraphs that read alike", () => holds(ALIKE, text));
});

describe("one paragraph rewritten, which the other side removed in one go with its neighbours", () => {
  it("the version offered has all of what was removed, as its writer had it", () => {
    const run = fc.tuple(fc.nat(5), fc.integer({ min: 2, max: 4 }), fc.nat(5));
    check(fc.property(fc.constantFrom(PARAGRAPHS, [...PARAGRAPHS.slice(0, 2), ...CODE.slice(0, 3), PARAGRAPHS[2]!]), fc.constantFrom(text, fenced, inItems), run, fc.boolean(), (base, written, [first, count, one], windows) => {
      const from = Math.min(first, base.length - count), at = from + (one % count);
      const mine = base.map((p, i) => (i === at ? `${p} (mine)` : p)), theirs = base.filter((_, i) => i < from || i >= from + count);
      const saved = (paragraphs: readonly string[]) => (windows ? written(paragraphs).replaceAll("\n", "\r\n") : written(paragraphs));
      const offered = noteWith(saved(base), saved(mine), saved(theirs));
      if (offered !== saved(mine)) throw new Error(JSON.stringify({ mine: saved(mine), theirs: saved(theirs), offered }));
    }));
  });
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
