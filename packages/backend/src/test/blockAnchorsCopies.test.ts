// Which copy of a paragraph that reads like another an anchor stands on after a write (services/blockAnchors/copies.ts, and what mapping.ts makes of its
// answer), one fixed case each. The random histories are in properties/anchorCopies.property.test.ts. Pure, no database.
import { ChangeSet, Text } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { copyTeller } from "../services/blockAnchors/copies.js";
import { moveAnchors, NO_POSITION, type AnchorState } from "../services/blockAnchors/mapping.js";
import { quoteAt, spansOverlap, type Span } from "../services/blockAnchors/similarity.js";

const at = (from: number, quote: string): Span => ({ from, to: from + quote.length });
/** The answer of a write with no ChangeSet from the editor. */
const told = (before: string, after: string, quote: string, own: number | null) => copyTeller(before, after, null)(quote, own);
const change = (doc: string, spec: Parameters<typeof ChangeSet.of>[0]) => ChangeSet.of(spec, Text.of(doc.split("\n")).length);
/** `n` lines no other text of a case has. */
const lines = (word: string, n: number) => Array.from({ length: n }, (_, i) => `${word}${i}`).join("\n");

describe("which copy stayed", () => {
  it("answers nothing where there is no copy to tell it from", () => {
    expect(told("話\n甲", "話\n甲", "話", 0)).toBeNull(); // one only
    expect(told("話\n話", "話\n話", "話", 1)).toBeNull(); // the anchor did not stand there
    expect(told("甲", "話\n話", "話", null)).toBeNull(); // nothing to tell it from before the write
  });

  it("finds indented copies whatever the indent", () => {
    expect(told("  話\n\t話", "  話\n\t話", "話", 2)).toEqual({ others: [at(5, "話")], stays: at(2, "話") });
  });

  it("finds the copies of a note that starts with a blank line", () => {
    expect(told("\n話\n\n話", "\n話\n\n話", "話", 1)).toEqual({ others: [at(4, "話")], stays: at(1, "話") });
  });

  it("reads a paragraph of several lines only where all of it stands, to the end of a line", () => {
    const before = "甲\n乙\n中\n甲\n乙\n甲\n丙\n甲\n乙乙";
    expect(told(before, before, "甲\n乙", 0)).toEqual({ others: [at(6, "甲\n乙")], stays: at(0, "甲\n乙") });
  });

  it("does not let a paragraph of several lines stay when a later line of it was rewritten or split off", () => {
    const before = "甲\n乙\n丙\n中\n甲\n乙\n丙";
    const quote = "甲\n乙\n丙";
    expect(told(before, "甲\n乙\n改\n中\n甲\n乙\n丙", quote, 0)).toEqual({ others: [at(8, quote)], stays: null });
    expect(told(before, "甲\n乙\n插\n丙\n中\n甲\n乙\n丙", quote, 0)!.stays).toBeNull();
    expect(told(before, `新\n${before}`, quote, 0)).toEqual({ others: [at(10, quote)], stays: at(2, quote) });
  });

  it("keeps a copy on the first line and one before a changed line", () => {
    expect(told("話\n甲\n話", "話\n乙\n丙", "話", 0)).toEqual({ others: [], stays: at(0, "話") });
  });

  it("keeps the untouched start and end of a write too large to diff, and nothing between them", () => {
    const before = "話\n頭\n話\n舊\n尾\n話";
    const after = `話\n頭\n${lines("新", 2100)}\n尾\n話`;
    const end = after.length - 1;
    expect(told(before, after, "話", 0)).toEqual({ others: [at(end, "話")], stays: at(0, "話") });
    expect(told(before, after, "話", 4)).toEqual({ others: [at(0, "話"), at(end, "話")], stays: null });
  });

  it("does not diff the middle of a write beyond the budget", () => {
    const before = "舊\n話\n舊二\n話";
    const after = `${lines("前", 1500)}\n話\n${lines("後", 1500)}`;
    expect(told(before, after, "話", 2)).toEqual({ others: [], stays: null });
  });

  it.each([["甲\n話", "話\n話", "話"], ["話\n甲", "甲\n甲", "甲"]])("counts the last line of %j as left alone when it became %j", (before, after, quote) => {
    // the copy that stands there after the write is the one that stood there, so the new one is the other
    expect(told(before, after, quote, null)).toEqual({ others: [at(2, quote)], stays: null });
  });

  it("follows each copy through several changed places", () => {
    const before = "一\n話\n二\n三\n話\n四\n五\n話\n六";
    const after = "改一\n話\n二\n三\n話\n添\n添二\n話\n改六";
    expect(told(before, after, "話", 2)).toEqual({ others: [at(9, "話"), at(16, "話")], stays: at(3, "話") });
    // only one of the three is left: nothing is paired in order, so what stayed is what the diff kept
    expect(told(before, "添\n一\n二\n三\n四\n五\n話\n六", "話", 14)).toEqual({ others: [], stays: at(12, "話") });
  });

  it("pairs the copies the diff did not keep with the places no copy stayed on, when none is missing", () => {
    // the first moved to the end, the second stayed
    expect(told("話\n甲甲\n乙乙\n話\n丙", "甲甲\n乙乙\n話\n丙\n話", "話", 0)).toEqual({ others: [at(6, "話")], stays: at(10, "話") });
  });

  it("does not pair them when a copy is missing", () => {
    expect(told("話\n甲\n話\n乙\n話", "甲\n話\n乙\n丙\n丁\n話x\n話", "話", 0)!.stays).toBeNull();
  });

  it("gives an anchor that stood nowhere only a copy the write made", () => {
    // as many as before, one of them moved: each is where another paragraph is
    const before = "話\n甲\n乙\n話";
    const moved = "甲\n話\n乙\n話";
    const editor = change(before, [{ from: 0, to: 2 }, { from: 4, insert: "話\n" }]);
    expect(copyTeller(before, moved, editor)("話", null)).toEqual({ others: [at(2, "話"), at(6, "話")], stays: null });
    // fewer than before: the one left is not new either
    expect(told(before, "甲\n乙\n話", "話", null)).toEqual({ others: [at(4, "話")], stays: null });
    // one more: the one that stayed is another's, the new one is free
    expect(told("話\n甲", "話\n甲\n話", "話", null)).toEqual({ others: [at(0, "話")], stays: null });
  });

  it("takes the editor's word for what stayed", () => {
    const before = "話\n甲\n話";
    const grown = change(before, { from: 1, insert: "多" });
    expect(copyTeller(before, "話多\n甲\n話", grown)("話", 0)).toEqual({ others: [at(5, "話")], stays: at(0, "話") });
    const retyped = change(before, { from: 0, to: 1, insert: "改" });
    expect(copyTeller(before, "改\n甲\n話", retyped)("話", 4)).toEqual({ others: [], stays: at(4, "話") });
  });

  it("reads no place for a copy the editor took one end of", () => {
    const before = "甲\n話話\n話話";
    const quote = "話話";
    // the start is gone, the end is not; then the other way round
    const head = change(before, { from: 0, to: 3 });
    expect(copyTeller(before, "話\n話話", head)(quote, 2)!.stays).toBeNull();
    const tail = change(before, { from: 3, to: 5 });
    expect(copyTeller(before, "甲\n話話話", tail)(quote, 2)!.stays).toBeNull();
    // one end deleted where the other can still be read
    expect(copyTeller("話\n話", "話", change("話\n話", { from: 1, to: 3, insert: "話" }))("話", 2)!.stays).toBeNull();
    expect(copyTeller("話\n話", "話", change("話\n話", [{ from: 1, to: 3 }]))("話", 2)!.stays).toBeNull();
    expect(copyTeller("甲\n甲", "", change("甲\n甲", { from: 1, to: 3 }))("甲", 2)!.others).toEqual([]);
  });
});

const anchor = (doc: string, from: number, quote: string, extra: Partial<AnchorState> = {}): AnchorState => ({
  anchorId: "a", span: at(from, quote), quote: quoteAt(doc, at(from, quote)), status: "valid", candidate: null, recoveryPending: false, ...extra,
});
const gone = (doc: string, from: number, quote: string, extra: Partial<AnchorState>) => anchor(doc, from, quote, { span: NO_POSITION, status: "lost", ...extra });
const move = (a: AnchorState, before: string | null, after: string, extra: Partial<Parameters<typeof moveAnchors>[1]> = {}) =>
  moveAnchors([a], { before, after, editorChanges: null, carried: undefined, trusted: () => true, ...extra })[0]!;

describe("what an anchor makes of the answer", () => {
  const doc = "話\n甲\n話";

  it("stays where its copy stayed, and says how it got there", () => {
    expect(move(anchor(doc, 4, "話"), doc, doc)).toMatchObject({ span: at(4, "話"), status: "valid", how: "unchanged", changed: false });
    expect(move(anchor(doc, 4, "話"), doc, `新\n${doc}`)).toMatchObject({ span: at(6, "話"), status: "valid", how: "diff", changed: true, recoveryPending: false });
    const editor = change(doc, { from: 0, insert: "新\n" });
    expect(move(anchor(doc, 4, "話"), doc, `新\n${doc}`, { editorChanges: editor })).toMatchObject({ span: at(6, "話"), how: "editor", changed: true });
  });

  it("writes once a row that still waits for a lookup or holds a candidate", () => {
    for (const extra of [{ recoveryPending: true }, { candidate: at(0, "話") }]) {
      expect(move(anchor(doc, 4, "話", extra), doc, doc)).toMatchObject({ how: "unchanged", changed: true, recoveryPending: false, candidate: null });
    }
  });

  it("leaves an anchor alone that has no text to read copies from", () => {
    expect(move(gone(doc, 0, "話", { status: "maybe" }), null, "乙")).toMatchObject({ status: "lost" });
  });

  it("never takes another copy's place", () => {
    // its own line is rewritten and the only words like it are the other copy's
    expect(move(anchor(doc, 4, "話"), doc, "話\n甲\n全新的內容").status).toBe("lost");
    // nor for one that stood nowhere before the write
    expect(move(gone(doc, 0, "話", {}), "話\n甲", "話\n甲").status).toBe("lost");
  });

  it("is lost at once when no lookup is left and copies stayed", () => {
    const rewritten = "話\n甲\n全新的內容";
    expect(move(anchor(doc, 4, "話"), doc, rewritten, { findBudget: 0 }))
      .toMatchObject({ status: "lost", span: NO_POSITION, candidate: null, recoveryPending: false, how: "found", changed: true });
    const other = "話\n甲\n話\n乙";
    expect(move(gone(other, 0, "話", { status: "maybe" }), other, other, { findBudget: 0 })).toMatchObject({ status: "lost", changed: true });
    expect(move(gone(other, 0, "話", {}), other, other, { findBudget: 0 })).toMatchObject({ status: "lost", recoveryPending: false, changed: false });
    expect(move(gone(other, 0, "話", { candidate: at(0, "話") }), other, other, { findBudget: 0 })).toMatchObject({ status: "lost", candidate: null, changed: true });
  });

  it("waits for the background pass when no copy stayed", () => {
    expect(move(anchor(doc, 4, "話"), doc, "乙\n丙", { findBudget: 0 })).toMatchObject({ status: "maybe", recoveryPending: true });
  });
});

/** [status, from, to, how] of each anchor after the write; `anchors` are [where it stands in `before`, its words]. */
function moved(before: string, after: string, anchors: Array<[number, string]>, extra: Partial<Parameters<typeof moveAnchors>[1]> = {}) {
  const rows = anchors.map(([from, quote], i) => ({ ...anchor(before, from, quote), anchorId: `a${i}` }));
  return moveAnchors(rows, { before, after, editorChanges: null, carried: undefined, trusted: () => true, ...extra })
    .map((m) => [m.status, m.span.from, m.span.to, m.how]);
}
const LOST = ["lost", 0, 0, "found"];

describe("copies beside the other ways an anchor is placed", () => {
  it("is not sent to the copy that stayed when its own went, by positions or with a lookup left out", () => {
    expect(moved("話\n話", "話話", [[2, "話"]])).toEqual([["valid", 1, 2, "diff"]]); // not on the copy's place
    expect(moved("話\n話", "話", [[2, "話"]], { findBudget: 1 })).toEqual([LOST]);
  });

  it("stays on a copy that stayed without a lookup", () => {
    expect(moved("話\n話", "話", [[0, "話"]], { findBudget: 2 })).toEqual([["valid", 0, 1, "unchanged"]]);
  });

  it("keeps a lookup for a paragraph whose copies all went", () => {
    const before = "話\n話\n甲";
    expect(moved(before, "話\n", [[0, "話"], [2, "話"], [4, "甲"]], { editorChanges: change(before, { from: 2, to: 5 }), findBudget: 1 }))
      .toEqual([["valid", 0, 1, "unchanged"], LOST, ["maybe", 0, 0, "unchanged"]]);
  });

  it("follows positions onto a place another block's words took only when it says the same words", () => {
    expect(moved("話\n\n- [ ] 運動", "- [ ] 話", [[0, "話"], [3, "- [ ] 運動"]])).toEqual([["valid", 0, 7, "found"], LOST]);
    expect(moved("- [ ] 運動\n\n- [ ] 運動 {task}", "- [ ] 運動 {task}\n\n話", [[0, "- [ ] 運動"], [10, "- [ ] 運動 {task}"]]))
      .toEqual([["valid", 0, 8, "unchanged"], ["valid", 0, 15, "found"]]);
  });

  it("goes with a paragraph cut in two", () => {
    expect(moved("中間的說明在這裡\n\n話", "中間的\n\n說明在這裡\n\n話", [[0, "中間的說明在這裡"]], { findBudget: 0 })).toEqual([["valid", 0, 3, "diff"]]);
  });

  it("keeps a task line whose title was typed over, on the editor's word only", () => {
    const was = "寫下三個想在這個月培養的習慣", now = "打電話給房東";
    const before = `- [ ] ${was} {{task}}`, after = `- [ ] ${now} {{task}}`;
    const editorChanges = ChangeSet.of({ from: 6, to: 6 + was.length, insert: now }, before.length);
    expect(editorChanges.apply(Text.of([before])).toString()).toBe(after);
    expect(moved(before, after, [[0, before]], { editorChanges })).toEqual([["valid", 0, after.length, "editor"]]);
    expect(moved(before, after, [[0, before]], {}).map(([status]) => status)).not.toContain("valid");
  });

  it("takes an edited task line's new place where no line reads like it", () => {
    const before = "- [ ] 運動";
    expect(moved(before, "甲\n運動", [[0, before]], { editorChanges: ChangeSet.fromJSON([[6, "甲", ""], 2]) })).toEqual([["valid", 2, 4, "found"]]);
  });
});

describe("spans that share a character", () => {
  it("overlap; spans that only touch do not", () => {
    expect(spansOverlap({ from: 0, to: 2 }, { from: 1, to: 3 })).toBe(true);
    expect(spansOverlap({ from: 0, to: 1 }, { from: 1, to: 2 })).toBe(false);
    expect(spansOverlap({ from: 1, to: 2 }, { from: 0, to: 1 })).toBe(false);
    expect(spansOverlap({ from: 4, to: 5 }, { from: 0, to: 1 })).toBe(false);
    expect(spansOverlap({ from: 0, to: 1 }, { from: 4, to: 5 })).toBe(false);
  });
});
