// Which paragraph an anchor follows (services/blockAnchors): what a person would see go wrong if it followed another one,
// or lost its place. A paragraph's task, review schedule, tags and links hang on its anchor. Pure, no database.
// Written from the mutation run of #3357 row 196; the general rules are in blockAnchorsMapping.test.ts.
import { describe, expect, it } from "vitest";
import { itFailsBecause } from "../../../../scripts/lib/expectedFailure.mjs";
import { ChangeSet, Text } from "@codemirror/state";
import { moveAnchors, moveAnchorFacts, NO_POSITION, type AnchorState, type MoveContext } from "../services/blockAnchors/mapping.js";
import { cutParagraphAt, findQuote, lineAlign, onlyExactLines, quoteAt } from "../services/blockAnchors/similarity.js";
import { deriveChangeSet, readEditorBodyChange } from "../services/blockAnchors/changes.js";
import { anchorEventFor, ANCHOR_EVENTS, blockSpanAt, partSpanAt } from "../services/blockAnchors/store.js";

/** A valid anchor on the `nth` place of `doc` that reads `text`. */
function on(doc: string, text: string, id = "a1", nth = 0): AnchorState {
  let at = -1;
  for (let i = 0; i <= nth; i++) at = doc.indexOf(text, at + 1);
  if (at < 0) throw new Error(`not in doc: ${text}`);
  const span = lineAlign(doc, { from: at, to: at + text.length });
  return { anchorId: id, span, quote: quoteAt(doc, span), status: "valid", candidate: null, recoveryPending: false };
}
const run = (anchors: AnchorState[], before: string | null, after: string, extra: Partial<MoveContext> = {}) =>
  moveAnchors(anchors, { before, after, editorChanges: null, carried: [], trusted: () => true, ...extra });
/** Nothing is known about where the anchors stood: each is found by its words (the background pass, a write from another version). */
const byWords = (anchors: AnchorState[], after: string, findBudget?: number) =>
  run(anchors, null, after, { trusted: () => false, ...(findBudget === undefined ? {} : { findBudget }) });
const textOf = (doc: string, m: { span: { from: number; to: number } }) => doc.slice(m.span.from, m.span.to);

const BODY = "二分搜尋要先排序，再比較中間值，找到就回傳位置，找不到就回傳負一";

describe("words that are only part of a line are not the paragraph", () => {
  it("a deleted short paragraph does not move onto a longer sentence that contains its words", () => {
    for (const after of ["記得買牛奶喔，還有雞蛋", "今天：記得買牛奶", "記得買牛奶和雞蛋"]) {
      expect(onlyExactLines("記得買牛奶", after), after).toBeNull();
      // (a line in front: at its very old place a longer line is wrongly accepted, #3564)
      expect(byWords([on("記得買牛奶", "記得買牛奶")], `前一行\n${after}`)[0]!.status, after).not.toBe("valid");
    }
    expect(onlyExactLines("好", "很好\n別的")).toBeNull();
  });
  it("a paragraph cut and pasted elsewhere is recognised without a lookup, indented or at the end of the note", () => {
    const before = "記得買牛奶\n\n- 清單\n\n  繳電話費的期限";
    // a block's anchor starts after its line's indent (parseBlocks), so build that one from the words themselves
    const from = before.indexOf("繳電話費的期限");
    const indented: AnchorState = { ...on(before, "繳電話費的期限", "indented"), span: { from, to: before.length }, quote: quoteAt(before, { from, to: before.length }) };
    const anchors = [on(before, "記得買牛奶", "top"), indented];
    for (const after of ["新的一段\n\n  繳電話費的期限\n\n記得買牛奶", "繳電話費的期限\n\n記得買牛奶\n\n結尾"]) {
      // no lookups allowed: an intact paragraph must not need one (sorting a long list moves any number of them)
      const moved = byWords(anchors, after, 0);
      expect(moved.map((m) => [m.status, textOf(after, m), m.recoveryPending])).toEqual([["valid", "記得買牛奶", false], ["valid", "繳電話費的期限", false]]);
    }
  });
  it("the same words twice: the copy another paragraph already stands on is not counted", () => {
    const after = "前言\n\n記得複習\n\n記得複習";
    expect(onlyExactLines("記得複習", after)).toBeNull();
    const second = after.lastIndexOf("記得複習");
    expect(onlyExactLines("記得複習", after, [{ from: second, to: second + 4 }])).toEqual({ from: 4, to: 8 });
  });
});

describe("a paragraph whose line breaks changed is still found", () => {
  it("two lines joined into one, and one line broken into two", () => {
    const two = "光合作用把光能轉成化學能\n產物是葡萄糖和氧氣";
    const one = "光合作用把光能轉成化學能產物是葡萄糖和氧氣";
    for (const [quoted, now] of [[two, one], [one, two]] as const) {
      const before = `開頭\n\n${quoted}\n\n結尾`;
      const after = `開頭\n\n${now}\n\n結尾`;
      const [m] = byWords([on(before, quoted)], after);
      expect(m!.status).toBe("valid");
      // a lookup may keep the blank line after the block; the next save trims it
      expect(textOf(after, m!).trimEnd()).toBe(now);
    }
  });
});

describe("how alike is alike enough", () => {
  const found = (quote: string, text: string) => findQuote({ text: quote, prefix: "", suffix: "" }, text).outcome;
  it("the quoted line, once, is the paragraph, though an indented copy reads the same", () => {
    expect(found("記得買牛奶", "記得買牛奶\n\n  記得買牛奶")).toBe("valid");
  });
  it("exactly half alike is still offered as a guess; nine tenths alike, with no rival, is taken", () => {
    expect(found("abcde", "abcxy")).toBe("maybe");
    expect(found("abcdefghijk", "abcdefghijz")).toBe("valid");
  });
  it("a paragraph exactly half alike after an edit where it stands keeps its anchor", () => {
    const change = ChangeSet.of({ from: 2, to: 3, insert: "X" }, 5);
    const [m] = run([on("abcde", "abcde")], "abcde", "abXde", { editorChanges: change });
    expect(m).toMatchObject({ status: "valid", span: { from: 0, to: 5 } });
  });
});

describe("hints that disagree are not believed", () => {
  const TWIN = "記得複習";
  const before = `甲\n\n${TWIN}\n\n乙\n\n${TWIN}\n\n丙`;
  const after = `${TWIN}\n\n甲\n\n乙\n\n丙\n\n${TWIN}`;
  const last = after.lastIndexOf(TWIN);
  const anchors = [on(before, TWIN, "first", 0), on(before, TWIN, "second", 1)];
  const rewrite = ChangeSet.of({ from: 0, to: before.length, insert: after }, before.length);
  const moved = (...hints: Array<[string, number]>) => run(anchors, before, after, { editorChanges: rewrite,
    carried: hints.map(([id, from]) => ({ id, from, to: from + TWIN.length })) });
  it("two paragraphs sent to one place, or one paragraph sent to two, move as if nothing had been said", () => {
    const unsaid = moved();
    expect(moved(["first", 0], ["second", 0])).toEqual(unsaid);
    expect(moved(["second", 0], ["second", last])).toEqual(unsaid);
    expect(moved(["second", last], ["second", 0])).toEqual(unsaid);
  });
});

describe("short and long paragraphs", () => {
  it("two one-character lines each keep their own tag when something is written elsewhere", () => {
    const before = "甲段落\n\n好\n\n好";
    const anchors = [on(before, "好", "first", 0), on(before, "好", "second", 1)];
    const after = `新的一行\n\n${before}`;
    const moved = run(anchors, before, after);
    expect(moved.map((m) => [m.status, m.span.from])).toEqual([["valid", after.indexOf("好")], ["valid", after.lastIndexOf("好")]]);
  });
  it("a three-line paragraph that lost one of its lines is still found", () => {
    const three = "光合作用把光能轉成化學能儲存起來\n產物是葡萄糖和氧氣兩種物質\n發生在植物細胞的葉綠體裡面";
    const two = three.split("\n").slice(0, 2).join("\n");
    const [m] = byWords([on(three, three)], `開頭\n\n${two}\n\n結尾`);
    expect(m!.status).not.toBe("lost");
    expect((m!.status === "valid" ? m!.span : m!.candidate)!.from).toBe(4);
  });
  it("two identical two-line paragraphs are told apart by the line after the whole paragraph", () => {
    const two = "讀完本週進度並整理筆記\n列出還不懂的三個問題";
    const before = `${two}\n（作業系統）`;
    const after = `${two}\n（計算機網路）\n\n${two}\n（作業系統）`;
    const [m] = byWords([on(before, two)], `開頭\n\n${after}`);
    expect(m!.status).toBe("valid");
    expect(m!.span.from).toBe(`開頭\n\n${after}`.lastIndexOf(two));
  });
  it("two cut copies of one paragraph are taken one each", () => {
    const cut = `${BODY.slice(0, 14)}\n\n${BODY.slice(14)}`;
    const before = `${BODY}\n\n${BODY}`;
    const after = `${cut}\n\n${cut}`;
    const moved = byWords([on(before, BODY, "first", 0), on(before, BODY, "second", 1)], after, 0);
    expect(moved.map((m) => [m.status, m.span.from])).toEqual([["valid", 0], ["valid", cut.length + 2]]);
  });
});

describe("the lines around it tell paragraphs that read alike apart", () => {
  const SAME = "今天把進度寫進週記，記下卡住的地方和下一步";
  // (an edit that only appends would be taken at its old place: #3564)
  const EDITED = SAME.replace("週記", "週報");
  it("by the line above, even when the right copy is the second one", () => {
    const before = `## 作業系統\n${SAME}`;
    const after = `## 計算機網路\n${SAME}\n\n## 作業系統\n${SAME}`;
    const [m] = byWords([on(before, SAME)], after);
    expect(m!.status).toBe("valid");
    expect(m!.span.from).toBe(after.lastIndexOf(SAME));
  });
  it("by the line below, after the paragraph was also edited", () => {
    const before = `${SAME}\n（作業系統）`;
    const after = `${EDITED}\n（計算機網路）\n\n${EDITED}\n（作業系統）`;
    const [m] = byWords([on(before, SAME)], after);
    expect(m!.status).toBe("valid");
    expect(m!.span.from).toBe(after.lastIndexOf(EDITED));
  });
  it("two near copies with nothing to choose between them are asked about, also when the closer one comes second", () => {
    const long = Array.from({ length: 24 }, (_, i) => `第${i}點：行程排程要看到達時間、服務時間與等待時間`).join("；");
    const quote = { text: long, prefix: "", suffix: "" };
    const further = long.replace("第0點", "零").replace("第1點", "壹");
    const closer = long.replace("第0點", "零");
    for (const gap of ["\n\n", "\n"]) expect(findQuote(quote, `${further}${gap}${closer}`).outcome, JSON.stringify(gap)).toBe("maybe");
  });
});

describe("a paragraph cut in two, with no record of the keystrokes", () => {
  it("the tag is on the short second half: the paragraph follows the tag, not the longer first half", () => {
    const before = `${BODY} {複習}`;
    const at = BODY.length - 5;
    const after = `${before.slice(0, at)}\n\n${before.slice(at)}`;
    const [m] = run([on(before, before)], before, after);
    expect(m).toMatchObject({ status: "valid", recoveryPending: false, changed: true });
    expect(textOf(after, m!)).toBe(`${BODY.slice(at)} {複習}`);
  });
  it("cut and moved in the same save: found where the first words are, at no lookup", () => {
    const before = `${BODY} {複習}\n\n另一段不相干的內容`;
    const after = `另一段不相干的內容\n\n${BODY.slice(0, 14)}\n\n\n  ${BODY.slice(14)} {複習}`;
    const [m] = byWords([on(before, `${BODY} {複習}`)], after, 0);
    expect(m!.status).toBe("valid");
    expect(textOf(after, m!)).toBe(`${BODY.slice(14)} {複習}`);
  });
  it("a tag that belongs to the next paragraph does not pull the identity over", () => {
    const after = `${BODY.slice(0, 14)}\n\n${BODY.slice(14)}\n\n下一段 {別的}`;
    expect(cutParagraphAt(BODY, after, 0)).toEqual({ from: 0, to: 14 });
  });
  it("only blank space put in counts as a cut: edited, replaced or very short text does not", () => {
    expect(cutParagraphAt(BODY, BODY, 0)).toBeNull();
    expect(cutParagraphAt(BODY, `${BODY.slice(0, 14)}新的字${BODY.slice(14)}`, 0)).toBeNull();
    expect(cutParagraphAt(BODY, `${BODY.slice(0, 14)}\n\n${BODY.slice(14).replace("負一", "空值")}`, 0)).toBeNull();
    expect(cutParagraphAt(BODY, `${BODY.slice(0, 14)}\n\n換成另一句話`, 0)).toBeNull();
    expect(cutParagraphAt("甲乙丙丁戊", "甲乙\n\n丙丁戊", 0)).toBeNull();
    expect(cutParagraphAt("甲乙丙丁戊己", "甲乙\n\n丙丁戊己", 0)).toEqual({ from: 0, to: 2 });
    expect(cutParagraphAt("第一段文字\n\n第二段文字", "第一段\n\n文字\n\n第二段文字", 0)).toBeNull();
  });
});

describe("cut in two and corrected in the same save", () => {
  it("still goes to the half with the tag", () => {
    const before = `${BODY} {複習}`;
    const change = ChangeSet.of([{ from: 14, insert: "\n\n" }, { from: 2, to: 4, insert: "收尋" }], before.length);
    const after = change.apply(Text.of([before])).toString();
    const [m] = run([on(before, before)], before, after, { editorChanges: change });
    expect(m!.status).toBe("valid");
    expect(textOf(after, m!)).toBe(`${BODY.slice(14)} {複習}`);
  });
});

describe("the editor's hint, for paragraphs that read alike", () => {
  const TWIN = "記得複習";
  const hint = (id: string, from: number) => ({ id, from, to: from + TWIN.length });
  it("alone decides which of two took the first or the last line", () => {
    const before = `甲\n\n${TWIN}\n\n乙\n\n${TWIN}\n\n丙`;
    const anchors = [on(before, TWIN, "first", 0), on(before, TWIN, "second", 1)];
    const after = `${TWIN}\n\n甲\n\n乙\n\n丙\n\n${TWIN}`;
    const rewrite = ChangeSet.of({ from: 0, to: before.length, insert: after }, before.length);
    for (const [id, from] of [["second", 0], ["first", after.lastIndexOf(TWIN)]] as const) {
      const moved = run(anchors, before, after, { editorChanges: rewrite, carried: [hint(id, from)] });
      expect(moved.find((m) => m.anchorId === id), id).toMatchObject({ status: "valid", span: { from } });
    }
  });
  it("is believed for the very first and the very last line of the note", () => {
    const before = `甲\n\n${TWIN}\n\n乙\n\n${TWIN}`;
    const anchors = [on(before, TWIN, "first", 0), on(before, TWIN, "second", 1)];
    const after = `${TWIN}\n\n甲\n\n乙\n\n${TWIN}`;
    // the two swapped places: only the hints can say so
    const moved = run(anchors, before, after, { editorChanges: ChangeSet.of({ from: 0, to: before.length, insert: after }, before.length),
      carried: [hint("second", 0), hint("first", after.lastIndexOf(TWIN))] });
    expect(moved.map((m) => [m.anchorId, m.status, m.span.from])).toEqual([["first", "valid", after.lastIndexOf(TWIN)], ["second", "valid", 0]]);
  });
});

describe("paragraphs that read alike keep their order when they have to be found again", () => {
  const Q = "把今天的重點寫成三句話，並列出一個還不懂的地方";
  const before = `前言\n\n${Q}\n\n中間\n\n${Q}`;
  const after = `新的前言\n\n${Q}。\n\n新的中間\n\n${Q}。`;
  it("one copy left of two: the one that stood first gets it, whatever order they are read in", () => {
    const first = on(before, Q, "z-first", 0);
    const second = on(before, Q, "a-second", 1);
    for (const anchors of [[first, second], [second, first]]) {
      const valid = byWords(anchors, `新的前言\n\n${Q}。`).filter((m) => m.status === "valid");
      expect(valid.map((m) => [m.anchorId, m.changed])).toEqual([["z-first", true]]);
    }
  });
  it("one place left for two that stand nowhere: the same one gets it on every device", () => {
    const lost = (id: string): AnchorState => ({ ...on(before, Q, id), status: "lost", span: NO_POSITION });
    for (const anchors of [[lost("b"), lost("a")], [lost("a"), lost("b")]]) {
      const valid = byWords(anchors, `${Q}。`).filter((m) => m.status === "valid");
      expect(valid.map((m) => m.anchorId)).toEqual(["a"]);
    }
  });
  it("two copies that are still exactly where they were stay there, also when the positions are from another version", () => {
    const doc = `${Q}\n\n${Q}`;
    const moved = byWords([on(doc, Q, "first", 0), on(doc, Q, "second", 1)], doc);
    expect(moved.map((m) => [m.status, m.span.from])).toEqual([["valid", 0], ["valid", Q.length + 2]]);
  });
});

describe("positions from another version of the note", () => {
  // #3564: the old place is accepted when the words there merely START like the paragraph, though it stands whole further down.
  itFailsBecause(/expected \[ 'valid', \+?0 \] to deeply equal \[ 'valid', \d+ \]/)("a longer line that begins with the same words is not the paragraph", () => {
    const after = "記得買牛奶和雞蛋\n\n記得買牛奶";
    const [m] = byWords([on("記得買牛奶", "記得買牛奶")], after);
    expect([m!.status, m!.span.from]).toEqual(["valid", after.lastIndexOf("記得買牛奶")]);
  });
});

describe("what has to be written down is marked as changed", () => {
  const P = "雜湊表用鍵直接算出位置，碰撞要另外處理";
  it("a paragraph waiting to be looked up that is found in its old place stops waiting", () => {
    const doc = `甲\n\n${P}`;
    const waiting = { ...on(doc, P), recoveryPending: true };
    for (const trusted of [true, false]) {
      const [m] = run([waiting], doc, doc, { trusted: () => trusted });
      expect(m).toMatchObject({ status: "valid", recoveryPending: false, changed: true });
    }
  });
  it("a paragraph over the lookup limit is written as waiting", () => {
    const [valid, lost] = byWords([on(P, P, "v"), { ...on(P, P, "l"), status: "lost", span: NO_POSITION }], "完全不同的內容\n\n雜湊表的鍵", 0);
    expect(valid).toMatchObject({ status: "maybe", recoveryPending: true, changed: true });
    expect(lost).toMatchObject({ status: "lost", recoveryPending: true, changed: true });
  });
  it("the guess of a 「可能在這裡」 moves with the text, so confirming it takes the right line", () => {
    const edited = P.replace("雜湊表用鍵直接算出位置，碰撞要另外處理", "雜湊表把鍵算成位置，碰撞再另外處理");
    const [maybe] = byWords([on(P, P)], edited);
    expect(maybe!.status).toBe("maybe");
    const shifted = `上面多寫了一段\n\n${edited}`;
    const [again] = byWords([maybe!], shifted);
    expect(again).toMatchObject({ status: "maybe", changed: true, candidate: { from: shifted.indexOf(edited), to: shifted.length } });
    const [gone] = byWords([again!], "什麼都不剩");
    expect(gone).toMatchObject({ status: "lost", changed: true });
  });
  it("「可能在這裡」 that becomes unfindable on the very same lines is written down as lost", () => {
    const now = "雜湊表用鍵直接算出位置，換了完全不同的結尾喔";
    const [maybe] = byWords([on(P, P)], now);
    expect(maybe!.status).toBe("maybe");
    // same line, same length: the guess is the same place, only what is known about it changed
    const [lost] = byWords([maybe!], "雜湊表用鍵直接算，另一件不相干的事情寫在這裡");
    expect(lost).toMatchObject({ status: "lost", candidate: maybe!.candidate, changed: true });
  });
  it("a lost paragraph with no guess gets one when something faintly like it appears, without failing the save", () => {
    const lost: AnchorState = { ...on(P, P), status: "lost", span: NO_POSITION };
    const [m] = byWords([lost], "雜湊表用鍵直接算，另一件不相干的事寫這裡");
    expect(m).toMatchObject({ status: "lost", changed: true });
    expect(m!.candidate).not.toBeNull();
  });
  it("a paragraph given up as lost is not quietly revived just because something similar sits at its old place", () => {
    const old = "第一章的重點整理與練習題";
    const now = "第一章的重點摘要與練習題";
    const stale: AnchorState = { ...on(old, old), status: "lost" };
    const [m] = run([stale], old, now);
    expect(m!.status).not.toBe("valid");
  });
});

describe("deleting across the start of a paragraph", () => {
  it("still leaves it a real place on its own lines", () => {
    const P = "二分搜尋要先排序，再比較中間值";
    const before = `前面的一段話\n\n${P}`;
    const from = before.indexOf(P);
    const change = ChangeSet.of({ from: from - 1, to: from + 2 }, before.length);
    const after = `${before.slice(0, from - 1)}${before.slice(from + 2)}`;
    const [m] = run([on(before, P)], before, after, { editorChanges: change });
    expect(m).toMatchObject({ status: "valid", span: { from: 7, to: 20 } });
    expect(textOf(after, m!)).toBe("搜尋要先排序，再比較中間值");
  });
});

describe("the anchors the merge moves (moveAnchorFacts)", () => {
  it("has no lookup limit, keeps the positions of the valid ones only, and gives a lost one none", () => {
    const many = ["光合作用的產物是葡萄糖", "二分搜尋要先排序", "雜湊表碰撞用鏈結法", "最短路徑不能有負邊", "交換律不適用於矩陣乘法", "行程切換要保存暫存器", "虛擬記憶體靠分頁表", "三向交握建立連線"];
    const before = many.join("\n\n");
    const after = [...many].reverse().map((p) => `${p} `).join("\n\n");
    const facts = many.map((text, i) => {
      const a = on(before, text, `m${i}`);
      return { anchorId: a.anchorId, status: a.status, from: a.span.from, to: a.span.to, candidate: null,
        quote: a.quote.text, prefix: a.quote.prefix, suffix: a.quote.suffix, recoveryPending: false };
    });
    const moved = moveAnchorFacts(facts, before, after);
    expect(moved.map((f) => [f.status, f.recoveryPending, after.slice(f.from, f.to).trim()])).toEqual(many.map((p) => ["valid", false, p]));
    const [lost] = moveAnchorFacts([{ ...facts[0]!, status: "lost" }], before, "空白");
    expect(lost).toMatchObject({ status: "lost", from: 0, to: 0 });
  });
});

describe("the merge keeps two identical paragraphs apart", () => {
  it("by where they stood, also after something was written above them", () => {
    const before = "記得複習\n\n記得複習";
    const after = `新的一段\n\n${before}`;
    const facts = [0, 1].map((n) => {
      const a = on(before, "記得複習", `m${n}`, n);
      return { anchorId: a.anchorId, status: a.status, from: a.span.from, to: a.span.to, candidate: null,
        quote: a.quote.text, prefix: a.quote.prefix, suffix: a.quote.suffix, recoveryPending: false };
    });
    expect(moveAnchorFacts(facts, before, after).map((f) => [f.status, f.from])).toEqual([["valid", 6], ["valid", 12]]);
  });
});

describe("what a save says about how the text changed", () => {
  it("anything that is not that shape is ignored instead of failing the save", () => {
    for (const raw of [undefined, null, 3, "changes", {}, { device: "x" }]) expect(readEditorBodyChange(raw)).toBeUndefined();
  });
  it("keeps a device name of 1 to 64 characters and a list of hints up to its limit", () => {
    const read = (body: Record<string, unknown>) => readEditorBodyChange({ changes: [], ...body })!;
    expect(read({ device: "d".repeat(64) }).device).toBe("d".repeat(64));
    for (const device of ["", "d".repeat(65), 7]) expect(read({ device }).device).toBeNull();
    const hints = Array.from({ length: 1000 }, (_, i) => ({ id: `a${i}`, from: 0, to: 1 }));
    expect(read({ carried_anchors: hints }).carried).toHaveLength(1000);
    expect(read({ carried_anchors: [...hints, hints[0]] }).carried).toBeUndefined();
  });
});

// Past 2,000 differing lines the note is diffed in pieces (a find-and-replace over a long note). The paragraphs that did
// not change have to stay out of the change there too, or their anchors are looked up again or given up.
describe("a change over thousands of lines leaves the untouched lines alone", () => {
  const touched = (before: string, after: string) => {
    const change = deriveChangeSet(before, after);
    expect(change.apply(Text.of(before.split("\n"))).toString()).toBe(after);
    const ranges: Array<[number, number]> = [];
    change.iterChanges((from, to) => { ranges.push([from, to]); });
    return ranges;
  };
  // every 500th line is one of a kind (the note is cut into pieces there); `kept` lines do not change either
  const unique = (i: number) => i % 500 === 7;
  const kept = (i: number) => i % 100 === 50 || unique(i);
  for (const [name, keptLine] of [["each kept line is its own", (i: number) => `保留的第${i}段`], ["the kept lines all read the same", () => "記得帶傘"]] as const) {
    it(name, () => {
      const lines = Array.from({ length: 2_600 }, (_, i) => (unique(i) ? `單元 ${i}` : kept(i) ? keptLine(i) : `line number ${i} of the big note`));
      const before = lines.join("\n");
      const after = lines.map((l, i) => (kept(i) ? l : `  ${l}`)).join("\n");
      const ranges = touched(before, after);
      let at = 0;
      lines.forEach((line, i) => {
        // strictly inside a kept line nothing is removed or put in
        if (kept(i)) expect(ranges.filter(([from, to]) => (from === to ? from > at && from < at + line.length : from < at + line.length && at < to)), `line ${i}`).toEqual([]);
        at += line.length + 1;
      });
    });
  }
  it("edits inside lines, with lines added and removed", () => {
    const lines = Array.from({ length: 2_600 }, (_, i) => (unique(i) ? `單元 ${i}` : `line number ${i} of the big note`));
    const after = lines.flatMap((l, i) => (unique(i) ? [l] : i % 7 === 0 ? [] : i % 11 === 0 ? [l.replace("number", "NUMBER"), "a new line"] : [l.replace("of the", "in this")]));
    for (const [a, b] of [[lines, after], [after, lines]]) touched(a!.join("\n"), b!.join("\n"));
  });
});

describe("what a link to 「這一段」 points at (partSpanAt)", () => {
  const NOTE = [
    "開頭的話", "接著的第二行",
    "",
    "## 本週",
    "",
    "說明文字",
    "- 第一項",
    "  第一項的第二行",
    "  - 子項目",
    "- 第二項",
    "",
    "   ",
    "最後一段",
  ].join("\n");
  const part = (at: string, offset = 0) => {
    const span = partSpanAt(NOTE, NOTE.indexOf(at) + offset);
    return span && NOTE.slice(span.from, span.to);
  };
  it("a list item is that item with what is nested under it, not the whole list", () => {
    for (const at of ["第一項", "第一項的第二行"]) expect(part(at), at).toBe("- 第一項\n  第一項的第二行\n  - 子項目");
    expect(part("子項目")).toBe("  - 子項目");
    expect(part("第二項")).toBe("- 第二項");
    expect(part("- 第二項")).toBe("- 第二項");
    expect(part("- 第二項", "- 第二項".length)).toBe("- 第二項");
  });
  it("a heading is its one line, other text is its whole paragraph, a blank line is nothing", () => {
    expect(part("本週")).toBe("## 本週");
    expect(partSpanAt("## 標題\n緊接的內文", 3)).toEqual({ from: 0, to: 5 });
    expect(partSpanAt("緊接的內文\n## 標題", 8)).toEqual({ from: 6, to: 11 });
    for (const at of ["接著的第二行", "開頭的話"]) expect(part(at), at).toBe("開頭的話\n接著的第二行");
    expect(part("說明文字")).toBe("說明文字\n- 第一項\n  第一項的第二行\n  - 子項目\n- 第二項");
    expect(part("最後一段")).toBe("最後一段");
    expect(partSpanAt(NOTE, NOTE.indexOf("   ") + 1)).toBeNull();
    expect(partSpanAt(NOTE, -1)).toBeNull();
    expect(partSpanAt(NOTE, NOTE.length + 1)).toBeNull();
  });
  it("the ends of the note are still inside it", () => {
    expect(blockSpanAt(NOTE, NOTE.length)).toEqual({ from: NOTE.indexOf("最後一段"), to: NOTE.length });
    expect(blockSpanAt("\n第二行", 2)).toEqual({ from: 1, to: 4 });
    expect(blockSpanAt("第一行\n", 0)).toEqual({ from: 0, to: 3 });
    expect(blockSpanAt("\n第二行", 0)).toBeNull();
    expect(blockSpanAt("第一段\n   \n第二段", 0)).toEqual({ from: 0, to: 3 });
  });
});

describe("which anchor changes are recorded", () => {
  it("only a change of state, named after where it ended up", () => {
    expect(anchorEventFor("valid", "valid")).toBeNull();
    expect(anchorEventFor("lost", "lost")).toBeNull();
    expect(anchorEventFor("maybe", "valid")).toBe(ANCHOR_EVENTS.confirmed);
    expect(anchorEventFor("valid", "maybe")).toBe(ANCHOR_EVENTS.maybe);
    expect(anchorEventFor("valid", "lost")).toBe(ANCHOR_EVENTS.lost);
  });
});
