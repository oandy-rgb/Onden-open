// Two writers in one paragraph (services/noteMerge/lines.ts): lines they changed apart are all kept, the same line changed by both is a conflict that
// differs in that line alone, and a table or a code block stays one unit. Replay a red run: NOTE_LINES_SEED=<n>.
import { describe, expect, it } from "vitest";
import { mergeParagraphs } from "../services/noteMerge/paragraphs.js";
import { mergeSavedText } from "../services/noteMerge/index.js";
import { makeRng, type Rng } from "./helpers/distSim/rng.js";
import { seedFrom } from "./helpers/propsConfig.js";

const side = (origin: string, text: string) => ({ writer: { origin, seq: 1 }, text });
const merge = (base: string, a: string, b: string) => mergeParagraphs(base, [side("a", a), side("b", b)])!;
const clean = (merged: string) => ({ merged, clean: true, conflicts: [] });

const BASE = "# 今天\n\n早上十點要去看牙醫\n中午跟同學一起吃麵\n晚上在圖書館寫報告\n\n最後一段\n";

describe("two writers in one paragraph", () => {
  it("different lines: both kept, whoever saved later", () => {
    const [a, b] = [BASE.replace("牙醫", "眼科"), BASE.replace("寫報告", "看電影")];
    const both = a.replace("寫報告", "看電影");
    expect(merge(BASE, a, b)).toEqual(clean(both));
    expect(merge(BASE, b, a)).toEqual(clean(both));
    expect(mergeSavedText(BASE, b, a, { by: "person" })).toEqual(clean(both));
  });

  it("lines next to each other, lines added at both ends, a line removed", () => {
    expect(merge("a\nb\n", "A\nb\n", "a\nB\n").merged, "nothing of a two-letter paragraph is told apart but its lines").toBe("A\nB\n");
    expect(merge(BASE, BASE.replace("早上", "起床\n早上"), BASE.replace("報告\n", "報告\n睡覺\n"))).toEqual(clean(BASE.replace("早上", "起床\n早上").replace("報告\n", "報告\n睡覺\n")));
    expect(merge(BASE, BASE.replace("中午跟同學一起吃麵\n", ""), BASE.replace("寫報告", "看電影"))).toEqual(clean(BASE.replace("中午跟同學一起吃麵\n", "").replace("寫報告", "看電影")));
  });

  it("both add a line at the same place: both kept, in one order on every device", () => {
    const [a, b] = [BASE.replace("報告\n", "報告\n甲加的\n"), BASE.replace("報告\n", "報告\n乙加的\n")];
    expect(merge(BASE, a, b)).toEqual(clean(BASE.replace("報告\n", "報告\n甲加的\n乙加的\n")));
    expect(mergeParagraphs(BASE, [side("b", b), side("a", a)])).toEqual(clean(BASE.replace("報告\n", "報告\n甲加的\n乙加的\n")));
  });

  it("a paragraph of one short line, typed on by one, both adding lines under it: all kept", () => {
    const base = "買牛奶\n", [a, b] = ["買牛奶\n去健身房\n", "買牛奶兩瓶\n繳電費\n"];
    expect(merge(base, a, b)).toEqual(clean("買牛奶兩瓶\n去健身房\n繳電費\n"));
    expect(merge(base, b, a).clean).toBe(true);
    expect(merge(base, "麥片\n去健身房\n", b).clean, "another word in its place is not the same line typed on").toBe(false);
  });

  it("the same line: a conflict, and what each wrote on the other lines is in both versions", () => {
    const a = BASE.replace("吃麵", "吃飯").replace("牙醫", "眼科"), b = BASE.replace("吃麵", "吃粥").replace("寫報告", "看電影");
    const said = merge(BASE, a, b);
    expect(said.clean).toBe(false);
    expect(said.merged).toBe(BASE.replace("牙醫", "眼科").replace("吃麵", "吃飯").replace("寫報告", "看電影"));
    expect(said.conflicts).toHaveLength(1);
    expect(said.conflicts[0]).toMatchObject({ incoming: "早上十點要去看眼科\n中午跟同學一起吃飯\n晚上在圖書館看電影\n", current: "早上十點要去看眼科\n中午跟同學一起吃粥\n晚上在圖書館看電影\n" });
  });

  it("a table and a code block are one unit, and a list item with lines under it is not", () => {
    const table = "| 甲 | 乙 |\n| - | - |\n| 一 | 二 |\n| 三 | 四 |\n", code = "```\nlet a = 1;\nlet b = 2;\n```\n", item = "- 買菜\n  高麗菜\n  番茄\n";
    expect(merge(table, table.replace("一", "壹"), table.replace("四", "肆")).clean).toBe(false);
    expect(merge(code, code.replace("1", "10"), code.replace("2", "20")).clean).toBe(false);
    expect(merge(item, item.replace("高麗菜", "青江菜"), item.replace("番茄", "馬鈴薯"))).toEqual(clean("- 買菜\n  青江菜\n  馬鈴薯\n"));
  });

  it("a paragraph one rewrote altogether does not take in the line the other added to the old one", () => {
    expect(merge(BASE, BASE.replace("早上十點要去看牙醫\n中午跟同學一起吃麵\n晚上在圖書館寫報告", "整段換成別的內容\n跟原本無關"), BASE.replace("報告\n", "報告\n睡覺\n")).clean).toBe(false);
  });

  const ITEM = "- 買菜\n  高麗菜\n  番茄\n";
  it("a list item made two by one, a line of it changed by the other: both, once", () => {
    const two = "- 買菜和水果\n- 去超市\n  高麗菜\n  番茄\n", three = ITEM.replace("番茄", "番茄三顆");
    const both = clean("- 買菜和水果\n- 去超市\n  高麗菜\n  番茄三顆\n");
    expect(merge(ITEM, two, three)).toEqual(both);
    expect(merge(ITEM, three, two)).toEqual(both);
  });

  it("both write the first line of a list item, one a line above it: asked, and no line stands twice", () => {
    const item = "- 交作業\n  記得問老師\n", a = item.replace("交作業", "交數學作業"), b = "- 買麵包\n  交作業\n  記得問老師\n";
    for (const [mine, other] of [[a, b], [b, a]] as const) expect(merge(item, mine, other)).toMatchObject({ clean: false, merged: mine });
  });

  it("a paragraph typed between two list items, the item under it changed by both: it stands once", () => {
    for (const mark of ["- ", "- [ ] "]) {
      const base = `${mark}買牛奶\n${mark}買雞蛋\n  一盒\n`;
      const a = `${mark}買牛奶\n\n去超市\n${mark}買雞蛋\n  兩盒\n`, b = `${base}  要大顆的\n`;
      for (const [mine, other] of [[a, b], [b, a]] as const) {
        const said = merge(base, mine, other);
        expect(said.merged.split("去超市")).toHaveLength(2);
        expect([said.merged, ...said.conflicts.map((c) => c.current)].join("\n")).toMatch(/兩盒[^]*要大顆的|要大顆的[^]*兩盒/);
      }
    }
  });

  it("the next paragraph joined on by one, the first edited by the other: asked, and every version offered has each line once", () => {
    const wrote = [["記得帶錢包", "記得帶錢包"], ["記得帶錢包", "明天出門前記得帶錢包"], ["買牛奶", "買牛奶和雞蛋"], ["交報告", "星期五交報告"], ["洗衣服", "洗衣服和床單"]] as const;
    for (const [next, now, mark] of wrote.flatMap(([next, now]) => [[next, now, "- "], [next, now, "\n"]] as const)) {
      const base = `- 買菜\n  高麗菜\n${mark}${next}\n`, joined = `- 買菜\n  高麗菜\n  ${now}\n`, edited = base.replace("高麗菜", "高麗菜兩顆");
      for (const [mine, other] of [[joined, edited], [edited, joined]] as const) {
        const said = merge(base, mine, other);
        for (const text of [said.merged, ...said.conflicts.flatMap((c) => [c.incoming, c.current])]) expect(text.split(next).length, text).toBeLessThanOrEqual(2);
        expect(said.clean).toBe(false);
      }
    }
  });

  it("the first two of three items joined by one, the third changed by both and made two by the other: the second stands once", () => {
    const first = "- 早上去看牙醫\n  十點以前到\n", second = "- 中午跟同學吃麵\n  記得訂位\n  帶雨傘\n", third = "- 晚上寫報告\n  圖書館九點關\n  帶筆電\n";
    const a = first + second + "- 晚上寫報告\n  先查資料\n- 圖書館九點關\n  帶筆電\n", b = first + second.replace("- ", "  ") + third.replace("九點關\n", "九點關\n  借三本書\n");
    for (const [mine, other] of [[a, b], [b, a]] as const) {
      const said = merge(first + second + third, mine, other);
      for (const line of ["中午跟同學吃麵", "先查資料", "借三本書"]) expect(said.merged.split(line).length, said.merged).toBeLessThanOrEqual(2);
    }
  });

  it("two paragraphs joined by both, a line of the second changed or removed by one: not said merged with the old line there", () => {
    const task = "早上去看牙醫\n中午吃麵\n\n- [ ] 晚上寫報告\n  下午開會\n", one = "早上去看牙醫\n中午吃麵\n晚上寫報告\n下午開會\n";
    const item = "- 買菜\n  高麗菜\n- 買牛奶\n", items = "- 買菜\n  高麗菜\n  買牛奶\n";
    for (const [mine, other] of [["買鮮奶", "買牛奶和雞蛋"], ["買牛奶和雞蛋", "買鮮奶"]] as const) {
      expect(merge(item, items.replace("買牛奶", mine), items.replace("買牛奶", other)).clean).toBe(false);
    }
    const quote = "> 麵包寫報告\n\n書記得問老師\n買牛奶\n\n明天休息\n", quoted = "> 麵包寫報告\n> 書記得問老師\n> 買牛奶\n\n明天休息\n";
    for (const [base, a, b, old] of [[task, one.replace("寫報告", "寫數學報告"), `起床\n${one}`, "晚上寫報告"], [quote, quoted.replace("> 買牛奶\n", ""), quoted, "買牛奶"]] as const) {
      for (const [mine, other] of [[a, b], [b, a]] as const) {
        const said = merge(base, mine, other);
        if (said.clean) expect(said.merged).not.toContain(old);
      }
    }
  });

  it("a line under an item made a paragraph of its own by one, both lines typed in by the other: asked, and no line stands twice", () => {
    for (const mark of ["- [ ] ", "- ", "1. "]) {
      const base = `${mark}健身房\n  複習期中考\n`, cut = `${mark}健身房\n\n複習期中考\n`, typed = `${mark}健身房六點\n  複習期中考第三章\n`;
      for (const [mine, other] of [[cut, typed], [typed, cut]] as const) {
        const said = merge(base, mine, other);
        for (const line of ["健身房", "複習期中考"]) expect(said.merged.split(line).length, said.merged).toBe(2);
      }
    }
  });

  it("cut by a blank line by one, another line typed in by the other: both, and the blank line", () => {
    const base = "早上去看牙醫\n下午去超市\n", cut = "早上去看牙醫\n\n下午去超市\n";
    for (const [was, one, other, both] of [
      [base, cut, base.replace("早上", "早上十點"), cut.replace("早上", "早上十點")],
      [base, cut, base.replace("超市", "超市買水果"), cut.replace("超市", "超市買水果")],
      [base, cut.replace("超市", "超市買水果"), base.replace("早上", "早上十點"), "早上十點去看牙醫\n\n下午去超市買水果\n"],
      [base, "早上去看牙醫\n\n中間一段\n\n下午去超市\n", base.replace("早上", "早上十點"), "早上十點去看牙醫\n\n中間一段\n\n下午去超市\n"],
      [`${base}晚上回家\n`, `${cut}晚上回家\n`, "早上去看牙醫\n下午去超市\n\n晚上回家煮飯\n", "早上去看牙醫\n\n下午去超市\n\n晚上回家煮飯\n"],
      ["> 洗衣服\n> 整理房間\n", "> 洗衣服\n\n> 整理房間\n", "> 下午洗衣服\n> 整理房間\n", "> 下午洗衣服\n\n> 整理房間\n"],
      ["- [ ] 健身房\n  複習期中考\n", "- [ ] 健身房\n\n複習期中考\n", "- [ ] 健身房七點\n  複習期中考\n", "- [ ] 健身房七點\n\n複習期中考\n"],
    ] as const) for (const [first, second] of [[one, other], [other, one]] as const) {
      expect(merge(`前\n\n${was}\n後\n`, `前\n\n${first}\n後\n`, `前\n\n${second}\n後\n`), JSON.stringify([first, second])).toEqual(clean(`前\n\n${both}\n後\n`));
    }
  });

  it("cut in two by one, the same line typed in by both: both versions offered hold every line nobody removed", () => {
    for (const [base, cut, typed] of [
      ["早上去看牙醫\n下午去超市\n", "早上去看牙醫九點\n\n下午去超市\n", "早上十點去看牙醫\n下午去超市\n"],
      ["- [ ] 健身房\n  複習期中考\n", "- [ ] 健身房六點\n\n複習期中考\n", "- [ ] 健身房七點\n  複習期中考\n"],
    ] as const) for (const [first, second] of [[cut, typed], [typed, cut]] as const) {
      const said = merge(base, first, second), where = JSON.stringify([first, second, said]);
      expect(said.merged, where).toBe(first);
      expect(said.conflicts.map((c) => [c.incoming, c.current]), where).toEqual([[first, second]]);
    }
  });

  it("the short half first, a paragraph added above by the other: both, and nothing between the halves", () => {
    const base = "買牛奶\n明天早上記得去市場買高麗菜\n", cut = "買牛奶\n\n明天早上記得去市場買高麗菜\n", above = `新的一段\n\n${base}`;
    for (const [first, second] of [[cut, above], [above, cut]] as const) expect(merge(base, first, second)).toEqual(clean(`新的一段\n\n${cut}`));
  });

  it("a paragraph of an icon font's letters split by one, both halves written in, and changed by the other: asked, and no line stands twice", () => {
    const first = "\ue016\n\ue00f\ue01e", second = "\ue014\ue021\n\ue01a\ue000\ue01d\ue001\ue019\ue00d\ue007\n\ue005\ue006\ue018\ue010\ue00a\ue017\ue015\ue01c\ue009\ue002\ue020\ue01b\ue003\ue008\n\ue00e";
    const typed = second.replace("\ue01d", "\ue01d\ue027").replace("\ue01c", "\ue01c\ue022"), half = second.replace("\ue009", "\ue009\ue026").replace("\ue00e", "\ue025\ue00e");
    const [mine, other] = [`${first}\n${typed}`, `${first}\ue024\n\n${half}`];
    for (const [a, b] of [[mine, other], [other, mine]] as const) expect(merge(`${first}\n${second}`, a, b)).toMatchObject({ clean: false, merged: a });
  });

  it("two paragraphs of one pattern changed places: a line changed in one is not written into the other", () => {
    const [one, two] = ["名字：甲\n顏色：紅\n大小：大\n形狀：圓", "名字：乙\n顏色：紅\n大小：大\n形狀：圓"];
    const text = (x: string, y: string) => `開頭\n\n${x}\n\n中間\n\n${y}\n`;
    const small = one.replace("大小：大", "大小：小");
    expect(merge(text(one, two), text(two, one), text(small, two))).toEqual(clean(text(two, small)));
    const said = mergeParagraphs(text(one, two), [side("a", text(two, one.replace("圓", "方"))), side("b", text(small, two))]);
    expect([said?.merged ?? "", ...(said?.conflicts ?? []).map((c) => c.current)].join("\n")).not.toContain(two.replace("大小：大", "大小：小"));
  });

  it("windows line ends come back as they were", () => {
    const base = BASE.replace(/\n/g, "\r\n");
    expect(merge(base, base.replace("牙醫", "眼科"), base.replace("寫報告", "看電影"))).toEqual(clean(base.replace("牙醫", "眼科").replace("寫報告", "看電影")));
  });
});

describe("random writers in paragraphs of several lines", () => {
  const seed = seedFrom("NOTE_LINES_SEED");
  /** `mark`: what the line begins with (a list item's first line, one under it, or nothing). */
  type Line = { text: string; was: number; mark: string };
  /** `tight`: no blank line after it, as between the items of a list. */
  type Para = { lines: Line[]; tight: boolean };
  const render = (paras: Para[]) => paras.map((p) => p.lines.map((l) => l.mark + l.text).join("\n") + (p.tight ? "\n" : "\n\n")).join("").replace(/\n+$/, "\n");

  /** `size` characters no other line is likely to share two of in a row. */
  const sentence = (rng: Rng, i: number, k: number, size: number) => `${Array.from({ length: size }, () => String.fromCharCode(0x4e00 + rng.int(3000))).join("")}${i}${k}`;
  /** Lines changed, added and removed, never the last of a paragraph; a paragraph cut in two; in a list item also a line made an item of its own; a new paragraph before a list
   *  item; a list item joined to the one above. `changed`: the base lines it touched. */
  function write(rng: Rng, base: Para[], who: string): { text: string; typed: string[]; changed: Set<number>; removed: Set<number>; cut: boolean } {
    const paras = base.map((p) => ({ ...p, lines: p.lines.map((l) => ({ ...l })) }));
    const changed = new Set<number>(), removed = new Set<number>();
    let cut = false;
    for (let n = 0; n < 1 + rng.int(4); n++) {
      const which = rng.int(paras.length), p = paras[which]!.lines, at = rng.int(p.length), roll = rng.next(), line = p[at]!;
      const item = p[0]!.mark === "- ";
      if (item && at > 0 && roll < 0.08) { line.mark = "- "; cut = true; if (line.was >= 0) changed.add(line.was); }
      else if (at > 0 && roll < 0.12) { // cut in two by a blank line
        paras.splice(which + 1, 0, { lines: p.splice(at).map((l, k) => ({ ...l, mark: k === 0 ? "" : l.mark.trim() })), tight: paras[which]!.tight });
        paras[which]!.tight = false;
        cut = true;
        if (line.was >= 0) changed.add(line.was);
      }
      else if (item && which > 0 && roll < 0.2) {
        paras[which - 1]!.tight = false;
        paras.splice(which, 0, { lines: [{ text: `${who}${n}新的一行`, was: -1, mark: "" }], tight: rng.next() < 0.5 });
      }
      else if (item && which > 0 && roll < 0.28 && paras[which - 1]!.lines[0]!.mark === "- ") {
        // some type as they join: a short line is then hardly the old one
        const more = rng.chance(0.5) ? ` ${who}${n}改${sentence(rng, which, n, 6)}` : "";
        paras[which - 1]!.lines.push(...p.map((l, k) => ({ ...l, text: k === 0 ? l.text + more : l.text, mark: "  " })));
        paras[which - 1]!.tight = paras[which]!.tight;
        paras.splice(which, 1);
        cut = true;
        if (p[0]!.was >= 0) changed.add(p[0]!.was);
      }
      else if (roll < 0.5) { line.text += ` ${who}${n}改`; if (line.was >= 0) changed.add(line.was); }
      else if (roll < 0.85) p.splice(at + 1, 0, { text: `${who}${n}新的一行`, was: -1, mark: item ? "  " : "" });
      else if (p.length > 2) { p.splice(at, 1); if (item && at === 0) { p[0]!.mark = "- "; if (p[0]!.was >= 0) changed.add(p[0]!.was); } if (line.was >= 0) for (const set of [changed, removed]) set.add(line.was); }
    }
    const text = render(paras);
    return { text, typed: Array.from({ length: 5 }, (_, n) => [`${who}${n}改`, `${who}${n}新的一行`]).flat().filter((w) => text.includes(w)), changed, removed, cut };
  }

  it("every typed word is shown or offered, once; a clean answer has the same lines in any order (or, hardly ever, asks in the other); writers on lines apart are hardly ever asked", () => {
    const rng = makeRng(seed);
    const unasked: string[] = [];
    let apart = 0, asked = 0, shortened = 0, oneWay = 0, unanswered = 0; // unanswered: the merge by lines, with its own check, has the word (noteMerge/index.ts)
    for (let run = 0; run < 2000; run++) {
      let n = 0;
      const short = run % 2 === 1; // lines of two or three characters: typing in one leaves little that tells it is the old one
      const base = Array.from({ length: 1 + rng.int(4) }, (_, i) => {
        const item = rng.next() < 0.4;
        return { lines: Array.from({ length: 1 + rng.int(5) }, (_, k) => ({ text: sentence(rng, i, k, short ? 2 + rng.int(2) : 8), was: n++, mark: !item ? "" : k === 0 ? "- " : "  " })), tight: item && rng.next() < 0.5 };
      }).map((p, i, all) => ({ ...p, tight: p.tight && all[i + 1]?.lines[0]!.mark === "- " }));
      const writers = ["甲", "乙", "丙"].slice(0, 2 + rng.int(2)).map((who) => write(rng, base, who));
      const sides = writers.map((w, k) => side(String(k), w.text));
      const text = render(base), said = mergeParagraphs(text, sides);
      if (!said) { unanswered++; continue; }
      const where = `NOTE_LINES_SEED=${seed} run ${run}\n${JSON.stringify([text, ...writers.map((w) => w.text)])}\n${JSON.stringify(said)}`;
      const seen = [said.merged, ...said.conflicts.map((c) => c.current)].join("\n");
      for (const word of writers.flatMap((w) => w.typed)) {
        expect(seen.includes(word), `${word} is gone: ${where}`).toBe(true);
        expect(said.merged.split(word).length - 1, `${word} twice: ${where}`).toBeLessThanOrEqual(1);
      }
      for (const line of base.flatMap((p) => p.lines)) {
        for (const c of said.conflicts) for (const version of [c.incoming, c.current]) expect(version.split(line.text).length - 1, `"${line.text}" twice in a version offered: ${where}`).toBeLessThanOrEqual(1);
        const stands = said.merged.split(line.text).length - 1; // typing is added after a line, so an edited line still begins with the old one
        expect(stands, `"${line.text}" beside its own edit: ${where}`).toBeLessThanOrEqual(1);
        if (said.clean && writers.some((w) => w.removed.has(line.was))) expect(stands, `"${line.text}" was removed and is back: ${where}`).toBe(0);
      }
      // the other version taken instead of the one shown: every line all of them still have is there
      const kept = base.flatMap((p) => p.lines).filter((line) => writers.every((w) => w.text.includes(line.text)));
      if (said.conflicts.some((c) => { const taken = said.merged.replace(c.before + c.incoming + c.after, () => c.before + c.current + c.after); return kept.some((line) => !taken.includes(line.text)); })) shortened++;
      // The same lines. Blank lines and which of two lines added at one point is first may follow the first writer: every device merges the writers in one
      // order (services/noteMerge/index.ts), and a fixed case above holds both orders to one text where each added one line.
      const lines = (t: string) => t.split("\n").filter(Boolean).sort();
      // For the same reason the other order may ask where this one did not (the blank line after a paragraph parts it from a line written under it):
      // hardly ever, and then every word is still shown or offered.
      if (said.clean) {
        const back = mergeParagraphs(text, [...sides].reverse());
        if (back.clean) expect(lines(back.merged), where).toEqual(lines(said.merged));
        else {
          oneWay++;
          const either = [back.merged, ...back.conflicts.map((c) => c.current)].join("\n");
          for (const word of writers.flatMap((w) => w.typed)) expect(either.includes(word), `${word} is gone the other way round: ${where}`).toBe(true);
        }
      }
      const sameLine = writers.some((w, k) => writers.slice(k + 1).some((o) => [...w.changed].some((l) => o.changed.has(l))));
      if (sameLine) asked++;
      // two items joined, or an item made two, next to another item someone changed: which item is which is not told, so it may be asked
      else if (!short && !writers.some((w) => w.cut)) { apart++; if (!said.clean) unasked.push(where); }
    }
    // under 1 in 100: a line written into so much that nothing tells it is the old one (both versions are then offered)
    expect(unasked.length / apart, `${unasked.length} of ${apart}: ${unasked[0]}`).toBeLessThan(0.03);
    expect(shortened / 2000, "a version offered lacks a line nobody removed").toBeLessThan(0.002);
    expect(oneWay / 2000, "clean in one order and asked in the other").toBeLessThan(0.002);
    expect(unanswered).toBeLessThan(10);
    expect(Math.min(apart, asked)).toBeGreaterThan(100);
  }, 30_000);
});
