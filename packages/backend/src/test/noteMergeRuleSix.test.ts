// What the paragraph merge with moves (rule 6, services/noteMerge) may not do: say "merged" over a change nobody sees, or ask where every change
// fits. The cases are the shortest ones the random histories of scripts/measure-paragraph-merge-rules.mts found.
import { describe, expect, it, vi } from "vitest";
import { mergeHeadsByParagraphs } from "../services/noteMerge/index.js";

// no database here: no history says what was dragged
vi.mock("../services/bodyLineage.js", async (original) => ({ ...(await original<typeof import("../services/bodyLineage.js")>()), movesBetween: async () => [] }));

/** The view of `texts` (newest first) over `base`, with moves. */
async function merged(base: string, texts: readonly string[]) {
  const heads = texts.map((text, k) => ({ text, stamp: { wall: 100 - k, counter: 0, origin: "abc"[k]!, seq: 1 } }));
  const r = await mergeHeadsByParagraphs("rule-six", heads, base, true);
  if ("reason" in r) throw new Error(r.reason);
  return r.merge;
}
const P = (...p: string[]) => p.join("\n\n") + "\n";
const before = (text: string, first: string, second: string) => expect(text.indexOf(first), `${first} before ${second} in\n${text}`).toBeLessThan(text.indexOf(second));

const 買 = "- [ ] 要買牛奶", 買了 = "- [x] 要買牛奶", 甲 = "老師上課提到光合作用。記得要先完成實驗報告。", 乙 = "老師上課提到細胞分裂。晚上一起去看夜市。", 複 = "- [ ] 複習第三章";

describe("an order every version has", () => {
  it("is not turned round by the moves of others", async () => {
    const base = P(買, 甲, 乙, 複);
    const { merged: text, clean } = await merged(base, [
      P(甲, 買, 乙, 複), P(買, 甲, 乙, 複, "記得要先完成期末企劃。老師上課提到分組。"), P(買了, 甲, 複, 乙),
    ]);
    if (clean) before(text, "要買牛奶", "複習第三章");
  });
});

describe("a paragraph one side removed and another moved", () => {
  const 寫 = "- [ ] 記得問老師成績", 標 = "## 第三週", 末 = "記得要先完成讀書心得。";
  it("is asked about, the removal shown", async () => {
    const base = P("- 複習單字", 寫, 標, 末);
    const answer = await merged(base, [P("- 複習單字", 標, 末, 寫), P("- 複習單字", 標, 末)]);
    expect(answer.clean).toBe(false);
    expect(answer.merged).not.toContain("問老師成績");
    expect(answer.conflicts.map((c) => c.current).join()).toContain("問老師成績");
  });
  it("leaves the others merged when three wrote", async () => {
    const base = P("- 複習單字", 寫, 標, 末);
    const answer = await merged(base, [P("- 複習單字", 標, 末, 寫), P("- 複習單字", 標, 末), P("- 複習單字和片語", 寫, 標, 末)]);
    expect(answer.clean).toBe(false);
    expect(answer.merged).toContain("單字和片語");
    expect(answer.conflicts).toHaveLength(1);
  });
});

it("a paragraph one side cut in two and another removed is not said merged", async () => {
  const two = "下週以前要交讀書心得。老師上課提到引用格式。", more = "今天開會討論的是分工。晚上一起去看展覽。";
  const answer = await merged(P(two, 買, more), [
    P("下週以前要交讀書心得。", "老師上課提到引用格式。", 買, more), P(買, two, more), P(買, more),
  ]);
  expect(answer.clean).toBe(false);
});

it("a sentence rewritten by one side and another line edited by another are both kept", async () => {
  const base = P("## 作業", "## 考試", "老師上課提到光合作用。", "這次作業的重點是引用。");
  const answer = await merged(base, [P("## 作業和報告", "## 考試", "老師上課提到光合作用。", "這次作業的重點是引用。"), P("## 作業", "## 考試", "老師上課提到細胞分裂。", "這次作業的重點是引用。")]);
  expect(answer).toMatchObject({ clean: true, merged: P("## 作業和報告", "## 考試", "老師上課提到細胞分裂。", "這次作業的重點是引用。") });
});

describe("moves of different paragraphs", () => {
  const A = "今天開會討論的是分工。", B = "圖書館借到了統計學。", C = "晚上一起去看電影。", D = "下週以前要交報告。";
  it("by two writers fit one order", async () => {
    const answer = await merged(P(A, B, C, D), [P(B, C, D, A), P(A, D, B, C)]);
    expect(answer).toMatchObject({ clean: true, merged: P(D, B, C, A) });
  });
  it("and a third writer's edit goes with them", async () => {
    const answer = await merged(P(A, B, C, D), [P(B, C, D, A), P(A, D, B, C), P(A, `${B}和微積分。`, C, D)]);
    expect(answer).toMatchObject({ clean: true, merged: P(D, `${B}和微積分。`, C, A) });
  });
});

it("a moved line of a short list is asked about when another side removed it", async () => {
  const line = (...what: string[]) => what.map((w) => `- [ ] 要買${w}`).join("\n") + "\n";
  const answer = await merged(line("牛奶", "雞蛋", "吐司", "咖啡", "蘋果"), [line("衛生紙", "雞蛋", "咖啡", "蘋果"), line("牛奶", "雞蛋", "咖啡", "蘋果", "吐司")]);
  expect(answer.clean).toBe(false);
  expect(answer.conflicts.map((c) => c.current).join()).toContain("吐司");
});
