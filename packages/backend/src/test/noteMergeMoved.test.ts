// A paragraph only one side moved (services/noteMerge/moved.ts) and the check every "merged" answer passes (lineCheck.ts):
// docs/architecture/proposals/blocks-moves-conflicts-2026-12-24.md §4.2. The numbered rows are that section's fixed cases.
import { describe, expect, it } from "vitest";
import { answerByParagraphs } from "../services/noteMerge/paragraphs.js";

/** What a save gets from the paragraph merge, and which way it was reached. `x` is the side a conflict shows. */
const run = (base: string, x: string, y: string) => {
  const { merge, path } = answerByParagraphs(base, [{ writer: { origin: "sent", seq: 1 }, text: x }, { writer: { origin: "held", seq: 1 }, text: y }]);
  return { ...merge, path };
};

const [甲, 乙, 丙, 丁, 戊, 己, 新] = ["甲段講天氣很好。", "乙段說午餐吃麵。", "丙段記下週要考試。", "丁段寫回家作業。", "戊段是晚上的事。", "己段最後收尾。", "新段是另外一件事。"];
const P = (...p: string[]) => p.join("\n\n");
const ABC = P(甲, 乙, 丙);
const T = (n = 80) => `| 科 | 分 |\n| --- | --- |\n| 數 | ${n} |`;
const Q = "> 引言第一行\n> 引言第二行";
const K = (b = "b") => `\`\`\`\ncode a\n\ncode ${b}\n\`\`\``;
const L = "- 清單一\n- 清單二", L1 = "- 清單一";
const nums = (...n: string[]) => n.join("\n");
const 長 = "今天下午去圖書館還書順便借新的小說然後回家";
const call = "Call mom today", report = "Write the report today", milk = "Buy milk today", eggs = "Buy milk and eggs today", gym = "Go to the gym today";
const [車, 報, 宿] = ["## 作車", "## 晚報", "## 考宿"];
const quote = "> 引言第一行\n> 引言第二行";
const [圖, 交, 驗, 影, 光, 奶, 蛋] = ["圖書館借到了統計學。", "下週以前要交報告。", "記得要先完成實驗。", "晚上一起去看電影。", "老師上課提到光合作用。", "- [ ] 要買牛奶", "- [ ] 要買牛奶和雞蛋"];
const 換 = ["今天下雨所以沒出門。", "整個下午都在宿舍看書。"];

/** `clean`: said merged, and then the same text whichever side is first. A conflict shows the first side. `text` null: only that it asks. */
type Row = [no: number | string, base: string, x: string, y: string, text: string | null, clean: boolean];
const rows: Row[] = [
  [1, ABC, P(丙, 甲, 乙), P(甲, `${乙}改`, 丙), P(丙, 甲, `${乙}改`), true],
  [2, ABC, P(乙, 丙, 甲), P(`${甲}改`, 乙, 丙), P(乙, 丙, `${甲}改`), true],
  [3, ABC, P(乙, 丙, 甲), P(甲, 新, 乙, 丙), P(新, 乙, 丙, 甲), true],
  [4, ABC, P(丙, 甲, 乙), P(甲, 新, 乙, 丙), P(丙, 甲, 新, 乙), true],
  // one side removed what the other only moved: asked, the removal shown
  [5, ABC, P(乙, 丙, 甲), P(乙, 丙), P(乙, 丙), false],
  [6, ABC, P(乙, 丙, 甲), P(甲, 丙), P(丙, 甲), true],
  // one side joined what the other dragged apart: the drag stands (noteMergeMoveClash.test.ts)
  [7, ABC, P(乙, 丙, 甲), P(`${甲}\n${乙}`, 丙), P(乙, 丙, 甲), true],
  // each moved another paragraph: both moves fit one order
  [8, ABC, P(乙, 丙, 甲), P(丙, 甲, 乙), P(丙, 乙, 甲), true],
  // two paragraphs alike: whether 乙 or one of them was dragged cannot be told, so it is asked
  [9, P(甲, 乙, 甲), P(乙, 甲, 甲), P(甲, `${乙}改`, 甲), P(乙, 甲, 甲), false],
  [10, ABC, P(乙, 丙, `${甲}改`), P(甲, `${乙}改`, 丙), P(`${乙}改`, 丙, `${甲}改`), true],
  [11, ABC, P(乙, 甲, 丙), P(甲, 乙, `${丙}改`), P(乙, 甲, `${丙}改`), true],
  [12, ABC, P(乙, `${丙}我`, 甲), P(甲, 乙, `${丙}你`), P(乙, `${丙}我`, 甲), false],
  [13, ABC, P(丙, 甲, 乙), P(甲, 乙, 丙, 丁), P(丙, 甲, 乙, 丁), true],
  [14, nums("1. 一", "2. 二", "3. 三"), nums("3. 三", "1. 一", "2. 二"), nums("1. 一", "2. 二改", "3. 三"), nums("3. 三", "1. 一", "2. 二改"), true],
  [15, P(甲, 乙, 丙, 丁, 戊, 己), P(`${甲}X`, 乙, 己, 丙, 丁, 戊), P(`${甲}Y`, `${乙}\n${丙}`, 丁, 戊, 己), null, false],
  [16, P(甲, 乙, 丙, 丁), P(丁, 甲, `${乙}我`, 丙), P(甲, `${乙}你`, 丙, 丁), P(丁, 甲, `${乙}我`, 丙), false],
  [17, P(甲, T(), 丙), P(T(), 丙, 甲), P(甲, T(85), 丙), P(T(85), 丙, 甲), true],
  [18, P(甲, Q, 丙), P(Q, 丙, 甲), P(甲, Q, `${丙}改`), P(Q, `${丙}改`, 甲), true],
  [19, P(甲, K(), 丙), P(K(), 丙, 甲), P(甲, K("bb"), 丙), P(K("bb"), 丙, 甲), true],
  [20, P(L, T(), 丙), P(丙, L, T()), P(L, T(85), 丙), P(丙, L, T(85)), true],
  [21, P(T(), 丙, L1), P(丙, L1, T()), P(T(), 丙, L1, T(90)), P(丙, L1, T(90), T()), true],
  [22, P(甲, 乙), P(乙, 甲), P(`${甲}改`, 乙), P(乙, `${甲}改`), true],
  [23, `${ABC}\n`, P(乙, 丙, 甲), `${P(甲, `${乙}改`, 丙)}\n`, P(`${乙}改`, 丙, 甲), true],
  [24, ABC, P(甲, 丙, 乙), P(甲, `${乙}改`, 丙), P(甲, 丙, `${乙}改`), true],
  [25, ABC, P(乙, 丙, 甲), `${P(甲, 乙, 丙, 丁)}\n`, `${P(乙, 丙, 丁, 甲)}\n`, true],
  [26, ABC, P(甲, 丙, 乙), P(`${甲}\n${乙}`, 新, 丙), P(甲, 新, 丙, 乙), true],
  [27, P(甲, 乙), P(乙, 甲), P(甲, `${乙}改`), P(`${乙}改`, 甲), true],
  [28, ABC, P(乙, 丙, `${甲}改`), P(乙, 丙), P(乙, 丙, `${甲}改`), false],
  [29, P(L, T(), 丙), P("- 清單二\n- 清單一", T(), 丙), P("- 清單二", T(), 丙), P("- 清單二", T(), 丙), true],
  [30, ABC, P(乙, `${甲}改`, 丙), P(甲, `${乙}\n${丙}`), P(乙, `${甲}改`, 丙), false],
  [31, ABC, P(乙, 甲, 丙), P(甲, `${乙}改`, `${丙}改`), P(`${乙}改`, 甲, `${丙}改`), true],
  [32, ABC, P(甲, 丙, 乙), P(`${乙}改`, 甲, 丙), P(甲, 丙, 乙), false],
  [33, P(長, 乙, 丙), P(乙, 丙, 長), P(長.slice(0, -4), 長.slice(-4), 乙, 丙), P(乙, 丙, 長.slice(0, -4), 長.slice(-4)), true],
  [34, P(call, report, milk), P(eggs, call, report), P(call, report), P(eggs, call, report), false],
  [35, P(甲, 乙, 丙, 丁, 戊), P(甲, 乙, 丙, 戊, `${丁}我`), P(甲, 丙, 戊, `${丁}你`, 乙), null, false],
  [36, P(call, report, milk, gym), P(call, gym, report, eggs), P(call, gym, report), null, false],
  [37, P(車, 報, 宿, "啡舍今天開門，告示明天再貼。", quote), P(車, 宿, 報, "啡舍今天開門，告示明天再貼。", quote), P(車, 報, "啡舍今天開門", "告示明天再貼。", quote), null, false],
  ["move one, join two", P(甲, 乙, 丙, 丁), P(甲, 丙, 丁, 乙), P(`${甲}\n${乙}`, 丙, 丁), P(甲, 丙, 丁, 乙), true],
  ["both move one paragraph elsewhere", ABC, P(乙, 甲, 丙), P(甲, 丙, 乙), null, false],
  // a moved paragraph that follows one the mover cut in two stays after both halves
  ["move behind a paragraph cut in two", P(圖 + 交, 驗 + 影, 光, 奶), P(圖 + 交, 驗 + 影, 光, 蛋), P(圖, 交, 奶, 驗 + 影, 光), P(圖, 交, 蛋, 驗 + 影, 光), true],
  ["move behind a paragraph rewritten as two", P(圖 + 交, 驗 + 影, 光, 奶), P(圖 + 交, 驗 + 影, 光, 蛋), P(...換, 奶, 驗 + 影, 光), P(...換, 蛋, 驗 + 影, 光), true],
];

const check = ([, base, x, y, text, clean]: Row) => {
  const [one, two] = [run(base, x, y), run(base, y, x)];
  expect([one.clean, two.clean], `${one.merged}\n---\n${two.merged}`).toEqual([clean, clean]);
  if (text !== null) expect(one.merged).toBe(text);
  if (clean) expect(two.merged).toBe(one.merged);
};

describe("the fixed cases of the first move step", () => {
  it.each(rows)("%s", (...row) => check(row));

  it("does not read the clock", () => {
    const [now, perf] = [Date.now, performance.now];
    let t = 0;
    Date.now = () => (t += 3_600_000);
    performance.now = () => (t += 3_600_000);
    try {
      for (const row of rows) check(row);
    } finally {
      [Date.now, performance.now] = [now, perf];
    }
  });
});

/** One input each step or part of the check decides: without it the answer is another one. */
describe("what each step decides", () => {
  it.each([
    ["the moved paragraph leaves its old place, and a stretch is cut", P("- 清單一", "> 引言一行"), P("> 引言一行", "- 清單一"), "- 清單一他", "moved", true],
    ["no word more often than the sides gained it", P(甲, 丁, "## 標題"), P(`${甲}改`, 丁, "## 標題"), P("## 標題", `${甲}他`, 丁), "whole", false],
    ["each paragraph as many times as the sides changed it", P("- 清單二", "- 清單一"), "- 清單二", P("- 清單一", "- 清單一", "- 清單二"), "whole", false],
    ["moves of different paragraphs fit one order", P(丁, 乙, 丙), P(丙, 乙, 丁), P(丙, 丁, 乙), "moved", true],
    ["a paragraph that changed places is not gone", P("## 標題", "- 清單一"), P("- 清單一", "## 標題"), "## \n\n標題\n\n\n\n- 清單一", "whole", false],
    ["nothing is glued to the paragraph before it", P(丁, 丁, "## 標題"), P("丁段寫", "回家作業。", 丁, "## 標題改"), `${丁}\n## 標題\n\n${丁}`, "whole", false],
  ] as const)("%s", (_name, base, x, y, path, clean) => {
    expect(run(base, x, y)).toMatchObject({ path, clean });
  });
});

describe("time", () => {
  const para = (i: number) => `第${i}段：今天下午記得第${i * 7}項事情，做完再回家看看。`;
  const notes = (n: number) => Array.from({ length: n }, (_, i) => para(i));
  const rotated = (p: string[]) => [...p.slice(1), p[0]!];

  it.each([
    ["one side moves one, the other edits one", 800, (p: string[]) => p.map((s, i) => (i === 400 ? `${s}改` : s)), true, 1_000],
    ["one side moves one, the other edits every paragraph", 800, (p: string[]) => p.map((s) => `${s}改`), false, 1_000],
    ["just inside the limit", 498, (p: string[]) => p.map((s) => `${s}改`), null, 5_000],
  ] as const)("800 paragraphs: %s", { timeout: 60_000 }, (_name, n, edit, clean, limit) => {
    const base = notes(n);
    const start = performance.now();
    const answer = run(base.join("\n\n"), rotated(base).join("\n\n"), edit(base).join("\n\n"));
    expect(performance.now() - start).toBeLessThan(limit);
    if (clean !== null) expect(answer.clean).toBe(clean);
  });

  it("800 paragraphs, both sides rewrite every one: asked at once", { timeout: 60_000 }, () => {
    const base = notes(800);
    const start = performance.now();
    const answer = run(base.join("\n\n"), base.map((p) => `${p}我`).join("\n\n"), base.map((p) => `${p}你`).join("\n\n"));
    expect(performance.now() - start).toBeLessThan(1_000);
    expect(answer.clean).toBe(false);
  });
});
