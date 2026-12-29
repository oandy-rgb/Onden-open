// The words of both versions (services/paragraphUnion.ts), and the memory it takes on a long note.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { mergeSavedTextByParagraphs } from "./noteMerge/index.js";
import { noteWith, paragraphUnion, wordsOfBoth } from "./paragraphUnion.js";

const HEAP_MB = 256;

describe("paragraphUnion", () => {
  it("places each paragraph only the other text has where it stands there", () => {
    expect(paragraphUnion("a\n\nb1\n\nc\n", "x\n\na\n\nb2\n\nc\n")).toBe("x\n\na\n\nb1\n\nb2\n\nc\n");
    expect(paragraphUnion("- a\n- b1\n", "- a\n- b2\n")).toBe("- a\n- b1\n- b2\n");
    expect(paragraphUnion("a\n\nb\n", "b\n")).toBe("a\n\nb\n");
  });

  // a table of paragraphs × paragraphs does not fit: 40,000 items are 1.6 billion cells. Judged by a heap cap, not by time
  it(`joins two 40,000-item lists within a ${HEAP_MB} MB heap`, () => {
    const script = `
      import { noteWith, paragraphUnion } from ${JSON.stringify(fileURLToPath(new URL("./paragraphUnion.ts", import.meta.url)))};
      const items = Array.from({ length: 40000 }, (_, i) => "- item " + i);
      const shown = items.join("\\n");
      // the first and last item differ too, so the common head and tail cover nothing
      const other = ["- start", ...items.slice(1, 20000), "- middle", ...items.slice(20000, -1), "- end"].join("\\n");
      process.stdout.write(String(paragraphUnion(shown, other).split("\\n").length));
    `;
    const out = execFileSync(process.execPath, [`--max-old-space-size=${HEAP_MB}`, "--import", "tsx", "--input-type=module", "-e", script],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    expect(out).toBe("40003");
  }, 120_000);
});

describe("noteWith", () => {
  it("keeps the note's own private-use characters and every block, with many blocks both sides touched", () => {
    const block = (s: string) => `\`\`\`\n${s}\n\`\`\``;
    const note = (changed: Record<number, string> = {}) => `\uE000 mine \uE001\n\n${Array.from({ length: 12 }, (_, i) => block(changed[i] ?? `run(${i});`)).join("\n\n")}\n`;
    expect(noteWith(note(), note({ 1: "b();" }), note({ 1: "a();", 5: "c();" }))).toBe(note({ 1: "b();", 5: "c();" }));
  });

  // #3623: a paragraph nobody deleted was missing from the version offered, or stood there twice in two spellings
  it("a version that cannot be put beside the shown text is offered as it was written", () => {
    const crossed: Array<[base: string, incoming: string, current: string]> = [
      ["First paragraph.\n\nOld list.\n", "w10n1x First paragraph.\n\nOld list.\n\nw1n1x\n", "w9n2x\n\nFirst paragraph. w17n3x\n\nw1n1x\n"],
      ["Third paragraph.\n\nFourth paragraph.\n", "w1n2x\n\nw10n2x Third paragraph.\n\nFourth paragraph. w12n2x\n", "w1n2x\n\nThird paragraph. w5n3x\n\nFourth paragraph. w6n3x\n"],
      ["Milk.\n\nRent.\n", "Rent. a0\n\nMilk. a1\n", "Rent.\n\nb5 Milk.\n"],
      // two that read alike, changed over and edited: which is which is told by their words, not by their places
      ["記得問老師作業\n\n買牛奶\n\n記得問老師考試\n", "記得問老師作業 a1\n\n買牛奶\n\n記得問老師考試\n", "記得問老師考試 b1\n\n買牛奶\n\n記得問老師作業 b2\n"],
    ];
    for (const [base, incoming, current] of crossed) expect(noteWith(base, incoming, current)).toBe(incoming);
  });

  it("a code block both hold is there once, however the two edited and dragged it", () => {
    const note = (...parts: string[]) => `${parts.map((p) => (p.includes("=") || p.includes("(") ? `\`\`\`\n${p}\n\`\`\`` : p)).join("\n\n")}\n`;
    const [total, print] = ["total = price * count", "print(total)"];
    const mine = note("Reading", total);
    expect(noteWith(note("Reading", total, print), mine, note("Reading", `${print} # x`, `${total} + tax`))).toBe(mine);
    const edited = note("Reading", "Notes here", "total = 1 # mine");
    expect(noteWith(note("Reading", "Notes here", "total = 1"), edited, note("total = 1 # theirs", "Reading", "Notes here"))).toBe(edited);
  });

  it("a formula stays whole, whatever its lines look like: one edited it, the other deleted it", () => {
    for (const inside of ["- 1", "\nz = 1"]) {
      const note = (first: string | null) => `上課筆記\n\n${first === null ? "" : `$$\n${first}\n${inside}\n$$\n\n`}記得複習\n`;
      const [base, edited, deleted] = [note("y = x"), note("y = x + a"), note(null)];
      expect(noteWith(base, edited, deleted)).toBe(edited);
      expect(noteWith(base, deleted, edited)).toBe(deleted);
      expect(wordsOfBoth(deleted, [{ text: edited, body: edited, base }])).toBe(edited);
    }
  });

  it("a formula or code block in a list item stays with the item: one edited either of them, the other deleted the item", () => {
    for (const mark of ["$$", "```"]) for (const inside of ["", "\n\n  z = 1"]) {
      const note = (item: string | null, block = "y = x") => `作業\n\n- 帶計算機\n${item === null ? "" : `- ${item}\n  ${mark}\n  ${block}${inside}\n  ${mark}\n`}- 第二題 積分\n`;
      const base = note("第一題 極限"), deleted = note(null);
      for (const edited of [note("第一題 極限（要交）"), note("第一題 極限", "y = x + a")]) {
        expect(noteWith(base, edited, deleted)).toBe(edited);
        expect(noteWith(base, deleted, edited)).toBe(deleted);
        expect(wordsOfBoth(deleted, [{ text: edited, body: edited, base }])).toBe(edited);
      }
    }
  });

  it("what the other removed in one go with a paragraph this one rewrote is in the version offered", () => {
    for (const under of ["\n\n說明在課本第五章", "\n$$\ny = x\n$$", "\n\n  $$\n  y = x\n\n  z = 1\n  $$", "\n  - 用夾擠定理"]) for (const mark of ["", "- "]) {
      const note = (first: string | null) => `作業\n\n${first === null ? "" : `${mark}${first}${under}\n\n`}記得複習\n`;
      const [base, edited, deleted] = [note("第一題求極限"), note("第一題求極限（要交）"), note(null)];
      expect(noteWith(base, edited, deleted)).toBe(edited);
      expect(noteWith(base, deleted, edited)).toBe(deleted);
      expect(wordsOfBoth(deleted, [{ text: edited, body: edited, base }])).toBe(edited);
    }
  });

  it("and stands where it stood: the paragraph above was rewritten too, or a heading in what was removed stands twice", () => {
    const note = (...paragraphs: string[]) => `# 週計畫\n\n${paragraphs.join("\n\n")}\n`;
    const [milk, limit, page] = ["買牛奶和麵包", "第一題求極限", "說明在課本第五章"];
    expect(noteWith(note(milk, limit, page, "記得複習"), note(milk, limit, `${page}（老師說的）`, "記得複習"), note(`${milk}，還有蛋`, "記得複習")))
      .toBe(note(milk, limit, `${page}（老師說的）`, "記得複習")); // milk was changed in the same stretch: the other version has its own, and the choice says so
    expect(noteWith(note("## 作業", milk, limit, "## 作業", page, "記得複習"), note("## 作業", milk, `${limit}（要交）`, "## 作業", page, "記得複習"), note("## 作業", milk, "記得複習")))
      .toBe(note("## 作業", milk, `${limit}（要交）`, "## 作業", page, "記得複習"));
    expect(noteWith(note(limit, page), note(`${limit}（要交）`, page), "")).toBe(note(`${limit}（要交）`, page));
    // dividers with paragraphs between them at the top are no frontmatter
    const top = (...between: string[]) => ["---", ...between, "---", "記得複習"].join("\n\n") + "\n";
    expect(noteWith(top(milk, limit, page), top(milk, `${limit}（要交）`, page), top())).toBe(top(milk, `${limit}（要交）`, page));
    // one of the three has a name and a value there, which alone would read as frontmatter
    const [base, version, shown] = [top(milk, limit, page), top(milk, `${limit}（要交）`, page), top("時間: 三點", milk)];
    expect(noteWith(base, version, shown)).toBe(top("時間: 三點", milk, `${limit}（要交）`, page));
    for (const p of [milk, limit, page]) expect(wordsOfBoth(shown, [{ text: version, body: version, base }]).split(p).length - 1, p).toBe(1);
  });

  it("a paragraph the other joined to the one above it was not removed", () => {
    const note = (...paragraphs: string[]) => `# 週計畫\n\n${paragraphs.join("\n\n")}\n`;
    const [milk, limit, letter] = ["買牛奶和麵包", "第一題求極限", "寄信給王教授"];
    for (const joined of [`${limit}，${letter}`, `${limit}${letter}`, `${limit}\n${letter}`, `${limit}，記得寄信給王教授喔`]) {
      const offered = noteWith(note(milk, limit, letter, "記得複習"), note(milk, limit, `${letter}（要附檔）`, "記得複習"), note(milk, joined, "記得複習"));
      expect(offered.split("王教授").length - 1, offered).toBe(1);
      expect(offered).toContain("（要附檔）");
    }
    // among paragraphs that read alike, one of them removed as well
    const week = (n: number) => `第${"一二三"[n - 1]}週讀書`;
    const mine = note(week(1), week(2), week(3), `${letter}（要附檔）`, "記得複習");
    expect(noteWith(note(week(1), week(2), week(3), letter, "記得複習"), mine, note(`${week(1)}，${week(2)}`, "記得複習"))).toBe(mine);
  });

  it("paragraphs put back between two lists are paragraphs, not part of the item above", () => {
    const [milk, limit, page, letter] = ["- 買牛奶和麵包", "第一題求極限", "說明在課本第五章", "- 寄信給王教授"];
    const base = `${milk}\n\n${limit}\n\n${page}\n\n${letter}\n`;
    for (const version of [base.replace(letter, `${letter}（要附檔）`), base.replace(page, `${page}（老師說的）`)]) {
      const shown = `${milk}\n${letter}，明天\n`, both = wordsOfBoth(shown, [{ text: version, body: version, base }]);
      expect(noteWith(base, version, shown)).toBe(version);
      expect(both).toContain(`\n\n${limit}\n\n${page}`);
      expect(both.split(milk).length - 1).toBe(1);
    }
  });

  it("both kept: a paragraph only one of them reworded is there once, in its new words", () => {
    const note = (...paragraphs: string[]) => `${paragraphs.join("\n\n")}\n`;
    const base = ["買牛奶和麵包", "第一題求極限", "說明在課本第五章", "記得複習"];
    const mine = note(base[0]!, `${base[1]}（要交）`, base[2]!, base[3]!), shown = note(`${base[0]}，還有蛋`, `${base[2]}，第二節`, `${base[3]}，明天`);
    const want = note(`${base[0]}，還有蛋`, `${base[1]}（要交）`, `${base[2]}，第二節`, `${base[3]}，明天`);
    expect(wordsOfBoth(shown, [{ text: mine, body: mine, base: note(...base) }])).toBe(want);
    expect(wordsOfBoth(mine, [{ text: shown, body: shown, base: note(...base) }])).toBe(want);
    // an item and the one under it that says the same and more
    const items = (last: string, first?: string) => `${first ? `- ${first}\n` : ""}- ${last}\n  - 帶去${last}\n`;
    const [version, other] = [items("去圖書館還書", "第一題求極限（要交）"), items("去圖書館還書（明天）")];
    expect(wordsOfBoth(other, [{ text: version, body: version, base: items("去圖書館還書", "第一題求極限") }])).toBe(items("去圖書館還書（明天）", "第一題求極限（要交）"));
  });

  /** "Keep both", with `one` shown and with `other` shown: the paragraphs of each result, in the order they stand. */
  const bothWays = (base: string, one: string, other: string) =>
    [[one, other], [other, one]].map(([shown, version]) => wordsOfBoth(shown!, [{ text: version!, body: version!, base }]).trimEnd().split("\n\n"));
  const note = (...paragraphs: string[]) => `${paragraphs.join("\n\n")}\n`;
  /** Both ways hold exactly `paragraphs`, each as often as listed. */
  const keeps = (base: string, one: string, other: string, paragraphs: readonly string[]) => {
    for (const got of bothWays(base, one, other)) expect([...got].sort()).toEqual([...paragraphs].sort());
  };

  it("both kept: a paragraph one side joined to another and the other left alone is not there again, wherever the other dragged it", () => {
    const [milk, rent, work] = ["買牛奶和麵包。", "月底前繳房租。", "線性代數作業第三題。"];
    const base = note(milk, rent, work), joined = note(milk, `${rent}${work}`);
    keeps(base, joined, note(work, milk, rent), [milk, `${rent}${work}`]);
    keeps(base, joined, note(work, milk, `${rent} 記得`), [milk, `${rent}${work}`, `${rent} 記得`]);
    keeps(base, joined, note(milk, rent, `${work} 要交`), [milk, `${rent}${work}`, `${work} 要交`]);
  });

  it("both kept: the same words written somewhere else as well stay there, whichever side is shown", () => {
    const [run, water, swim] = ["跑步三公里。", "喝水兩公升。", "游泳"];
    const base = note("## 週一", run, water, "## 週三", "讀書");
    const joined = note("## 週一", `${run} ${water}`, "## 週三甲", "讀書"), copied = note("## 週一", run, water, "## 週三乙", "讀書", "## 週二", swim, water);
    const all = ["## 週一", `${run} ${water}`, "## 週三甲", "## 週三乙", "讀書", "## 週二", swim, water];
    keeps(base, joined, copied, all);
    // the other holds the joined paragraph as well: what stands beside it was written on its own
    for (const got of bothWays(base, joined, note("## 週一", `${run} ${water}`, "## 週三", "讀書", "## 週二", swim, water))) {
      expect(got.slice(got.indexOf("## 週二"))).toContain(water);
    }
  });

  it.each([["other words", "喝水三公升。"], ["words added", "喝水兩公升。記得帶水壺"]])("both kept: a copy stays when the original was rewritten in its place (%s)", (_, rewritten) => {
    const [run, water, swim] = ["跑步三公里。", "喝水兩公升。", "游泳"];
    const base = note("## 週一", run, water, "## 週三", "讀書");
    const joined = note("## 週一", `${run} ${water}`, "## 週三甲", "讀書"), copied = note("## 週一", run, rewritten, "## 週三乙", "讀書", "## 週二", swim, water);
    for (const got of bothWays(base, joined, copied)) {
      expect(got.slice(got.indexOf("## 週二"))).toContain(water);
      expect(got).toContain(rewritten);
    }
  });

  // the rewrite holds a deleted neighbour's word, and is still the rewrite of the one it stood for
  it("both kept: a copy stays when the rewrite in its place holds the word of a paragraph that was deleted", () => {
    const [bread, milk] = ["買牛奶和麵包", "牛奶"];
    const base = note(bread, milk, "作業"), copied = note("買牛奶跟麵條", "作業", "## 別處", bread);
    for (const got of bothWays(base, note(`${bread}${milk}`, "作業"), copied)) expect(got.slice(got.indexOf("## 別處"))).toContain(bread);
  });

  it("both kept: a paragraph the other side turned into a block stays a whole block beside the joined one", () => {
    const blocks = ["```js\nlet x = 1\n```", "$$\nlet x = 1\n$$", "## let x = 1", "> let x = 1", "| let x = 1 |\n| --- |"];
    const base = note("看這段", "let x = 1", "結尾一段", "## 下一節"), joined = note("看這段 let x = 1", "結尾一段", "## 下一節");
    for (const block of blocks) keeps(base, joined, note("看這段", block, "結尾一段", "## 下一節"), ["看這段 let x = 1", block, "結尾一段", "## 下一節"]);
  });

  it("both kept: nothing is put into another paragraph, whatever words it shares", () => {
    // a new paragraph that holds a short one's word
    const [milk, book, money] = ["牛奶", "明天去圖書館還書", "記得跟室友拿買牛奶的錢"];
    keeps(note(milk, book, "英文"), note(`${milk} ${book}`, "英文"), note(book, "英文", money), [`${milk} ${book}`, "英文", money]);
    // both joined the same two, one with a word changed inside
    const [rent, work, more] = ["月底前繳房租。", "線性代數作業第三題。", "月底前要繳八千元房租。"];
    keeps(note(rent, work, "澆花。"), note(`${rent}${work}`, "澆花。"), note(`${more}${work}`, "澆花。"), [`${rent}${work}`, `${more}${work}`, "澆花。"]);
    // rewritten paragraphs that hold each other's words
    keeps(note("數學", "數學作業第三題", "英文"), note("數學 數學作業第三題", "英文"), note("數學作業第四題", "英文"), ["數學 數學作業第三題", "數學作業第四題", "英文"]);
    keeps(note("買牛奶", "房租", "牛奶"), note("買牛奶 qx0", "房租 牛奶"), note("房租 牛奶"), ["買牛奶 qx0", "房租 牛奶"]);
  });

  it("both kept: list items, words inside other words and headings are left as each side wrote them", () => {
    const items = (...words: string[]) => `${words.map((w) => `- [ ] ${w}`).join("\n")}\n`;
    for (const got of bothWays(items("數學作業", "數學", "英文"), items("數學作業 [ ] 數學", "英文"), items("數學作業", "數學 週五考", "英文"))) {
      expect(got.join("\n").split("\n").sort()).toEqual(["- [ ] 數學 週五考", "- [ ] 數學作業 [ ] 數學", "- [ ] 英文"]);
    }
    keeps(note("買牛奶和麵包", "牛奶", "澆花"), note("買牛奶和麵包兩份", "澆花"), note("買牛奶和麵包", "牛奶要全脂的", "澆花"), ["買牛奶和麵包兩份", "牛奶要全脂的", "澆花"]);
    for (const got of bothWays(note("作業", "考試", "澆花"), note("下週有考試，作業先寫", "澆花"), note("作業：第三題", "考試", "澆花"))) {
      expect(got).toContain("下週有考試，作業先寫");
      expect(got).toContain("作業：第三題");
    }
    for (const [short, long, rewritten] of [["## 作業", "作業第三題要交", "作業第四題要交"], ["數學", "數學作業第三題", "數學作業第四題"]] as const) {
      keeps(note(short, long, "英文"), note(`${short} ${long}`, "英文"), note(`${short}（週五要考）`, rewritten, "英文"), [`${short} ${long}`, `${short}（週五要考）`, rewritten, "英文"]);
    }
  });

  // one paragraph written four ways, each version with a word the others took over from it
  it("both kept: versions of one paragraph that share a word stay whole paragraphs, none holding it twice", () => {
    const [shown, one, two] = ["P1. w0n2x\n", "P1. w1n0x w2n4x\n", "P1. w1n0x w1n3x\n"];
    const sides = [one, two].map((body) => ({ text: body, body, base: "P1.\n" }));
    expect(wordsOfBoth(shown, sides)).toBe("P1. w0n2x\n\nP1. w1n0x w2n4x\n\nP1. w1n0x w1n3x\n");
  });

  // `\r` hid the block behind the list mark: the item was merged line by line, each time with twice the blank lines, until the memory was gone
  it("a code block in a list item of a note with Windows line breaks: two saves that each change a line of it are asked about", () => {
    const note = (a: number, b: number) => `作業\n\n- \`\`\`js\n  let a = ${a}\n  let b = ${b}\n  \`\`\`\n- 記得複習\n`.replaceAll("\n", "\r\n");
    const got = mergeSavedTextByParagraphs(note(1, 2), note(10, 2), note(1, 20), undefined);
    expect([got.merged, got.conflicts.length]).toEqual([note(10, 2), 1]);
  });

  it("a block deeper in a list stays whole where both changed it and both are kept", () => {
    const note = (a: number, b: number) => `- 作業\n  - 小項\n    \`\`\`\n    let a = ${a}\n\n    let b = ${b}\n    \`\`\`\n- 記得複習\n`;
    const both = wordsOfBoth(note(10, 2), [{ text: note(1, 20), body: note(1, 20), base: note(1, 2) }]);
    expect(both.split("```").length - 1).toBe(4);
    expect(both.split("let b").length - 1).toBe(2);
  });

  it("a formula being typed, not closed yet, does not make one paragraph of what stands after it", () => {
    const note = (first: string, last: string) => `${first}上課筆記\n\n記得複習\n\n${last}\n`;
    expect(mergeSavedTextByParagraphs(note("", "買牛奶"), note("$$\n\n", "買牛奶"), note("", "買牛奶和蛋"), undefined))
      .toMatchObject({ merged: note("$$\n\n", "買牛奶和蛋"), conflicts: [] });
  });

  it("a formula not closed yet in a list item does not take in the items after it", () => {
    const note = (first: string, last: string) => `- 第一題\n${first}- 第二題\n  $$\n  b\n  $$\n- ${last}\n`;
    expect(mergeSavedTextByParagraphs(note("", "第三題"), note("  $$\n", "第三題"), note("", "第三題（要交）"), undefined))
      .toMatchObject({ merged: note("  $$\n", "第三題（要交）"), conflicts: [] });
  });

  it("where only some paragraphs differ, the others stand as the note shows them", () => {
    expect(noteWith(
      "First paragraph.\n\nOld list.\n\nSecond paragraph.\n\nOld plan.\n\nThird paragraph.\n\nFourth paragraph.\n",
      "w6n1x\n\nFirst paragraph.\n\nSecond paragraph.\n\nOld plan.\n\nThird paragraph. w4n1x\n\nFourth paragraph.\n",
      "w6n1x\n\nFirst paragraph. w12n3x w17n3x\n\nw3n3x Second paragraph.\n\nOld plan.\n\nw11n2x\n\nThird paragraph. w14n3x w10n3x\n\nw2n4x Fourth paragraph. w13n3x w18n4x\n",
    )).toBe("w6n1x\n\nFirst paragraph. w12n3x w17n3x\n\nw3n3x Second paragraph.\n\nOld plan.\n\nw11n2x\n\nThird paragraph. w4n1x\n\nw2n4x Fourth paragraph. w13n3x w18n4x\n");
  });
});
