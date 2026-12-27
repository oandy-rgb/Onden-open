// The paragraph merge (services/noteMerge/compose.ts, eg-walker-step3-2026-12-24 §2) on random writers, and the two switches while off.
// Replay a red run: NOTE_MERGE_SEED=<n>.
import { beforeAll, afterAll, describe, expect, it, vi } from "vitest";
import { composeParagraphs } from "../services/noteMerge/compose.js";
import { mergeHeads, mergeSavedText, notesHistoryMayChange } from "../services/noteMerge/index.js";
import { SAVE_MERGES_BY_PARAGRAPH } from "../services/noteMerge/switches.js";
import { shownBodyOf } from "../spine/stampedMerge/index.js";
import type { Unit } from "../spine/stampedMerge/unit.js";
import { sha256Hex } from "../utils.js";
import { mergeBody } from "../services/eventLog/index.js";
import { splitUnits } from "../services/eventLog/bodyMergeMoves.js";
import { makeRng, type Rng } from "./helpers/distSim/rng.js";
import { seedFrom } from "./helpers/propsConfig.js";

type MergeSide = Parameters<typeof composeParagraphs>[1][number];
/** The build that went back to lines (eg-walker-step3 §6): the next rule, and saves switched off. As shipped otherwise. */
const back = vi.hoisted(() => ({ on: false }));
vi.mock("../services/eventLog/bodyMerge.js", async (original) => {
  const real = await original<typeof import("../services/eventLog/bodyMerge.js")>();
  return { ...real, get CURRENT_BODY_MERGE_RULE() { return real.CURRENT_BODY_MERGE_RULE + (back.on ? 1 : 0); } };
});
vi.mock("../services/noteMerge/switches.js", async (original) => {
  const real = await original<typeof import("../services/noteMerge/switches.js")>();
  return { ...real, get SAVE_MERGES_BY_PARAGRAPH() { return !back.on && real.SAVE_MERGES_BY_PARAGRAPH; } };
});

const SEED = seedFrom("NOTE_MERGE_SEED");
const RUNS = 1500;

type Para = { id: number; words: string[] };
/** `after`: the base paragraph each added paragraph follows (-1: none); `kept`: the base paragraphs still there. */
type Written = { text: string; typed: string[]; after: number[]; kept: Set<number>; touched: Set<number> };
const render = (paras: Para[]) => paras.map((p) => p.words.join(" ")).join("\n\n") + "\n";
const baseOf = (rng: Rng): Para[] => Array.from({ length: 1 + rng.int(5) }, (_, i) => ({ id: i, words: [`段${i}甲`, `段${i}乙`, `段${i}丙`] }));

/** One writer's edits of `base`: words added to a paragraph, paragraphs added, paragraphs deleted. */
function write(rng: Rng, base: Para[], who: string): Written {
  const paras = base.map((p) => ({ id: p.id, words: [...p.words] }));
  const typed: string[] = [], touched = new Set<number>();
  for (let step = 0, n = 0; step < 1 + rng.int(3); step++) {
    const word = `${who}${n++}新`;
    const at = rng.int(paras.length || 1);
    const kind = rng.next();
    if (kind < 0.55 && paras[at]) {
      paras[at]!.words.splice(rng.int(paras[at]!.words.length + 1), 0, word);
      typed.push(word);
      if (paras[at]!.id >= 0) touched.add(paras[at]!.id);
    } else if (kind < 0.85) {
      const gap = rng.int(paras.length + 1);
      paras.splice(gap, 0, { id: -1, words: [word, `${word}尾`] });
      typed.push(word);
    } else if (paras.length > 1 && paras[at]!.id >= 0) {
      touched.add(paras[at]!.id);
      paras.splice(at, 1);
    }
  }
  const after = paras.flatMap((p, i) => (p.id >= 0 ? [] : [[...paras.slice(0, i)].reverse().find((o) => o.id >= 0)?.id ?? -1]));
  const kept = new Set(paras.filter((p) => p.id >= 0).map((p) => p.id));
  return { text: render(paras), typed: typed.filter((w) => render(paras).includes(w)), after, kept, touched };
}

function round(i: number, writers: number) {
  const rng = makeRng(SEED + i);
  const paras = baseOf(rng);
  const base = render(paras);
  const written = Array.from({ length: writers }, (_, w) => write(rng, paras, `${"ABCD"[w]}`));
  const sides: MergeSide[] = written.map((w, k) => ({ writer: { origin: `n${k}`, seq: 1 + rng.int(3) }, text: w.text }));
  return { rng, base, written, sides, where: `NOTE_MERGE_SEED=${SEED} run ${i}` };
}
const overlap = (a: Set<number>, b: Set<number>) => [...a].some((x) => b.has(x));
/** Both added at one point: no base paragraph both kept stands between the two places. */
const samePoint = (a: Written, b: Written) => {
  const point = (at: number) => Math.max(-1, ...[...a.kept].filter((id) => b.kept.has(id) && id <= at));
  return overlap(new Set(a.after.map(point)), new Set(b.after.map(point)));
};
/** Whether `merged` keeps the paragraphs of `writer`'s text in the writer's order (each paragraph told by its first base or added word). */
function keepsOrderOf(merged: string, writer: Written): boolean {
  const names = writer.text.trimEnd().split("\n\n").map((p) => /段\d+甲|[A-D]\d+新尾/.exec(p)?.[0]).filter((n): n is string => !!n);
  const at = names.map((n) => merged.indexOf(n)).filter((i) => i >= 0);
  return at.every((pos, i) => i === 0 || at[i - 1]! < pos);
}
const paragraphsOf = (text: string) => splitUnits(text).units.map((u) => u.key).sort();

describe("the paragraph merge", () => {
  it("2 to 4 writers: no typed word is lost unless a conflict shows it, none is doubled, and a clean merge is the same in any order", () => {
    let answered = 0, conflicted = 0;
    for (let i = 0; i < RUNS; i++) {
      const writers = 2 + (i % 3);
      const { rng, base, written, sides, where } = round(i, writers);
      const r = composeParagraphs(base, sides);
      if (!r) continue;
      answered++;
      const shownOrSaid = [r.merged, ...r.conflicts.flatMap((c) => [c.incoming, c.current])].join("\n");
      // two writers who added at one place may both be told apart only by the conflict: every word is in the text or a conflict names its paragraph
      for (const w of written) for (const word of w.typed) {
        const lost = !shownOrSaid.includes(word);
        expect(lost && !(r.conflicts.length > 0 && overlap(w.touched, new Set(written.flatMap((o) => (o === w ? [] : [...o.touched]))))), `${where}: ${word} is gone\n${r.merged}`).toBe(false);
      }
      for (const w of written.flatMap((x) => x.typed)) expect(r.merged.split(w + " ").length + r.merged.split(w + "\n").length, `${where}: ${w} twice\n${r.merged}`).toBeLessThanOrEqual(3);
      if (r.conflicts.length > 0) { conflicted++; continue; }
      const shuffled = [...sides].sort(() => rng.next() - 0.5);
      expect(composeParagraphs(base, shuffled)?.merged, where).toBe(r.merged);
    }
    expect(answered, `NOTE_MERGE_SEED=${SEED}`).toBeGreaterThan(RUNS / 2);
    expect(conflicted, `NOTE_MERGE_SEED=${SEED}`).toBeGreaterThan(0);
  });

  it("two writers who change different paragraphs: the line merge's text, but for the order of what both added at one point", () => {
    let same = 0, reordered = 0, stricter = 0, misplaced = 0;
    for (let i = 0; i < RUNS; i++) {
      const { base, written, sides, where } = round(i, 2);
      const lines = mergeBody(base, sides[0]!.text, sides[1]!.text);
      const r = composeParagraphs(base, sides);
      if (!r || !lines.clean) continue;
      const [a, b] = written as [Written, Written];
      if (!r.clean) {
        // the one place it says no where the line merge said yes: both changed one paragraph
        expect(overlap(a.touched, b.touched), `${where}: a conflict without a paragraph both changed`).toBe(true);
        stricter++;
        continue;
      }
      expect(paragraphsOf(r.merged), where).toEqual(paragraphsOf(lines.merged));
      expect(keepsOrderOf(r.merged, a) && keepsOrderOf(r.merged, b), `${where}: a writer's paragraphs out of order\n${r.merged}`).toBe(true);
      // the line merge sometimes puts an added paragraph on the wrong side of one the other writer edited: there the two differ, and the line merge is wrong
      if (!keepsOrderOf(lines.merged, a) || !keepsOrderOf(lines.merged, b)) misplaced++;
      else if (samePoint(a, b)) reordered += r.merged === lines.merged ? 0 : 1;
      else { expect(r.merged, `${where}\nbase:\n${base}\nA:\n${a.text}\nB:\n${b.text}`).toBe(lines.merged); same++; }
    }
    expect(same, `NOTE_MERGE_SEED=${SEED}`).toBeGreaterThan(RUNS / 10);
    expect(stricter + reordered, `NOTE_MERGE_SEED=${SEED}`).toBeGreaterThan(0);
    console.log(`[note-merge] of ${RUNS}: same text ${same}, order at a shared point ${reordered}, conflict only by paragraphs ${stricter}, line merge misplaced ${misplaced}`);
  });

  const two = (base: string, x: string, y: string) => composeParagraphs(base, [{ writer: { origin: "b", seq: 1 }, text: x }, { writer: { origin: "a", seq: 1 }, text: y }]);
  const BASE = "一段。\n\n二段。\n\n三段。\n";

  it("identical changes are not doubled: a paragraph changed alike, and a paragraph both added at one point", () => {
    const x = "一段改。\n\n新的。\n\n二段。\n\n三段。\n";
    const y = "一段改。\n\n新的。\n\n二段。\n\n三段改。\n";
    expect(two(BASE, x, y)).toEqual({ merged: "一段改。\n\n新的。\n\n二段。\n\n三段改。\n", clean: true, conflicts: [] });
  });

  it("one paragraph changed two ways: the first side's paragraph, the other in the conflict, everything else merged", () => {
    const r = two(BASE, "一段甲改。\n\n二段。\n\n三段。\n", "一段。乙加\n\n二段。\n\n三段乙。\n");
    expect(r?.merged).toBe("一段甲改。\n\n二段。\n\n三段乙。\n");
    expect(r?.conflicts).toEqual([{ base: "一段。\n", incoming: "一段甲改。\n", current: "一段。乙加\n", before: "", after: "\n" }]);
  });

  it("deleting a paragraph the other edited is a conflict", () => {
    expect(two(BASE, "一段。\n\n三段。\n", "一段。\n\n二段改。\n\n三段。\n")?.conflicts).toEqual([{ base: "二段。\n\n", incoming: "", current: "二段改。\n\n", before: "\n", after: "三段。\n" }]);
  });

  // Two neighbouring paragraphs rewritten beyond recognition still stand one for one: the one the other writer did not touch is taken, the other is a conflict.
  it("a paragraph rewritten together with its neighbour is not shown twice beside the other writer's version of it", () => {
    const rewritten = "Totally new opening.\n\n另一個完全不同的句子。\n\n三段。\n";
    const r = two(BASE, "一段。\n\n乙的二段。\n\n三段。\n", rewritten);
    expect(r?.clean).toBe(false);
    expect(r?.merged).toBe("Totally new opening.\n\n乙的二段。\n\n三段。\n");
    // nobody else touched them: the rewrite stands
    expect(two(BASE, "一段。\n\n二段。\n\n三段改。\n", rewritten)?.merged).toBe("Totally new opening.\n\n另一個完全不同的句子。\n\n三段改。\n");
  });

  // What the inbox needs to put the other text back (frontend lib/bodyConflict.ts): the kept text with the lines around it, as the line merge says them.
  it("a conflict says where the kept text stands: its lines before and after, also when the kept side removed the paragraph", () => {
    for (const [x, y] of [["一段。\n\n二段甲。\n\n三段。\n", "一段。\n\n二段乙。\n\n三段。\n"], ["一段。\n\n三段。\n", "一段。\n\n二段改。\n\n三段。\n"]] as const) {
      const r = two(BASE, x, y)!;
      const [c] = r.conflicts;
      const at = r.merged.indexOf(c!.before + c!.incoming + c!.after);
      expect(c!.before + c!.incoming + c!.after, JSON.stringify(c)).not.toBe("");
      expect(at, JSON.stringify(c)).toBeGreaterThanOrEqual(0);
      // taking the other side's text there gives its paragraph back, whole and on its own
      const taken = r.merged.slice(0, at + c!.before.length) + c!.current + r.merged.slice(at + c!.before.length + c!.incoming.length);
      expect(taken.split("\n\n").map((p) => p.trim()).filter(Boolean)).toEqual(y.split("\n\n").map((p) => p.trim()));
    }
  });

  it("a paragraph cut in two is one change of that paragraph", () => {
    const r = two("頭一句。尾一句。\n\n二段。\n", "頭一句。\n\n尾一句。\n\n二段。\n", "頭一句。尾一句。\n\n另一段。\n\n二段。\n");
    expect(r?.merged).toBe("頭一句。\n\n尾一句。\n\n另一段。\n\n二段。\n");
  });

  it("both cut one paragraph, differently: never merged with its words twice and no conflict", () => {
    const x = "- one two\n\nalpha\n\nbeta gamma\n", y = "alpha seven\n\nbeta gamma\n";
    for (const r of [two("alpha beta gamma\n", x, y), two("alpha beta gamma\n", y, x)]) {
      expect(r).not.toBeNull();
      if (r!.clean) expect(r!.merged.match(/alpha/g), r!.merged).toHaveLength(1);
    }
  });

  it("writers who cut, join and edit paragraphs: nothing appears more often than they wrote it unless a conflict says so", () => {
    let clean = 0;
    for (let i = 0; i < RUNS * 4; i++) {
      const rng = makeRng(SEED + 100_000 + i);
      const paras = baseOf(rng).map((p) => p.words);
      const sides = Array.from({ length: 2 + rng.int(2) }, (_, k) => {
        const mine = paras.map((words) => [...words]);
        for (let step = 0, n = 0; step < 1 + rng.int(3); step++) {
          const at = rng.int(mine.length), kind = rng.next(), word = `${"ABC"[k]}${n++}新`;
          if (kind < 0.4 && mine[at]!.length > 1) { const cut = 1 + rng.int(mine[at]!.length - 1); mine.splice(at, 1, mine[at]!.slice(0, cut), mine[at]!.slice(cut)); }
          else if (kind < 0.55 && mine[at + 1]) mine.splice(at, 2, [...mine[at]!, ...mine[at + 1]!]);
          else if (kind < 0.85) mine[at]!.splice(rng.int(mine[at]!.length + 1), 0, word);
          else mine.splice(at, 0, [`- ${word}`]);
        }
        return { writer: { origin: `n${k}`, seq: 1 }, text: mine.map((w) => w.join(" ")).join("\n\n") + "\n" };
      });
      const base = paras.map((w) => w.join(" ")).join("\n\n") + "\n";
      const r = composeParagraphs(base, sides);
      if (!r?.clean) continue;
      clean++;
      const count = (text: string, word: string) => text.split(/\s+/).filter((w) => w === word).length;
      for (const word of new Set(r.merged.split(/\s+/))) {
        const most = count(base, word) + sides.reduce((sum, s) => sum + Math.max(0, count(s.text, word) - count(base, word)), 0);
        expect(count(r.merged, word), `NOTE_MERGE_SEED=${SEED} run ${i}: ${word}\nbase:\n${base}\n${sides.map((s) => s.text).join("---\n")}===\n${r.merged}`).toBeLessThanOrEqual(most);
      }
    }
    expect(clean, `NOTE_MERGE_SEED=${SEED}`).toBeGreaterThan(RUNS / 10);
  });

  const paras = (...p: string[]) => p.join("\n\n") + "\n";
  it.each([
    ["one side also deleted another paragraph", paras("over sat a", "and cat old"), paras("over sat", "a Q1", "and cat old"), paras("over sat", "a"), /\ba\b/g],
    ["both added one paragraph", paras("圖借寫", "午書下"), paras("圖借寫", "午書", "下Q1", "下書午Z"), paras("圖借寫", "午書", "下", "下書午Z"), /下(?!書)/g],
  ])("cut two ways, and %s: a word twice only with a conflict said", (_name, base, x, y, word) => {
    for (const r of [two(base, x, y), two(base, y, x)]) {
      if (r?.clean) expect(r.merged.match(word), r.merged).toHaveLength(1);
    }
  });

  // every character of the base and every typed word is met once, so anything twice, or typed and gone, is the merge's own doing
  it("writers who cut, join, delete, add and add alike, over text with no character twice: nothing twice and no typed word gone unless a conflict says so", () => {
    let clean = 0;
    for (let i = 0; i < RUNS * 20; i++) {
      const rng = makeRng(SEED + 500_000 + i);
      let next = 0;
      const fresh = () => String.fromCodePoint(0x4e00 + next++);
      const base: string[][] = Array.from({ length: 2 + rng.int(2) }, () => Array.from({ length: 2 + rng.int(2) }, fresh));
      // a paragraph two writers both add, which types one character of the base again
      const copied = rng.pick(rng.pick(base));
      const shared = { at: rng.int(base.length + 1), text: [copied, fresh(), fresh()] };
      // the paragraph writers tend to cut in the same place, which is where two cuts of it meet
      const hot = { at: rng.int(base.length), cut: 1 + rng.int(base[0]!.length - 1) };
      const sides = Array.from({ length: rng.chance(0.8) ? 2 : 3 }, (_, k) => {
        const mine = base.map((p) => [...p]);
        const typed: string[] = [];
        const word = () => { const c = fresh(); typed.push(c); return c; };
        if (rng.chance(0.7)) {
          const whole = mine[hot.at]!, cut = Math.min(hot.cut, whole.length - 1);
          const halves = [whole.slice(0, cut), whole.slice(cut)];
          if (rng.chance(0.5)) halves[rng.int(2)]!.push(word());
          // often the next paragraph goes too: the second half then stands where it stood, and reads as its rewrite
          mine.splice(hot.at, rng.chance(0.4) && mine.length > hot.at + 1 ? 2 : 1, ...halves);
        }
        for (let step = 0, steps = rng.int(3); step < steps; step++) {
          const at = rng.int(mine.length), kind = rng.next();
          if (kind < 0.4 && mine[at]!.length > 1) { const cut = 1 + rng.int(mine[at]!.length - 1); mine.splice(at, 1, mine[at]!.slice(0, cut), mine[at]!.slice(cut)); }
          else if (kind < 0.45 && mine[at + 1]) mine.splice(at, 2, [...mine[at]!, ...mine[at + 1]!]);
          else if (kind < 0.7 && mine.length > 1) mine.splice(at, 1);
          else if (kind < 0.85) mine[at]!.splice(rng.int(mine[at]!.length + 1), 0, word());
          else mine.splice(at, 0, [word(), word()]);
        }
        if (rng.chance(0.4)) mine.splice(Math.min(shared.at, mine.length), 0, shared.text);
        const text = paras(...mine.map((p) => p.join("")));
        return { writer: { origin: `n${k}`, seq: 1 }, text, typed: typed.filter((c) => text.includes(c)) };
      });
      const text = paras(...base.map((p) => p.join("")));
      const r = composeParagraphs(text, sides);
      if (!r?.clean) continue;
      clean++;
      const where = `NOTE_MERGE_SEED=${SEED} run ${i}\nbase:\n${text}\n${sides.map((x) => x.text).join("---\n")}===\n${r.merged}`;
      const seen = [...r.merged].filter((c) => c > " ");
      // once from the base, and once more when the shared paragraph typed it (identical adds are one)
      const allowed = (c: string) => 1 + (c === copied && sides.some((x) => x.text.includes(shared.text.join(""))) ? 1 : 0);
      expect(seen.filter((c) => seen.filter((o) => o === c).length > allowed(c)), where).toEqual([]);
      expect(sides.flatMap((x) => x.typed).filter((c) => !r.merged.includes(c)), where).toEqual([]);
    }
    expect(clean, `NOTE_MERGE_SEED=${SEED}`).toBeGreaterThan(RUNS / 10);
  }, 30_000); // thousands of merges: not the default five seconds beside other files

  it("no answer, so the caller merges by lines: a moved paragraph, and one added at two places", () => {
    expect(two(BASE, "二段。\n\n一段。\n\n三段。\n", "一段。\n\n二段。\n\n三段改。\n")).toBeNull();
    expect(two(BASE, "新的。\n\n一段。\n\n二段。\n\n三段。\n", "一段。\n\n二段。\n\n三段。\n\n新的。\n")).toBeNull();
  });
});

describe("switched off, a save merges exactly as before", () => {
  beforeAll(() => { back.on = true; });
  afterAll(() => { back.on = false; });

  it("is off, and every save merge is mergeBody's, both ways round", () => {
    expect(notesHistoryMayChange(["a note"])).toEqual([]);
    expect(SAVE_MERGES_BY_PARAGRAPH).toBe(false);
    for (let i = 0; i < RUNS; i++) {
      const { base, sides, where } = round(i, 2);
      const [sent, held] = [sides[0]!.text, sides[1]!.text];
      for (const by of ["person", "restore"] as const) {
        expect(mergeSavedText(base, sent, held, { by }), where).toEqual(mergeBody(base, sent, held));
        expect(mergeSavedText(base, sent, held, { by, keep: "incoming" }), where).toEqual(mergeBody(base, sent, held));
        expect(mergeSavedText(base, sent, held, { by, keep: "current" }), where).toEqual(mergeBody(base, held, sent));
      }
    }
  });

  it("and so is every view of heads, with a base held, a base missing, or two bases", async () => {
    for (let i = 0; i < RUNS; i++) {
      const { rng, base, sides, where } = round(i, 2 + (i % 3));
      const unit = sides.map((s, k) => ({
        value: s.text, deleted: false, stamp: { wall: 1000 - k, counter: 0, origin: s.writer.origin, seq: s.writer.seq },
        meta: { base: sha256Hex(k > 0 && rng.chance(0.2) ? `${base}x` : base) },
      })) as unknown as Unit;
      const held = rng.chance(0.8);
      const textOf = async (hash: string) => (held && hash === sha256Hex(base) ? base : null);
      const got = await mergeHeads("unused", unit, textOf);
      const named = got.base;
      expect(got.resolution, where).toEqual(shownBodyOf(unit, named, (b, x, y) => mergeBody(b, x, y)));
      if (named !== null) expect(named, where).toBe(base);
    }
  });
});
