// Guard: the screens gate's judgements without a browser (scripts/uiChangeLib.mjs, scripts/prLines.mjs): which files count as
// drawing something, what the PR's 「## 畫面」 must hold (negative control (a): a UI change without a script is refused),
// what a 「畫面已看：」 review must say, and the shared reading of 「<詞>：<原因>」 lines. The browser half is
// packages/frontend/e2e/screens/tool/selftest.mjs; the merge half is scripts/merge-gate-selftest.sh.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { cardProblems } from "../../../../../scripts/prCardLib.mjs";
import { carriedLines } from "../../../../../scripts/publishCheck.mjs";
import { hasPhrase, phraseReasons } from "../../../../../scripts/prLines.mjs";
import {
  carryLines, readScreensSection, screensPlan, screensProblems, screensRequired, seenProblems, uiChange, uiKindOf, unchangedReason,
} from "../../../../../scripts/uiChangeLib.mjs";

const SCRIPT = "packages/frontend/e2e/screens/searchNotes.mjs";
const card = [
  "## 驗收卡",
  "**改了什麼**：搜尋結果的標題變粗。",
  "**怎麼試**：打開搜尋、打一個字",
  "**證據**：CI 的改前改後對照",
  "**測了什麼**：搜尋的操作腳本，手機與桌面",
  "**沒測到什麼**：沒有實機",
].join("\n");
const withScreens = `${card}\n\n## 畫面\n\n- \`${SCRIPT}\`\n\n## 做了什麼\n- packages/frontend/e2e/screens/notListed.mjs`;
const exists = (p: string) => p === SCRIPT;
const files = { exists, readText: () => null };

describe("which changed files draw something", () => {
  it("sorts design tokens and global CSS as global, components and their CSS as a screen, data and tests as nothing", () => {
    expect(uiKindOf("packages/frontend/src/styles/tokens.css")).toBe("global");
    expect(uiKindOf("packages/frontend/src/styles/theme-tokens.css")).toBe("global");
    expect(uiKindOf("packages/frontend/src/components/ui/Button.tsx")).toBe("screen");
    expect(uiKindOf("packages/frontend/src/modules/tasks/tasks.css")).toBe("screen");
    expect(uiKindOf("packages/site/src/react/render.tsx")).toBe("screen");
    expect(uiKindOf("packages/frontend/src/components/Button.test.tsx")).toBeNull();
    expect(uiKindOf("packages/frontend/src/test/guards/x.guard.test.ts")).toBeNull();
    expect(uiKindOf("packages/backend/src/routes/nodes.ts")).toBeNull();
    expect(uiKindOf("docs/agents/testing.md")).toBeNull();
  });

  it("counts a frontend .ts only when it renders (React, not a type-only import; DOM styles), and never the data layer", () => {
    expect(uiKindOf("packages/frontend/src/hooks/useX.ts", () => 'import { useState } from "react";')).toBe("screen");
    expect(uiKindOf("packages/frontend/src/lib/x.ts", () => "el.classList.add('open');")).toBe("screen");
    expect(uiKindOf("packages/frontend/src/lib/x.ts", () => 'import type { ReactNode } from "react";\nexport const n = 1;')).toBeNull();
    expect(uiKindOf("packages/frontend/src/lib/x.ts", () => "export const add = (a: number, b: number) => a + b;")).toBeNull();
    expect(uiKindOf("packages/frontend/src/lib/data/notes.ts", () => 'import { useMemo } from "react";')).toBeNull();
  });

  it("a global file anywhere makes the whole change global (the contact sheet covers every screen)", () => {
    expect(uiChange(["packages/frontend/src/components/A.tsx", "packages/frontend/src/styles/global.css"]).kind).toBe("global");
    expect(uiChange(["packages/frontend/src/components/A.tsx"]).kind).toBe("screens");
    expect(uiChange(["README.md"]).kind).toBe("none");
  });
});

describe("the PR's 「## 畫面」 section", () => {
  const screens = uiChange(["packages/frontend/src/components/A.tsx"]);
  const global = uiChange(["packages/frontend/src/styles/tokens.css"]);

  it("reads the script paths of that section only, up to the next heading", () => {
    expect(readScreensSection(withScreens)).toEqual({ found: true, scripts: [SCRIPT], contactSheet: false });
    expect(readScreensSection(card).found).toBe(false);
  });

  it("(a) refuses a UI change with no script, a script that does not exist, or a path outside e2e/screens/", () => {
    expect(screensProblems(card, screens, exists)[0]).toMatch(/要有「## 畫面」一段/);
    expect(screensProblems(`${card}\n\n## 畫面\n\n（之後補）`, screens, exists)[0]).toMatch(/沒有列任何腳本/);
    expect(screensProblems(`${card}\n\n## 畫面\n- packages/frontend/e2e/screens/gone.mjs`, screens, exists)[0]).toMatch(/不存在/);
    expect(screensProblems(`${card}\n\n## 畫面\n- packages/frontend/e2e/screens/tool/run.mjs`, screens, () => true)[0]).toMatch(/不是操作腳本/);
    expect(screensProblems(withScreens, screens, exists)).toEqual([]);
  });

  it("a global style change asks for the contact sheet instead of a script", () => {
    expect(screensProblems(card, global, exists)[0]).toMatch(/聯絡表/);
    expect(screensProblems(`${card}\n\n## 畫面\n全域樣式，看聯絡表`, global, exists)).toEqual([]);
  });

  it("is part of the 驗收卡 check for PRs opened from the start date on, and asks nothing when no screen changed", () => {
    const tsx = ["packages/frontend/src/components/A.tsx"];
    expect(cardProblems(card, tsx, { createdAt: "2026-12-10T01:00:00Z", files })).toHaveLength(1);
    expect(cardProblems(withScreens, tsx, { createdAt: "2026-12-10T01:00:00Z", files })).toEqual([]);
    expect(cardProblems(card, tsx, { createdAt: "2026-12-09T23:00:00Z", files })).toEqual([]);
    expect(cardProblems(card, ["scripts/x.mjs"], { createdAt: "2026-12-10T01:00:00Z", files })).toEqual([]);
    expect(screensRequired(undefined)).toBe(false);
  });

  it("CI takes one PR from the PR text (a PR's own run), its age from PR_CREATED_AT, and no age means it is asked", () => {
    const plan = (body: string, createdAt?: string) => screensPlan({ body, createdAt, messages: [], change: screens, exists });
    expect(plan(withScreens, NEW)).toMatchObject({ kind: "screens", scripts: [SCRIPT], problems: [] });
    expect(plan(card, NEW).problems[0]).toMatch(/這張 PR 動到畫面，但沒有操作腳本/);
    expect(plan(card, OLD).problems).toEqual([]);
    expect(plan(card).problems).toHaveLength(1);
  });
});

const NEW = "2026-12-10T01:00:00Z", OLD = "2026-12-01T01:00:00Z";

describe("what public-push.sh carries into the public commit, one set of lines per PR", () => {
  it("writes each PR's age and own kind, its scripts and its 「畫面不變」, all with its number", () => {
    expect(carryLines([
      { number: 7, createdAt: NEW, body: `${withScreens}\n畫面不變：只改了沒畫出來的狀態`, kind: "screens" },
      { number: 5, createdAt: OLD, body: card, kind: "global" },
    ])).toEqual([`畫面要求：#7 新 screens`, `畫面腳本：#7 ${SCRIPT}`, "畫面不變：#7 只改了沒畫出來的狀態", "畫面要求：#5 舊 global"]);
    expect(carriedLines(`x\n畫面要求：#7 新 screens\n畫面腳本：#7 ${SCRIPT}\n畫面不變：#7 原因`)).toHaveLength(3);
  });

  it("CI reads them back per PR: the union of scripts, and 「畫面不變」 stays with its own PR", () => {
    const messages = [`同步：私人庫 abc\n畫面要求：#7 新 screens\n畫面腳本：#7 ${SCRIPT}\n畫面不變：#7 原因\n畫面要求：#5 新 none\n`];
    const plan = screensPlan({ messages, change: uiChange([]), exists });
    expect(plan.scripts).toEqual([SCRIPT]);
    expect(plan.groups).toEqual([
      { pr: "#7", required: true, kind: "screens", scripts: [SCRIPT], unchanged: "原因" },
      { pr: "#5", required: true, kind: "none", scripts: [], unchanged: null },
    ]);
  });
});

/** A throwaway repository shaped like a merge train: main, PR branches, the train that merged them; the CLI run inside it. */
function trainRepo(prs: { number: number; createdAt: string; body: string; file: string }[]) {
  const dir = mkdtempSync(join(tmpdir(), "ui-train-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_CONFIG_GLOBAL: "/dev/null" } }).trim();
  const put = (path: string, text: string) => { mkdirSync(join(dir, path, ".."), { recursive: true }); writeFileSync(join(dir, path), text); };
  git("init", "-q", "-b", "main");
  put("README.md", "base\n"); git("add", "-A"); git("commit", "-qm", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  const given = prs.map((pr) => {
    git("checkout", "-q", "-B", `pr${pr.number}`, "main");
    put(pr.file, "export const x = 1;\n"); git("add", "-A"); git("commit", "-qm", `pr ${pr.number}`);
    return { number: pr.number, createdAt: pr.createdAt, body: pr.body, head: git("rev-parse", "HEAD") };
  });
  git("checkout", "-q", "-B", "train", "main");
  for (const pr of prs) git("merge", "-q", "--no-ff", "--no-edit", `pr${pr.number}`);
  writeFileSync(join(dir, "prs.json"), JSON.stringify(given));
  const lib = resolve(__dirname, "../../../../../scripts/uiChangeLib.mjs");
  const carried = execFileSync("node", [lib, "carry", "train", "--prs", join(dir, "prs.json")], { cwd: dir, encoding: "utf8" });
  // What public-push.sh does: the train becomes one commit whose message holds the carried lines.
  git("commit", "-q", "--allow-empty", "-m", `同步：私人庫 train\n\n${carried}`);
  const plan = spawnSync("node", [lib, "plan", "main"], { cwd: dir, encoding: "utf8", env: { ...process.env, PR_BODY: "", PR_CREATED_AT: "" } });
  return { carried, code: plan.status, plan: JSON.parse(plan.stdout) };
}

describe("a merge train (no PR of its own): each PR it carries is judged by itself", () => {
  const TSX = "packages/frontend/src/components/A.tsx";
  it("two new PRs that change screens, only one with a script: refused, naming the other", () => {
    const r = trainRepo([
      { number: 7, createdAt: NEW, body: withScreens, file: TSX },
      { number: 8, createdAt: NEW, body: card, file: "packages/frontend/src/components/B.tsx" },
    ]);
    expect(r.carried).toContain("畫面要求：#8 新 screens");
    expect(r.code).toBe(1);
    expect(r.plan.problems).toEqual([expect.stringMatching(/^#8 動到畫面，但沒有操作腳本/)]);
  });

  it("an old PR that changes a screen with a new PR that changes none: passes, nothing to run", () => {
    const r = trainRepo([
      { number: 5, createdAt: OLD, body: card, file: TSX },
      { number: 9, createdAt: NEW, body: card, file: "scripts/x.mjs" },
    ]);
    expect(r.carried).toContain("畫面要求：#5 舊 screens");
    expect(r.carried).toContain("畫面要求：#9 新 none");
    expect(r.code).toBe(0);
    expect(r.plan).toMatchObject({ problems: [], scripts: [] });
  });
});

describe("「畫面已看：」 at merge", () => {
  it("(d) refuses no line, no points, a point without a result, and a point that did not pass", () => {
    expect(seenProblems("審查結論：可合併\n已知缺口：無")[0]).toMatch(/沒有「畫面已看：」/);
    expect(seenProblems("畫面已看：\n\n其他")[0]).toMatch(/沒有逐點/);
    expect(seenProblems("畫面已看：\n- 手機：看起來還行")[0]).toMatch(/沒寫通過或不通過/);
    expect(seenProblems("畫面已看：\n- 手機：通過\n- 桌面：不通過，按鈕被蓋住")).toEqual(["畫面有一點不通過：桌面：不通過，按鈕被蓋住"]);
  });

  it("passes when every point says 通過, one per line or separated by 「；」 on the line", () => {
    expect(seenProblems("審查結論：可合併\n畫面已看：\n- 手機 390 搜尋結果：通過\n1. 桌面 1440 打開筆記：通過\n已知缺口：無")).toEqual([]);
    expect(seenProblems("畫面已看：手機 通過；桌面 通過")).toEqual([]);
  });
});

describe("「<詞>：<原因>」 lines (one reader for 文件不需要更新, 公開前已看過, 畫面不變)", () => {
  it("needs the phrase at the start of a line and a reason on the same line", () => {
    expect(phraseReasons(["x\r\n畫面不變：只改測試名\r\n", "畫面不變：第二個"], "畫面不變")).toEqual(["只改測試名", "第二個"]);
    expect(hasPhrase(["我覺得畫面不變：因為"], "畫面不變")).toBe(false);
    expect(hasPhrase(["畫面不變：\n下一行不是原因"], "畫面不變")).toBe(false);
    expect(unchangedReason([undefined, "畫面不變：顏色只在列印時用"])).toBe("顏色只在列印時用");
  });
});
