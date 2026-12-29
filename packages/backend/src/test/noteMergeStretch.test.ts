// The paragraph merge over histories where words, emoji and whole paragraphs repeat (services/noteMerge/compose.ts). Every word a generator writes
// carries a hidden identity, so a doubled or a lost one is told apart from another word that looks the same.
// Replay a red run: NOTE_MERGE_SEED=<n>.
import { describe, expect, it, vi } from "vitest";
import { composeParagraphs } from "../services/noteMerge/compose.js";
import { splitUnits } from "../services/eventLog/bodyMergeMoves.js";
import { makeRng, type Rng } from "./helpers/distSim/rng.js";
import { seedFrom } from "./helpers/propsConfig.js";

const paras = (...p: string[]) => p.join("\n\n") + "\n";
const two = (base: string, x: string, y: string) =>
  composeParagraphs(base, [{ writer: { origin: "b", seq: 1 }, text: x }, { writer: { origin: "a", seq: 1 }, text: y }]);
const keysOf = (text: string) => splitUnits(text).units.map((u) => u.key);
/** Writers A, B, C…; the first listed wins a conflict. */
const writers = (base: string, texts: readonly string[]) => composeParagraphs(base, texts.map((text, k) => ({ writer: { origin: "abcd"[k]!, seq: 1 }, text })));

/** The conflict texts that do not stand, paragraph after paragraph, in the text of the writer they are said to be from (two writers, `x` winning). */
function notOwnText(r: { conflicts: ReadonlyArray<{ incoming: string; current: string }> }, x: string, y: string): string[] {
  const run = (part: string, whole: string) => {
    const [p, w] = [keysOf(part), keysOf(whole)];
    return !p.length || w.some((_, i) => p.every((key, k) => w[i + k] === key));
  };
  return r.conflicts.flatMap((c) => [
    ...(run(c.incoming, x) ? [] : [`shown as the winner's: ${JSON.stringify(c.incoming)}`]),
    ...(run(c.current, y) ? [] : [`offered as the other's: ${JSON.stringify(c.current)}`]),
  ]);
}

describe("one side holds all the other wrote, and more around it", () => {
  // a save whose answer was lost is sent again with what was typed since: the same typing, not another version of it
  it.each([
    ["a paragraph after it", paras("a", "b"), paras("a", "b typed"), paras("a", "b typed", "c")],
    ["a short one", paras("好"), paras("好的"), paras("好的", "打電話")],
    ["a list item", "- 蛋\n", "- 雞蛋一盒\n", "- 雞蛋一盒\n- 米\n"],
    ["a paragraph before it", paras("好"), paras("好的"), paras("打電話", "好的")],
    ["two rewritten, one more after", paras("x", "y"), paras("P", "Q"), paras("P", "Q", "R")],
  ])("%s: the more is taken, whoever is first, and nothing is asked", (_, base, less, more) => {
    expect(two(base, less, more)).toMatchObject({ clean: true, merged: more });
    expect(two(base, more, less)).toMatchObject({ clean: true, merged: more });
  });

  it.each([
    ["the more is text the other took out", paras("hello world"), paras("hello"), paras("hello", "world")],
    ["the other left fewer paragraphs than there were", paras("x", "y"), paras("P"), paras("P", "Q")],
  ])("%s: asked", (_, base, less, more) => {
    expect(two(base, less, more)).toMatchObject({ clean: false });
    expect(two(base, more, less)).toMatchObject({ clean: false });
  });
});

describe("two sides wrote the same paragraphs over other paragraphs", () => {
  // the one rewrote the first two, the other the last two: as many paragraphs, not the same ones
  it("a paragraph one side replaced does not come back with nothing asked", () => {
    const base = paras("蘋果樹", "河岸邊", "山頂上"), same = ["斑馬在跑", "小提琴聲", "十根蠟燭", "一顆彈珠"];
    const first = paras("木琴", "雨傘", ...same, "山頂上"), last = paras("蘋果樹", ...same);
    for (const [mine, other] of [[first, last], [last, first]] as const) expect(two(base, mine, other)).toMatchObject({ clean: false, merged: mine });
  });
});

describe("the paragraph merge: what review found", () => {
  it.each([
    ["one copy of a paragraph held twice deleted on each side", paras("買牛奶", "買牛奶", "明天"), paras("買牛奶", "明天"), paras("買牛奶", "明天交作業")],
    ["a repeated word, also in another deleted paragraph", paras("over sat a", "and a cat"), paras("over sat", "a Q1"), paras("over sat", "a", "and a cat")],
    ["the same in Chinese", paras("圖借寫", "午寫下"), paras("圖借", "寫Q"), paras("圖借", "寫", "午寫下")],
    ["an emoji", paras("over sat 😀", "and cat old"), paras("over sat", "😀 !", "and cat old"), paras("over sat", "😀")],
    ["a Latin word cut inside", paras("alphabeta", "gamma"), paras("alpha", "beta Q", "gamma"), paras("alpha", "beta")],
    ["two neighbours both rewritten", paras("甲乙丙", "丁戊己", "尾"), paras("one thing", "two thing", "尾"), paras("uno", "dos", "尾")],
    ["one sentence moved to two places", paras("甲。乙句。", "丙。", "丁。"), paras("甲。", "丙。乙句。", "丁。"), paras("甲。", "丙。", "丁。乙句。")],
    ["a sentence both cut, pasted as new text at two places", paras("甲。乙句。", "丙。", "丁。"), paras("甲。", "乙句。一", "丙。", "丁。"), paras("甲。", "丙。", "丁。", "乙句。二")],
    ["the same sentence cut alike, while the stretch that pastes it drops another copy of its word",
      paras("the 寫", "w0 下", "w0 下", "👍", "w0 下"), paras("the 下 寫", "w0 下", "w3", "👍", "w0"), paras("下", "the 寫", "w0 下", "w0 下", "👍", "w0")],
    ["both removed a paragraph and each wrote its one word somewhere else", paras("a w0 w1", "cat", "cat", "w2 w3 w4"), paras("w5", "w3 a", "cat", "cat", "w2 w4"),
      paras("cat", "cat", "w2 w3 w4", "a")],
    ["both turned a short line into the same unrelated one, and each kept its character somewhere else", paras("一丁", "丂七", "丄丅"),
      paras("丂丈七", "丂丆万", "丄丅"), paras("一丁", "丂丆万", "丂")],
    ["a paragraph copied, and another copied above it, while the other side removes the first", paras("👍", "的 下 寫"), paras("的 下 寫", "👍", "的 下 寫", "👍"), paras("的 下 寫")],
  ])("%s: not said merged", (_name, base, x, y) => {
    for (const r of [two(base, x, y), two(base, y, x)]) {
      expect(r).not.toBeNull();
      expect(r!.clean, r!.merged).toBe(false);
      expect(r!.conflicts.length).toBeGreaterThan(0);
    }
  });

  // cut alike and pasted by each side somewhere else, where the paste touches the edge of what was cut alike, or is itself alike
  const BASE5 = paras("甲。乙句。", "一", "丙", "丁", "戊");
  const BASE7 = paras("甲。乙句。", "一", "丙", "二", "丁", "三", "戊");
  it.each([
    ["two writers, inserted at the edge of the span cut alike", paras("牛奶、蛋", "---", "牛奶、蛋", "明天"),
      [paras("牛奶", "牛奶、蛋", "---", "蛋", "明天"), paras("牛奶、蛋", "---", "蛋", "明天", "---", "記得牛奶")]],
    ["three writers, inserted at the edge", BASE5,
      [paras("甲。", "一", "丙", "丁", "戊", "記得乙句。"), paras("甲。", "一", "丙。乙句。", "丁"), paras("甲。乙句。", "一", "丙", "丁")]],
    ["three writers, the paste is itself a span changed alike", BASE7,
      [paras("甲。", "一", "丙。乙句。", "二", "丁", "三", "戊"), paras("甲。", "一", "丙。乙句。", "二", "丁", "三", "戊。改"), paras("甲。", "一", "丙", "二", "丁。乙句。", "三", "戊")]],
  ])("%s: not said merged", (_name, base, texts) => {
    for (const r of [writers(base, texts), writers(base, [...texts].reverse())]) {
      expect(r).not.toBeNull();
      expect(r!.clean, r!.merged).toBe(false);
    }
  });

  // beside another paragraph's conflict, the same two faults: the whole text is the conflict then, so nothing is shown twice or once too few
  it.each([
    ["a sentence pasted twice", paras("牛奶、蛋", "---", "牛奶、蛋", "明天", "尾"), paras("牛奶", "牛奶、蛋", "---", "蛋", "明天", "尾甲"),
      paras("牛奶、蛋", "---", "蛋", "明天", "---", "記得牛奶", "尾乙")],
  ])("with another conflict in the same note, %s: it is in the conflict", (_name, base, x, y) => {
    for (const [first, second] of [[x, y], [y, x]] as const) {
      const r = writers(base, [first, second]);
      expect(r).toEqual({ merged: first, clean: false, conflicts: [{ base, incoming: first, current: second, before: "", after: "" }] });
    }
  });

  // what one writer added stands after what the other rewrote last: it must stay a paragraph of its own, not a row of the table or a line of the quote
  const TABLE = "| 科目 | 分數 |\n| --- | --- |\n| 國文 | 80 |";
  const OTHER = "| 日期 | 事情 |\n| --- | --- |\n| 1/5 | 期末 |";
  it.each([
    ["a table after a table", TABLE, TABLE.replace("80", "85"), OTHER],
    ["text after a table", TABLE, TABLE.replace("80", "85"), "記得訂正。"],
    ["text after a quote", "> 老師說的話", "> 老師說過的話", "記得訂正。"],
    ["a quote after a quote", "> 老師說的話", "> 老師說過的話", "> 助教說的話"],
  ])("added after the last block the other writer rewrote, %s: a blank line keeps them apart", (_name, block, edited, added) => {
    const r = two(paras("成績", block), paras("成績", edited), paras("成績", block, added));
    expect(r).toEqual({ merged: paras("成績", edited, added), clean: true, conflicts: [] });
  });

  it.each([["rewritten", "- 牛奶", "- 豆漿"], ["ticked", "- [ ] 牛奶", "- [x] 牛奶"]])(
    "a table added after the list item the other writer %s: each stays itself", (_name, item, edited) => {
      const r = two(paras(item), paras(edited), paras(item, TABLE));
      expect(r).toEqual({ merged: paras(edited, TABLE), clean: true, conflicts: [] });
    });

  it.each([
    ["a table and text", TABLE, "記得訂正。"],
    ["two tables", TABLE, OTHER],
  ])("both add at the end, %s: each stays itself", (_name, x, y) => {
    const r = two("成績\n", paras("成績", x), paras("成績", y));
    expect(r?.clean).toBe(true);
    expect(keysOf(r!.merged).sort()).toEqual(["成績", x, y].sort());
    expect(r!.merged).not.toMatch(/\|\n[^|\n]|\|\n\| ---[^\n]*\n\| 1\/5[^\n]*\n\| 科目/);
    expect(r!.merged).toContain(`\n\n${x.split("\n")[0]}`);
    expect(r!.merged).toContain(`\n\n${y.split("\n")[0]}`);
  });

  // an insertion and a rewrite can begin at the same base paragraph: the insertion comes first, or what was rewritten is written a second time
  it("an insertion where a rewrite begins, beside the other writer's join: each side of the conflict is that writer's own text", () => {
    const base = paras("第一段在講牛奶", "第二段在講雞蛋", "尾巴");
    const a = paras("第一段在講牛奶甲", "全新插入內容", "第二段在講雞蛋甲", "尾巴");
    const b = paras("第一段在講牛奶，第二段在講雞蛋", "尾巴");
    for (const [x, y] of [[a, b], [b, a]] as const) {
      const r = writers(base, [x, y])!;
      expect(r.merged).toBe(x);
      expect(notOwnText(r, x, y)).toEqual([]);
    }
  });

  // a join that adds no punctuation makes one run of letters of the two: the removed paragraph is still seen inside it
  it.each([
    ["removed, the other joins it to the next", paras("牛奶和雞蛋", "尾巴改"), paras("買菜清單牛奶和雞蛋", "尾巴")],
    ["the second removed, the other joins the two", paras("買菜清單", "尾巴改"), paras("買菜清單牛奶和雞蛋", "尾巴")],
    ["rewritten, the other joins it to the next", paras("買菜清單二", "牛奶和雞蛋", "尾巴"), paras("買菜清單牛奶和雞蛋", "尾巴")],
    ["removed, the other splits it", paras("尾巴改"), paras("買菜清單", "牛奶和雞蛋", "尾巴")],
  ])("a paragraph %s, no punctuation: asked, and nothing stands twice", (name, x, y) => {
    const base = name.endsWith("splits it") ? paras("買菜清單牛奶和雞蛋", "尾巴") : paras("買菜清單", "牛奶和雞蛋", "尾巴");
    for (const [first, second] of [[x, y], [y, x]] as const) {
      const r = writers(base, [first, second])!;
      expect(r.clean, r.merged).toBe(false);
      expect(notOwnText(r, first, second)).toEqual([]);
      for (const word of ["買菜清單", "牛奶和雞蛋"]) expect(r.merged.split(word).length, r.merged).toBeLessThanOrEqual(2);
    }
  });

  it("a paragraph removed, the other joins it to the next and rewords part of it: still asked", () => {
    const base = paras("週五前要交作業系統的第三次報告", "記得附上程式碼", "尾巴");
    const [removed, joined] = [paras("記得附上程式碼", "尾巴改"), paras("週五前要交作業系統第三次書面報告記得附上程式碼", "尾巴")];
    for (const [x, y] of [[removed, joined], [joined, removed]] as const) {
      const r = writers(base, [x, y])!;
      expect(r.clean, r.merged).toBe(false);
    }
  });

  // two blocks that no writer had standing next to each other get a blank line, or Markdown may read the second as part of the first
  const HTML = "<div>公告</div>";
  it.each([
    ["a table after a quote", "> 老師說的話", "> 老師說過的話", TABLE],
    ["a list from 2 after text", "今天的事", "今天要做的事", "2. 交作業"],
    ["code after a line of HTML", HTML, "<div>新公告</div>", "```\nlet a = 1;\n```"],
    ["a list after a line of HTML", HTML, "<div>新公告</div>", "- 交作業"],
    ["a numbered list after a line of HTML", HTML, "<div>新公告</div>", "1. 交作業"],
    ["a heading after a line of HTML", HTML, "<div>新公告</div>", "## 作業"],
  ])("%s, from two writers: a blank line between them", (_name, block, edited, added) => {
    const last = two(paras("成績", block), paras("成績", edited), paras("成績", block, added));
    expect(last).toEqual({ merged: paras("成績", edited, added), clean: true, conflicts: [] });
    const both = two("成績\n", paras("成績", block), paras("成績", added))!;
    expect(both.clean).toBe(true);
    expect([paras("成績", block, added), paras("成績", added, block)]).toContain(both.merged);
  });

  it("two list items from two writers stay one list", () => {
    expect(two("成績\n", "成績\n\n- 甲\n", "成績\n\n- 乙\n")?.merged).toMatch(/- [甲乙]\n- [甲乙]\n$/);
  });

  it("a paragraph only one side changed is taken, though its neighbour is in conflict", () => {
    const r = two(paras("一", "二"), paras("一", "二乙"), paras("一甲", "二甲"));
    expect(r?.merged).toBe(paras("一甲", "二乙"));
    expect(r?.conflicts).toEqual([{ base: "二\n", incoming: "二乙\n", current: "二甲\n", before: "\n", after: "" }]);
  });

  it("one side rewrites ten paragraphs and the other the sixth: the other nine are shown", () => {
    const base = Array.from({ length: 10 }, (_, i) => `第 ${i} 段的內容`);
    const mine = base.map((p) => `${p}，甲改過`);
    const theirs = base.map((p, i) => (i === 5 ? `${p}，乙改過` : p));
    const r = two(paras(...base), paras(...theirs), paras(...mine));
    expect(r?.merged).toBe(paras(...mine.map((p, i) => (i === 5 ? theirs[5]! : p))));
    expect(r?.conflicts).toHaveLength(1);
  });

  it("ten rewritten and one added among them, the other changes the sixth: still only the sixth conflicts", () => {
    const base = Array.from({ length: 10 }, (_, i) => `第 ${i} 段的內容`);
    const mine = base.map((p) => `${p}，甲改過`);
    mine.splice(3, 0, "全新的一段話");
    const theirs = base.map((p, i) => (i === 5 ? `${p}，乙改過` : p));
    const r = two(paras(...base), paras(...theirs), paras(...mine));
    expect(r?.merged).toBe(paras(...mine.map((p, i) => (i === 6 ? theirs[5]! : p))));
    expect(r?.conflicts).toHaveLength(1);
  });

  it("one side removes what the other rewrote and adds elsewhere: the addition is shown, not a conflict of the whole text", () => {
    const r = two(paras("準備公式1", "背誦筆記"), paras("準備公式1，安裝名單", "背誦筆記"), paras("背誦筆記", "準備單字"));
    expect(r?.merged).toBe(paras("準備公式1，安裝名單", "背誦筆記", "準備單字"));
  });

  it("a paragraph that grew by a clause, its neighbour removed: it is still that paragraph, and only the neighbour conflicts", () => {
    const r = two(paras("練習投影片。", "準備圖表。", "尾"), paras("練習投影片。", "準備圖表改。", "尾"), paras("練習投影片，預約會議室三間。", "尾"));
    expect(r?.merged).toBe(paras("練習投影片，預約會議室三間。", "準備圖表改。", "尾"));
    expect(r?.conflicts).toHaveLength(1);
  });

  it("a paragraph and the code block after it replaced by two sentences, the other changes the paragraph: the two are one conflict", () => {
    const code = "```\nlet total = 0;\n```";
    const r = two(paras("P1", "P2", code, "P4"), paras("P1", "P2 by B.", code, "P4"), paras("P1", "P2 by A.", "Alder explains it.", "P4"));
    expect(r?.merged).toBe(paras("P1", "P2 by B.", code, "P4"));
    expect(r?.conflicts).toHaveLength(1);
  });

  it.each([
    ["split in two", paras("前半句。後半句。", "尾"), paras("前半句。", "後半句。", "尾"), paras("前半句。後半句改。", "尾")],
    ["joined into one", paras("第一件事情", "第二件事情", "尾"), paras("第一件事情，第二件事情", "尾"), paras("第一件事情", "第二件事情改", "尾")],
    ["a sentence moved to the neighbour", paras("開頭。搬走的句子。", "鄰居。", "尾"), paras("開頭。", "鄰居。搬走的句子。", "尾"), paras("開頭改。搬走的句子。", "鄰居。", "尾")],
  ])("%s on one side: the paragraphs concerned are one conflict, nothing shown twice", (_name, base, x, y) => {
    for (const [first, second] of [[x, y], [y, x]] as const) {
      const r = writers(base, [first, second]);
      expect(r?.merged).toBe(first);
      expect(r?.conflicts).toHaveLength(1);
    }
  });

  it("a list item followed by a paragraph another writer left first: a blank line keeps them apart", () => {
    const r = two("- 的\n\nb天\n", "- 牛奶\n- 的\n\nb天\n", "b天\n");
    expect(r).toEqual({ merged: paras("- 牛奶", "b天"), clean: true, conflicts: [] });
  });

  it("the answer does not depend on how fast the machine is", () => {
    const base = Array.from({ length: 10_000 }, (_, i) => `第 ${i} 段的內容 ${i}`);
    const x = base.map((p, i) => (i % 4 === 0 ? `${p}甲` : p));
    const y = base.map((p, i) => (i === 400 ? `${p}乙` : p));
    const run = () => two(paras(...base), paras(...x), paras(...y));
    const quick = run();
    // the line diff gives up by the clock: here every look at it is a second later than the one before
    let now = 0;
    const clock = vi.spyOn(Date.prototype, "getTime").mockImplementation(() => (now += 1000));
    try {
      expect(run()).toEqual(quick);
    } finally {
      clock.mockRestore();
    }
    expect(quick?.clean).toBe(false);
  });

  it("a conflict covers the stretches that overlap, and the rest is merged", () => {
    const base = paras("一", "二", "三", "四", "五");
    const r = two(base, paras("一二", "三", "四", "五"), paras("一", "二乙", "三", "四", "五乙"));
    expect(r?.merged).toBe(paras("一二", "三", "四", "五乙"));
    expect(r?.conflicts).toEqual([{ base: "一\n\n二\n", incoming: "一二\n", current: "一\n\n二乙\n", before: "", after: "\n" }]);
  });

  // from the texts, the side that did not paste it removed it
  it("both cut a sentence alike and only one pastes it: asked", () => {
    const base = paras("甲。乙句子很長。", "丙。", "丁。", "戊。");
    const r = two(base, paras("甲。", "丙。", "丁。乙句子很長。", "戊。"), paras("甲。", "丙。", "丁。", "戊。新"));
    expect(r?.clean).toBe(false);
  });

  it("one side removes a paragraph, the other moves it and edits it: asked", () => {
    const base = paras("開頭一段。", "要買的東西有牛奶雞蛋和麵包。", "中間一段。", "結尾一段。");
    const gone = paras("開頭一段。", "中間一段。", "結尾一段。");
    const moved = paras("開頭一段。", "中間一段。", "結尾一段。", "要買的東西有牛奶雞蛋和麵包，記得帶袋子。");
    for (const [x, y] of [[gone, moved], [moved, gone]] as const) {
      const r = two(base, x, y)!;
      expect(r.merged).toBe(x);
      expect(r.conflicts.map((c) => c.base.trim())).toEqual(["要買的東西有牛奶雞蛋和麵包。"]);
    }
  });

  it("a paragraph held twice and untouched stays twice beside changes elsewhere", () => {
    const base = paras("頭", "同", "中", "同", "尾");
    expect(two(base, paras("頭改", "同", "中", "同", "尾"), paras("頭", "同", "中", "同", "尾改"))?.merged).toBe(paras("頭改", "同", "中", "同", "尾改"));
  });
});

// ---- random histories ----------------------------------------------------------------------------------------------------------------------------

/** A word as written once: `id` is who it is, `text` what it looks like. */
type Word = { id: number; text: string };
type Para = Word[];
const COMMON = ["a", "the", "的", "下", "😀", "👍", "cat", "寫"];

function generator(rng: Rng) {
  let next = 0, rare = 0;
  const word = (): Word => ({ id: next++, text: rng.chance(0.5) ? rng.pick(COMMON) : `w${rare++}` });
  const copy = (p: Para): Para => p.map((w) => ({ id: next++, text: w.text }));
  const paragraph = (): Para => Array.from({ length: 1 + rng.int(3) }, word);

  const base: Para[] = [];
  for (let i = 0, n = 2 + rng.int(4); i < n; i++) base.push(base.length && rng.chance(0.35) ? copy(rng.pick(base)) : paragraph());

  /** A sentence cut out of one paragraph; `paste` puts it, the same words, somewhere else. */
  const cut = (mine: Para[], at: number) => {
    const p = mine[at]!;
    const piece = p.splice(rng.int(p.length), 1 + rng.int(2));
    if (!p.length) mine.splice(at, 1);
    return piece;
  };
  const paste = (mine: Para[], piece: Para) => {
    const to = rng.int(mine.length + 1);
    if (to === mine.length || rng.chance(0.3)) mine.splice(to, 0, [...piece]);
    else mine[to]!.splice(rng.int(mine[to]!.length + 1), 0, ...piece);
  };

  /** Writers who all start from the same cut (none: a `shared` of null): each then pastes it where they like and goes on. */
  const sharedCut = (): { from: Para[]; piece: Para } | null => {
    const from = base.map((p) => [...p]);
    // of a paragraph held twice when there is one: which copy was cut is then not told by the text
    const looks = count(from.map((p) => p.map((w) => w.text).join(" ")));
    const long = from.flatMap((p, i) => (p.length > 1 ? [i] : []));
    const twice = long.filter((i) => looks.get(from[i]!.map((w) => w.text).join(" "))! > 1);
    return long.length ? { from, piece: cut(from, rng.pick(twice.length ? twice : long)) } : null;
  };

  const write = (shared: ReturnType<typeof sharedCut> = null) => {
    const mine = (shared?.from ?? base).map((p) => [...p]);
    if (shared && rng.chance(0.7)) paste(mine, shared.piece);
    for (let step = 0, steps = 1 + rng.int(3); step < steps; step++) {
      const at = rng.int(mine.length), kind = rng.next(), p = mine[at];
      if (!p) mine.push(paragraph());
      else if (kind < 0.18) p.splice(rng.int(p.length + 1), 0, word());
      else if (kind < 0.26 && p.length > 1) p.splice(rng.int(p.length), 1);
      else if (kind < 0.38 && p.length > 1) { const cut = 1 + rng.int(p.length - 1); mine.splice(at, 1, p.slice(0, cut), p.slice(cut)); }
      else if (kind < 0.44 && mine[at + 1]) mine.splice(at, 2, [...p, ...mine[at + 1]!]);
      else if (kind < 0.56) mine.splice(at, 1);
      else if (kind < 0.64) mine.splice(rng.int(mine.length + 1), 0, paragraph());
      else if (kind < 0.70) mine.splice(rng.int(mine.length + 1), 0, copy(rng.pick(base)));
      else if (kind < 0.76) mine[at] = paragraph();
      else if (p.length > 1) paste(mine, cut(mine, at)); // moved: the same words, the same identities
    }
    return mine;
  };
  return { base, write, sharedCut };
}

const render = (ps: Para[]) => paras(...ps.map((p) => p.map((w) => w.text).join(" ")));
const tokens = (text: string) => text.split(/\s+/).filter(Boolean);
const count = <T>(xs: readonly T[]) => xs.reduce((m, x) => m.set(x, (m.get(x) ?? 0) + 1), new Map<T, number>());

/**
 * What a result must hold, asked of the identities. Words that look alike cannot be told apart in the text, so each question is one about how often a
 * look stands there: the copies that must be there at least (typed, or untouched by all), and at most (every identity once). A paragraph shown too
 * seldom is wrong either way; the rest is asked of a result `said` merged (a conflict shows one side's paragraphs, which may hold what another moved).
 */
function problems(base: Para[], sides: Para[][], merged: string, said: boolean): string[] {
  const out: string[] = [];
  const got = count(tokens(merged));
  // (c) a paragraph is shown at least as often as the base has it less what every side took out (two sides may each have taken another copy), plus what
  // all of them added
  const pm = count(keysOf(merged)), inBase = count(keysOf(render(base)));
  const texts = sides.map((side) => count(keysOf(render(side))));
  for (const [key] of texts[0]!) {
    const was = inBase.get(key) ?? 0, each = texts.map((c) => c.get(key) ?? 0);
    const must = Math.max(0, was - each.reduce((gone, n) => gone + Math.max(0, was - n), 0)) + Math.max(0, Math.min(...each) - was);
    if ((pm.get(key) ?? 0) < must) out.push(`(c) "${key}" shown less often`);
  }
  if (!said) return out;
  // (a) a base word at most once, plus what any side typed
  const all = new Map<number, string>([base, ...sides].flat(2).map((w) => [w.id, w.text]));
  const most = count([...all.values()]);
  for (const [look, n] of got) if (n > (most.get(look) ?? 0)) out.push(`(a) ${look} ${n} times, at most ${most.get(look) ?? 0}`);
  // a word one side deleted may stand only if another did something with it (moved it, say); left in its paragraph as it was, it must not come back
  const shape = (p: Para) => p.map((w) => w.id).join();
  const asBefore = new Set(base.map(shape));
  // a side that still shows a base paragraph's very text holds its words, whoever typed them there: the text cannot say otherwise
  const looks = sides.map((side) => new Set(keysOf(render(side))));
  const ids = sides.map((side, k) => new Set([...side.flat(), ...base.filter((p) => looks[k]!.has(keysOf(render([p]))[0]!)).flat()].map((w) => w.id)));
  const untouched = (side: Para[], id: number) => side.some((p) => asBefore.has(shape(p)) && p.some((w) => w.id === id));
  // of a paragraph the base holds twice, the text does not say which copy a side removed: (c) is what speaks for those
  const copies = count(base.map((p) => p.map((w) => w.text).join(" ")));
  const onlyOnce = new Set(base.filter((p) => copies.get(p.map((w) => w.text).join(" ")) === 1).flat().map((w) => w.id));
  const gone = [...all].filter(([id]) => onlyOnce.has(id) && ids.some((has) => !has.has(id)) && sides.every((side, k) => !ids[k]!.has(id) || untouched(side, id)));
  const goneIds = new Set(gone.map(([id]) => id));
  const must = count([...all].filter(([id]) => !goneIds.has(id)).map(([, look]) => look));
  // (b) is asked as a reader can see it: a word retyped just like one taken out at its place is the same text, so a side's typing is what it holds more of
  const had = count(tokens(render(base)));
  for (const side of sides) for (const [look, n] of count(tokens(render(side)))) {
    if ((got.get(look) ?? 0) < n - (had.get(look) ?? 0)) out.push(`(b) ${look} typed and gone`);
  }
  // sides showing the very same text are one version
  if (new Set(sides.map(render)).size > 1) for (const [id, look] of gone) if ((got.get(look) ?? 0) > (must.get(look) ?? 0)) out.push(`(d) ${look} (#${id}) is back`);
  return out;
}

const SEED = seedFrom("NOTE_MERGE_SEED");
const FIXED = 20261225;
// NOTE_MERGE_STRETCH_RUNS: the mutation gate draws fewer (vitest.mutation.changedLines.config.ts).
const RUNS = Number(process.env.NOTE_MERGE_STRETCH_RUNS ?? 30_000);

describe("the paragraph merge: random histories with repeated words, emoji and paragraphs", () => {
  it.each([["the fixed seed", FIXED], ["a fresh seed", SEED]])("%s: what is said merged holds every property", (_name, seed) => {
    const tally = { merged: 0, conflict: 0, none: 0 };
    for (let i = 0; i < RUNS; i++) {
      const rng = makeRng(seed + i);
      const g = generator(rng);
      // two or three writers; sometimes all of them first cut the same sentence, and each pastes it where they like
      const shared = rng.chance(0.3) ? g.sharedCut() : null;
      const sides = Array.from({ length: rng.chance(0.6) ? 2 : 3 }, () => g.write(shared));
      const [base, texts] = [render(g.base), sides.map(render)];
      const r = writers(base, texts);
      tally[!r ? "none" : r.clean ? "merged" : "conflict"]++;
      if (!r) continue;
      const where = `NOTE_MERGE_SEED=${seed} run ${i}\nbase:\n${base}--- ${texts.join("---\n")}===\n${r.merged}`;
      // (e) asked again, with a side held twice, and the other way round
      expect(writers(base, texts), where).toEqual(r);
      expect(composeParagraphs(base, [...texts, texts[0]!].map((text, k) => ({ writer: { origin: "abcd"[k % texts.length]!, seq: 1 }, text })))?.merged, where).toBe(r.merged);
      expect(problems(g.base, sides, r.merged, r.clean), where).toEqual([]);
      if (texts.length === 2 && texts[0] !== texts[1] && texts.every((t) => t !== base)) expect(notOwnText(r, texts[0]!, texts[1]!), where).toEqual([]);
      if (!r.clean) continue;
      // the same writers listed the other way round (who wrote what decides the order at one point, the list does not)
      // (two who sent one text are one writer's version: the caller names each text once)
      const swapped = composeParagraphs(base, texts.map((text) => ({ writer: { origin: "abcd"[texts.indexOf(text)]!, seq: 1 }, text })).reverse());
      expect(swapped?.clean, where).toBe(true);
      expect(swapped?.merged, where).toBe(r.merged);
    }
    console.log(`[note-merge-stretch] seed ${seed}, ${RUNS}: ${JSON.stringify(tally)}`);
    expect(tally.merged).toBeGreaterThan(RUNS / 20);
  }, 300_000);
});
