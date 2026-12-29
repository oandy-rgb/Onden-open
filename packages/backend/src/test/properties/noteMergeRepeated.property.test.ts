// A note that holds the same words twice or more (a paragraph, a list item, a divider): two writers that each change their own copy are merged, and
// two that change one copy are asked about that one only. The floor under this is services/noteMerge/check.ts fewestShown.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { mergeSavedText } from "../../services/noteMerge/index.js";
import { answerByParagraphs } from "../../services/noteMerge/paragraphs.js";
import { check } from "../helpers/propsConfig.js";

const COPIES = ["話", "- 同一項", "---", "> 引用的話", "謝謝大家。"] as const;
const WRITERS = [{ origin: "甲", seq: 1 }, { origin: "乙", seq: 1 }] as const;

/** What a writer makes of one copy: null takes it out. */
type Change = string | null;

const note = (blocks: readonly (string | null)[]) => blocks.filter((b) => b !== null).join("\n\n") + "\n";

/** `## 第 i 節` over the i-th copy: each copy has its own place, so which one a writer changed can be told. */
const noteOf = (copies: readonly string[], changes: ReadonlyMap<number, Change> = new Map()) =>
  note(copies.flatMap((copy, i) => [`## 第${i}節`, changes.has(i) ? changes.get(i)! : copy]).concat("## 結尾"));

/** Few kinds and two to five sections: most bases hold one text several times, often every section the same. */
const copiesArb = fc.tuple(fc.shuffledSubarray([...COPIES], { minLength: 1, maxLength: 2 }), fc.array(fc.nat(1), { minLength: 2, maxLength: 5 }))
  .map(([kinds, picks]) => picks.map((p) => kinds[p % kinds.length]!));

/** A paragraph taken out, or rewritten into words only its writer types. */
const changeArb = fc.constantFrom("delete", "rewrite", "append");
const made = (copy: string, how: string, who: string, at: number): Change =>
  how === "delete" ? null : how === "rewrite" ? `${who}改寫了第${at}節這裡` : copy === "---" ? `${who}在第${at}節加的字` : `${copy}，${who}在第${at}節加字`;

const changesArb = fc.array(fc.tuple(fc.nat(4), changeArb), { minLength: 1, maxLength: 3 });
const changesOf = (copies: readonly string[], picked: ReadonlyArray<readonly [number, string]>, who: string, among: readonly number[]) =>
  new Map(picked.flatMap(([at, how]) => (among.length ? [[among[at % among.length]!, how] as const] : [])).map(([i, how]) => [i, made(copies[i]!, how, who, i)]));

describe("two writers that change different copies of one text", () => {
  it("are merged with both changes, whichever saved last and whichever machine reads it", () => {
    check(fc.property(copiesArb, changesArb, changesArb, fc.nat(), (copies, first, second, split) => {
      const all = copies.map((_, i) => i);
      const cut = 1 + (split % (copies.length - 1));
      const [a, b] = [changesOf(copies, first, "甲", all.slice(0, cut)), changesOf(copies, second, "乙", all.slice(cut))];
      const [base, one, two, both] = [noteOf(copies), noteOf(copies, a), noteOf(copies, b), noteOf(copies, new Map([...a, ...b]))];
      for (const [sent, held] of [[one, two], [two, one]] as const) {
        expect(mergeSavedText(base, sent, held, { by: "person" }), JSON.stringify({ base, sent, held })).toMatchObject({ clean: true, merged: both });
      }
      for (const writers of [WRITERS, [WRITERS[1], WRITERS[0]]]) {
        const sides = [{ writer: writers[0]!, text: one }, { writer: writers[1]!, text: two }];
        for (const order of [sides, [...sides].reverse()]) expect(answerByParagraphs(base, order).merge).toMatchObject({ clean: true, merged: both });
      }
    }));
  });

  it("are merged when three writers each have their own", () => {
    check(fc.property(fc.array(fc.constant("話"), { minLength: 3, maxLength: 5 }), fc.tuple(changeArb, changeArb, changeArb), (copies, hows) => {
      const each = hows.map((how, k) => new Map([[k, made("話", how, `寫手${k}`, k)]]));
      const sides = each.map((c, k) => ({ writer: { origin: String(k), seq: 1 }, text: noteOf(copies, c) }));
      const answer = answerByParagraphs(noteOf(copies), sides).merge;
      expect(answer).toMatchObject({ clean: true, merged: noteOf(copies, new Map(each.flatMap((c) => [...c]))) });
    }));
  });
});

describe("two writers that change the same copy", () => {
  it("are asked about that paragraph only, the other copies and the other changes standing", () => {
    check(fc.property(copiesArb, fc.nat(), changeArb, changesArb, fc.boolean(), (copies, pick, how, others, firstWrites) => {
      const at = pick % copies.length;
      const rest = copies.map((_, i) => i).filter((i) => i !== at);
      // another copy, changed by one of the two, stands whatever is asked about this one
      const beside = changesOf(copies, others.slice(0, 1), "旁", rest.slice(-1));
      const mine = new Map([[at, `甲把第${at}節改成這樣`], ...(firstWrites ? beside : [])]);
      const theirs = new Map([[at, made(copies[at]!, how === "append" ? "rewrite" : how, "乙", at)], ...(firstWrites ? [] : beside)]);
      const base = noteOf(copies), [one, two] = [noteOf(copies, mine), noteOf(copies, theirs)];
      for (const [sent, held, shown] of [[one, two, mine], [two, one, theirs]] as const) {
        const answer = mergeSavedText(base, sent, held, { by: "person" });
        const why = JSON.stringify({ base, sent, held, answer });
        expect(answer.clean, why).toBe(false);
        expect(answer.merged, why).toBe(noteOf(copies, new Map([...beside, [at, shown.get(at)!]])));
        expect(answer.conflicts, why).toHaveLength(1);
        expect(answer.conflicts[0]!.base.trim(), why).toBe(copies[at]);
      }
    }));
  });
});

// The other place the same floor is asked (lineCheck.ts tearsAParagraph).
describe("different copies changed beside something else", () => {
  it("asks only about the line both rewrote, and merges the copies", () => {
    check(fc.property(fc.constantFrom(...COPIES), changeArb, changeArb, (copy, one, two) => {
      const of = (a: Change, b: Change, last: string) => note(["## 甲段", a, "## 乙段", b, "## 丙段", last]);
      const base = of(copy, copy, "原句在這裡要改");
      const [mine, theirs] = [made(copy, one, "甲", 0), made(copy, two, "乙", 1)];
      const answer = mergeSavedText(base, of(mine, copy, "甲改好的那一句"), of(copy, theirs, "乙改好的那一句"), { by: "person" });
      expect(answer).toMatchObject({ clean: false, merged: of(mine, theirs, "甲改好的那一句") });
      expect(answer.conflicts).toHaveLength(1);
    }));
  });

  it("asks only about the copy two of three writers changed", () => {
    const of = (a: string, b: string) => note(["## 甲段", a, "## 乙段", b]);
    const answer = answerByParagraphs(of("話", "話"), [of("第一個改法", "話"), of("第二個改法", "話"), of("話", "第三人改乙")]
      .map((text, k) => ({ writer: { origin: String(k), seq: 1 }, text }))).merge;
    expect(answer).toMatchObject({ clean: false, merged: of("第一個改法", "第三人改乙") });
    expect(answer.conflicts).toHaveLength(1);
  });
});

// Side by side nothing stands between the copies to tell them apart: they are told by their places (compose.ts keptPairs).
describe("copies side by side, each writer changing their own", () => {
  const list = (items: readonly string[]) => ["- 頭", ...items, "- 尾"].join("\n") + "\n";

  it("are merged, and two changes of one item are asked about that item", () => {
    check(fc.property(fc.integer({ min: 2, max: 5 }), fc.nat(), fc.nat(), (n, i, j) => {
      const [a, b] = [i % n, j % n];
      const copies = Array.from({ length: n }, () => "- 同");
      const changed = (at: number, to: string) => list(copies.map((c, k) => (k === at ? to : c)));
      const answer = mergeSavedText(list(copies), changed(a, "- 甲改的這一項"), changed(b, "- 乙改的另一項"), { by: "person" });
      if (a === b) {
        expect(answer).toMatchObject({ clean: false, merged: changed(a, "- 甲改的這一項") });
        expect(answer.conflicts).toEqual([expect.objectContaining({ base: "- 同\n", current: "- 乙改的另一項\n" })]);
      } else {
        expect(answer).toMatchObject({ clean: true, merged: list(copies.map((c, k) => (k === a ? "- 甲改的這一項" : k === b ? "- 乙改的另一項" : c))) });
      }
    }));
  });
});

// Undoing an AI run asks the same floor (undo.ts sameText).
describe("undoing a run when the person changed another copy", () => {
  const of = (a: Change, b: Change) => note(["## 甲段", a, "## 乙段", b]);

  it.each([
    ["takes its own copy out", of(null, "話"), of("話", null), of(null, null)],
    ["takes out the copy the person did not rewrite", of("別處改的", "話"), of("話", null), of("別處改的", null)],
    ["puts its own copy back as it was", of("別處改的", "話"), of("話", "原本的"), of("別處改的", "原本的")],
  ])("%s", (_name, held, sent, merged) => {
    expect(mergeSavedText(of("話", "話"), sent, held, { by: "run" })).toMatchObject({ clean: true, merged });
  });
});

// Once a side has moved something, places no longer say which copy was taken out: what both still hold is shown, or the whole note is asked about.
describe("copies, with a section one side moved", () => {
  it.each(COPIES.filter((c) => c !== "---").flatMap((copy) => ["", "zq"].map((typed) => [copy, typed] as const)))("never loses %s that both still hold (also typed: %j)", (copy, typed) => {
    const base = note(["## 甲段落", copy, "## 乙章節", copy]);
    const removed = note(["## 甲段落", copy, "## 乙章節"]);
    const dragged = note(["## 乙章節", typed || null, "## 甲段落", copy]);
    for (const [sent, held] of [[removed, dragged], [dragged, removed]] as const) {
      const answer = mergeSavedText(base, sent, held, { by: "person" });
      expect(answer.merged, JSON.stringify(answer)).toContain(copy);
    }
  });
});

describe("the reported note", () => {
  const base = "## 甲段\n\n話\n\n## 乙段\n\n話\n\n## 丙段\n";
  const held = base.replace("話", "別處改的");

  it("keeps both changes when each side changed its own copy", () => {
    const sent = base.replace("## 乙段\n\n話", "## 乙段\n\n話加字");
    expect(mergeSavedText(base, sent, held, { by: "person" })).toMatchObject({ clean: true, merged: held.replace("## 乙段\n\n話", "## 乙段\n\n話加字") });
  });

  it("keeps both when one side removed the other copy", () => {
    const sent = base.replace("## 乙段\n\n話\n\n", "## 乙段\n\n");
    expect(mergeSavedText(base, sent, held, { by: "person" })).toMatchObject({ clean: true, merged: held.replace("## 乙段\n\n話\n\n", "## 乙段\n\n") });
  });
});
