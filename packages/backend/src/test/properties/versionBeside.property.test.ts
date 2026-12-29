// A version a person is offered beside the shown text (services/paragraphUnion.ts noteWith): no paragraph both texts hold is missing from it, and
// none stands in it more often than in one of them, nor in another order than both have it, whatever the two sides dragged, edited, added and deleted (#3623).
import fc from "fast-check";
import { describe, it } from "vitest";
import { inWordsOf, mergeSavedTextByParagraphs } from "../../services/noteMerge/index.js";
import { noteWith, paragraphUnion, withoutRepeats, wordsOfBoth } from "../../services/paragraphUnion.js";
import { fenceScanner } from "@onden/markdown";
import { check } from "../helpers/propsConfig.js";

const PARAGRAPHS = ["Buy milk and bread.", "Pay the rent before noon.", "Homework for algebra.", "Call the dentist.", "Water the plants.", "Return library books."];

type Edit = { kind: "after" | "before" | "add" | "delete" | "drag"; at: number; to: number };
const edits = fc.array(fc.record<Edit>({
  kind: fc.constantFrom("after", "before", "add", "delete", "drag", "drag"), at: fc.nat(20), to: fc.nat(20),
}), { minLength: 1, maxLength: 7 }).chain((all) => fc.constantFrom(all, all.filter((e) => e.kind !== "drag")));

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
      const at = base.map((p) => offered.indexOf(p)).filter((place) => place >= 0);
      // among paragraphs that read alike, which one was edited is a guess
      if (among !== ALIKE && ![...mine, ...theirs].some((e) => e.kind === "drag") && at.some((place, k) => k > 0 && place < at[k - 1]!)) throw new Error(`out of order: ${JSON.stringify({ incoming, current, offered })}`);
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
  it("the version offered has all of what was removed, where it stood, and what the other side did away from there", () => {
    const REPEATED = ["## 作業", PARAGRAPHS[0]!, PARAGRAPHS[1]!, "## 作業", PARAGRAPHS[2]!, "---", PARAGRAPHS[3]!, "---", PARAGRAPHS[4]!];
    const change = fc.record({ first: fc.nat(8), count: fc.integer({ min: 2, max: 4 }), one: fc.nat(3), other: fc.nat(8), changesOther: fc.boolean(), windows: fc.boolean() });
    check(fc.property(fc.constantFrom([PARAGRAPHS, text], [PARAGRAPHS, inItems], [[...PARAGRAPHS.slice(0, 3), ...CODE], fenced], [[...PARAGRAPHS.slice(0, 3), ...CODE], inItems], [REPEATED, text]),
      change, ([base, written], { first, count, one, other, changesOther, windows }) => {
        const words = (i: number) => !/^(?:##|---)/.test(base[i]!);
        const from = Math.min(first, base.length - count), removed = base.map((_, i) => i >= from && i < from + count);
        const at = base.findIndex((_, i) => i >= from + (one % count) && words(i)), changed = changesOther && words(other % base.length) ? other % base.length : -1;
        if (at < 0 || !removed[at] || at === changed) return;
        // one in the middle of what was removed may stay, with more words in it, and so may one next to it: they are no part of the other version, whose stretch this is
        const kept = (i: number) => !removed[i] || i === changed;
        const theirs = base.flatMap((p, i) => (kept(i) ? [i === changed ? `${p} (theirs)` : p] : []));
        const beside = changed >= 0 && base.every((_, i) => removed[i] || !words(i) || i <= Math.min(changed, from) || i >= Math.max(changed, from + count - 1));
        const want = base.map((p, i) => (i === at ? `${p} (mine)` : i === changed && !beside ? `${p} (theirs)` : p));
        const saved = (paragraphs: readonly string[]) => (windows ? written(paragraphs).replaceAll("\n", "\r\n") : written(paragraphs));
        const offered = noteWith(saved(base), saved(base.map((p, i) => (i === at ? `${p} (mine)` : p))), saved(theirs));
        // a heading or divider that stands several times may be told apart from its other copy, and then what is past it is not next to what was removed
        if ((beside ? offered.replace(" (theirs)", "") : offered) !== saved(want)) throw new Error(JSON.stringify({ want: saved(want), theirs: saved(theirs), offered }));
      }));
  });
});

describe("one paragraph rewritten, which the other side joined to the one beside it", () => {
  it("each of the two is in the version offered once, and what was rewritten too", () => {
    const joins = fc.record({ at: fc.nat(4), second: fc.boolean(), by: fc.constantFrom(" ", ", ", "\n", ", and: "), more: fc.constantFrom("", " z1"), list: fc.boolean() });
    check(fc.property(joins, ({ at, second, by, more, list }) => {
      const mine = PARAGRAPHS.map((p, i) => (i === at + Number(second) ? `${p} (mine)` : p));
      const theirs = PARAGRAPHS.flatMap((p, i) => (i === at ? [`${p}${by}${PARAGRAPHS[i + 1]}${more}`] : i === at + 1 ? [] : [p]));
      const written = list ? inItems : text, offered = noteWith(written(PARAGRAPHS), written(mine), written(theirs));
      const times = PARAGRAPHS.map((p) => offered.split(p).length - 1);
      if (times.some((n) => n !== 1) || !offered.includes("(mine)")) throw new Error(JSON.stringify({ mine, theirs, offered }));
    }));
  });
});

/** Short paragraphs, several standing inside one another. */
const WITHIN = ["數學", "數學作業第三題", "作業", "牛奶", "買牛奶和麵包", "考試", "下週有考試"];
/** A paragraph turned into another kind. */
const KINDS = [(p: string) => `\`\`\`\n${p}\n\`\`\``, (p: string) => `$$\n${p}\n$$`, (p: string) => `## ${p}`, (p: string) => `> ${p}`, (p: string) => `| ${p} |\n| --- |`];
/** The paragraphs of a text whose blocks hold no blank line, and the lines of it that stand in a code or formula block. */
const paragraphsOf = (t: string) => t.split("\n\n").map((p) => p.trim()).filter(Boolean);
const inBlocks = (t: string) => {
  const scan = fenceScanner({ math: true });
  return t.split("\n").filter((line) => scan(line) !== "outside");
};

describe("one side joined two paragraphs, the other changed several, added some and turned some into blocks", () => {
  it("with both kept every changed or new paragraph is there as written, no line becomes code, both ways alike, and what was joined is not there again", () => {
    const story = fc.record({
      base: fc.shuffledSubarray(WITHIN, { minLength: 3, maxLength: 5 }), at: fc.nat(3), by: fc.constantFrom(" ", "", ", ", "\n"),
      changes: fc.oneof(fc.constant(Array<string>(5).fill("keep")), fc.array(fc.constantFrom("keep", "keep", "delete", "end", "middle", "kind", "new"), { minLength: 5, maxLength: 5 })),
      kind: fc.nat(KINDS.length - 1), drag: fc.tuple(fc.nat(4), fc.nat(4)), alsoJoins: fc.boolean(), copy: fc.option(fc.nat(4)),
    });
    check(fc.property(story, ({ base, at, by, changes, kind, drag, alsoJoins, copy }) => {
      const first = at % (base.length - 1), pair = `${base[first]}${by}${base[first + 1]}`;
      const joinedIn = (paragraphs: string[], into: string) => paragraphs.flatMap((p, i) => (i === first ? [into] : i === first + 1 ? [] : [p]));
      const joined = joinedIn(base, pair);
      // joined into the very words of another paragraph, there is no telling the two apart
      if (base.includes(pair)) return;
      let other = base.flatMap((p, i) => {
        const word = `z${i}z`, half = Math.ceil(p.length / 2), change = changes[i];
        return change === "delete" ? [] : change === "end" ? [`${p} ${word}`] : change === "middle" ? [`${p.slice(0, half)}${word}${p.slice(half)}`]
          : change === "kind" ? [KINDS[(kind + i) % KINDS.length]!(p)] : change === "new" ? [p, `${word} ${p}`] : [p];
      });
      // both joined the same two, the other with a word changed inside
      if (alsoJoins) other = joinedIn(base, `${base[first]}zz${by}${base[first + 1]}`);
      else other.splice(drag[1] % Math.max(1, other.length), 0, ...other.splice(drag[0] % Math.max(1, other.length), 1));
      // one of the paragraphs written once more, somewhere else: under a heading of its own
      if (copy !== null) other.push("## 別處", "游泳", base[copy % base.length]!);
      const from = text(base), one = text(joined), two = text(other);
      // how often a side wrote a paragraph beyond what both come from: every one of those is kept
      const written = (p: string) => Math.max(0, ...[one, two].map((t) => paragraphsOf(t).filter((q) => q === p).length - Number(base.includes(p))));
      const [ahead, behind] = [[one, two], [two, one]].map(([shown, version]) => withoutRepeats(wordsOfBoth(shown!, [{ text: version!, body: version!, base: from }]), [shown!, version!]));
      const fail = (what: string) => { throw new Error(`${what}: ${JSON.stringify({ from, one, two, ahead, behind })}`); };
      const code = new Set([...inBlocks(one), ...inBlocks(two)]);
      for (const [got, shown, version] of [[ahead!, one, two], [behind!, two, one]] as const) {
        const has = paragraphsOf(got);
        // of what a side wrote beyond the original, all that the two together hold is still there: only originals are taken out
        const beside = (v: string, other: string) => inWordsOf(other, from, noteWith(from, v, other));
        const together = paragraphsOf(paragraphUnion(beside(shown, version), beside(version, shown)));
        for (const p of base) {
          const times = (all: string[]) => all.filter((q) => q === p).length;
          if (times(has) < Math.min(written(p), times(together))) fail(`a copy written is gone: ${p}`);
        }
        for (const p of [...paragraphsOf(one), ...paragraphsOf(two)]) if (!base.includes(p) && !has.includes(p)) fail(`not there as written: ${p}`);
        if (inBlocks(got).some((line) => !code.has(line))) fail("became code");
        // written elsewhere while the original was rewritten in its place: the copy is not the original
        const copied = copy === null ? undefined : base[copy % base.length]!;
        if (copied !== undefined && !alsoJoins && ["end", "middle", "kind"].includes(changes[base.indexOf(copied)]!) && together.includes(copied) && !has.includes(copied)) fail(`the copy beside a rewrite is gone: ${copied}`);
        // dragged or left as it was, nothing new written: what the other side joined is there once
        if (!alsoJoins && copy === null && base.every((_, i) => changes[i] === "keep")) {
          for (const p of [base[first]!, base[first + 1]!]) if (has.includes(p)) fail(`there again: ${p}`);
        }
      }
      // beside the original, a copy the version offered holds is taken once (paragraphUnion goes by the words): how often, then, depends on the side shown
      const held = (t: string) => (copy !== null ? [...new Set(paragraphsOf(t))] : paragraphsOf(t)).sort().join("|");
      if (held(ahead!) !== held(behind!)) fail("the two ways differ");
    }));
  });
});

describe("one side rewrote a paragraph, the other removed it with its neighbours and rewrote others", () => {
  it("with both kept every paragraph is there once, in the words of the side that changed it, and none has become part of a list item", () => {
    const change = fc.record({ first: fc.nat(8), count: fc.integer({ min: 1, max: 3 }), one: fc.nat(3), others: fc.subarray([0, 1, 2, 3, 4, 5]), items: fc.subarray([0, 1, 2, 3, 4, 5]), swapped: fc.boolean() });
    check(fc.property(fc.constantFrom(PARAGRAPHS, ...ALIKE), change, (base, { first, count, one, others, items, swapped }) => {
      const written = (ps: ReadonlyArray<readonly [number, string]>) =>
        `${ps.map(([i, p], k) => `${k === 0 ? "" : items.includes(i) && items.includes(ps[k - 1]![0]) ? "\n" : "\n\n"}${items.includes(i) ? "- " : ""}${p}`).join("")}\n`;
      const from = Math.min(first, base.length - count), removed = (i: number) => i >= from && i < from + count, at = from + (one % count);
      const all = base.map((p, i) => [i, p] as const);
      const mine = written(all.map(([i, p]) => [i, i === at ? `${p} (mine)` : p])), theirs = written(all.flatMap(([i, p]) => (removed(i) ? [] : [[i, others.includes(i) ? `${p} (theirs)` : p] as const])));
      const [shown, other] = swapped ? [mine, theirs] : [theirs, mine];
      const both = wordsOfBoth(shown, [{ text: other, body: other, base: written(all) }]);
      const want = all.map(([i, p]) => `${items.includes(i) ? "- " : ""}${p}${i === at ? " (mine)" : !removed(i) && others.includes(i) ? " (theirs)" : ""}`);
      const got = both.trimEnd().split(/\n\n|\n(?=- )/);
      if ([...got].sort().join("|") !== [...want].sort().join("|")) throw new Error(JSON.stringify({ want, theirs, both }));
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
