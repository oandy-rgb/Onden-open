// Guard: 基準檔與例外清單只准減少（agent 不能手改數字或在例外陣列多加一條來過關）。
// 邏輯在 scripts/ratchetLib.mjs，`npm run ratchet:check` 跑同一份；規則與逃生門寫在那個檔的開頭。
// TS 例外清單用 `// ratchet:list <標籤>` 標記，才會被比對。
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { compareGroups, jsonGroups, jsonTypeChanges, overrideLines, runRatchet, tsGroups } from "../../../../../scripts/ratchetLib.mjs";

describe("baselines and exception lists only shrink", () => {
  it("nothing grew since the merge-base with origin/main", () => {
    const result = runRatchet();
    expect(result.ok, result.errors.join("\n")).toBe(true);
  }, 120_000);
});

describe("the ratchet itself", () => {
  const dirs: string[] = [];
  afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });
  const put = (cwd: string, file: string, text: string) => {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    writeFileSync(join(cwd, file), text);
  };
  const GUARD = "packages/backend/src/test/guards/x.guard.test.ts";
  const list = (...paths: string[]) => `// ratchet:list KEPT\nconst KEPT: Record<string, string> = {\n${paths.map((p) => `  "${p}": "why",`).join("\n")}\n};\n`;
  const BASELINE = "scripts/allowlist-baseline.json";

  /** main 有一份基準與一份例外清單；分支從它開出，回傳工作目錄。 */
  function repo() {
    const dir = mkdtempSync(join(tmpdir(), "ratchet-"));
    dirs.push(dir);
    git(dir, "init", "-q", "-b", "main");
    put(dir, BASELINE, JSON.stringify({ "be-console": { "a.ts": 2 } }));
    put(dir, GUARD, list("a.ts", "b.ts"));
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "base");
    git(dir, "checkout", "-q", "-b", "work");
    return dir;
  }
  const check = (dir: string) => runRatchet({ cwd: dir, mainRef: "main" });

  it("passes when nothing changed or entries only shrink", () => {
    const dir = repo();
    expect(check(dir).ok).toBe(true);
    put(dir, BASELINE, JSON.stringify({ "be-console": { "a.ts": 1 } }));
    put(dir, GUARD, list("a.ts"));
    expect(check(dir).ok).toBe(true);
  });

  it("fails when a baseline count grows or a file key is added under an existing rule", () => {
    const dir = repo();
    put(dir, BASELINE, JSON.stringify({ "be-console": { "a.ts": 3, "c.ts": 1 } }));
    const result = check(dir);
    expect(result.ok).toBe(false);
    expect(result.errors.join("\n")).toContain("a.ts：計數變大（原本 2，現在 3）");
    expect(result.errors.join("\n")).toContain("c.ts：新增項目");
  });

  it("fails when an exception list gets a new entry", () => {
    const dir = repo();
    put(dir, GUARD, list("a.ts", "b.ts", "c.ts"));
    const result = check(dir);
    expect(result.ok).toBe(false);
    expect(result.errors.join("\n")).toContain("#KEPT｜c.ts：新增項目");
  });

  it("allows a whole new rule group and a brand-new list", () => {
    const dir = repo();
    put(dir, BASELINE, JSON.stringify({ "be-console": { "a.ts": 2 }, "be-new-rule": { "z.ts": 9 } }));
    put(dir, GUARD, `${list("a.ts", "b.ts")}// ratchet:list OTHER\nconst OTHER = ["q.ts"];\n`);
    expect(check(dir).ok).toBe(true);
  });

  it("lets a ratchet-override with a link to the owner's consent through and says so", () => {
    const dir = repo();
    put(dir, GUARD, list("a.ts", "b.ts", "c.ts"));
    git(dir, "commit", "-q", "-am", "widen\n\nratchet-override: 另一個 PR 正在改 c.ts https://github.com/oandy-rgb/Onden/issues/12#issuecomment-345");
    const result = check(dir);
    expect(result.ok).toBe(true);
    expect(result.notes.join("\n")).toContain("ratchet-override");
  });

  // 一個 override 寫了「依擁有者排程指示」，其實擁有者沒有同意：沒有連結，審查員沒有東西可以核對。
  it("refuses a ratchet-override without a link to the owner's consent", () => {
    const dir = repo();
    put(dir, GUARD, list("a.ts", "b.ts", "c.ts"));
    git(dir, "commit", "-q", "-am", "widen\n\nratchet-override: 依擁有者排程指示，c.ts 先列進例外");
    const result = check(dir);
    expect(result.ok).toBe(false);
    expect(result.errors.join("\n")).toContain("放寬基準要附擁有者同意的連結");
    expect(result.errors.join("\n")).toContain("#KEPT｜c.ts：新增項目");
  });

  it("accepts only links to this repository's issues or comments", () => {
    const ok = [
      "ratchet-override: x https://github.com/oandy-rgb/Onden/issues/12#issuecomment-345",
      "ratchet-override: x https://github.com/oandy-rgb/Onden/pull/7#issuecomment-1",
      "ratchet-override: x（https://github.com/oandy-rgb/Onden/issues/2117）",
    ];
    const not = [
      "ratchet-override: x https://github.com/oandy-rgb/Onden/pull/7",
      "ratchet-override: x https://github.com/oandy-rgb/Onden-open/issues/3#issuecomment-1",
      "ratchet-override: x https://github.com/someone/else/issues/3#issuecomment-1",
      "ratchet-override: x https://github.com/oandy-rgb/Onden/issues/12/files",
    ];
    for (const line of ok) expect(overrideLines(`subject\n\n${line}`).linked, line).toEqual([line]);
    for (const line of not) expect(overrideLines(`subject\n\n${line}`), line).toEqual({ linked: [], unlinked: [line] });
    // A link on another line does not count: the reviewer reads the override line.
    expect(overrideLines("ratchet-override: x\nhttps://github.com/oandy-rgb/Onden/issues/12#issuecomment-345").linked).toEqual([]);
  });

  it("compares against the merge-base, not the tip of main", () => {
    const dir = repo();
    git(dir, "checkout", "-q", "main");
    put(dir, GUARD, list("a.ts")); // main 之後又縮小了一條；分支沒動，不該被判為新增
    git(dir, "commit", "-q", "-am", "main shrinks");
    git(dir, "checkout", "-q", "work");
    expect(check(dir).ok).toBe(true);
  });

  it("fails when the marker is removed but the list is still there", () => {
    const dir = repo();
    put(dir, GUARD, list("a.ts", "b.ts", "c.ts").replace("// ratchet:list KEPT\n", ""));
    const result = check(dir);
    expect(result.ok).toBe(false);
    expect(result.errors.join("\n")).toContain("標記");
  });

  it("fails, saying to fetch, when the main ref does not exist", () => {
    const dir = repo();
    const result = runRatchet({ cwd: dir, mainRef: "nope" });
    expect(result.ok).toBe(false);
    expect(result.errors.join("\n")).toMatch(/nope[\s\S]*git fetch/);
  });

  it.each([
    ["an allowlist table under guards/allowlist", "packages/frontend/src/test/guards/allowlist/owners.ts", list("a.ts"), list("a.ts", "z.ts")],
    ["the a11y baseline", "packages/frontend/src/test/a11y/baseline.ts", list("a.ts"), list("a.ts", "z.ts")],
    ["a scan test's marked list outside the guards folders", "packages/backend/src/test/helpers/sweepWriteBodies.ts", list("a.ts"), list("a.ts", "z.ts")],
    ["the PGlite skip list", "packages/backend/src/test/helpers/pgliteSkipList.ts", list("a.ts"), list("a.ts", "z.ts")],
    ["the layout-audit baseline", "packages/frontend/e2e/layout-audit/baseline.json", JSON.stringify({ violations: [{ rule: "R1" }] }), JSON.stringify({ violations: [{ rule: "R1" }, { rule: "R2" }] })],
    ["the bench budgets", "bench-budgets.json", JSON.stringify({ metrics: { a: { median: 10 } } }), JSON.stringify({ metrics: { a: { median: 11 } } })],
  ])("also watches %s", (_name, file, before, after) => {
    const dir = repo();
    git(dir, "checkout", "-q", "main");
    put(dir, file, before);
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "add");
    git(dir, "checkout", "-q", "-B", "work2");
    expect(check(dir).ok).toBe(true);
    put(dir, file, after);
    expect(check(dir).ok).toBe(false);
  });

  it("a JSON baseline's top level: a description string is not an item, a number is, and an emptied {} still compares", () => {
    const F = "scripts/tap-target-baseline.json";
    const base = jsonGroups(F, JSON.stringify({ "fe-tap": { "a.tsx": 2 } }));
    expect(compareGroups(base, jsonGroups(F, JSON.stringify({ about: "what this counts", "fe-tap": { "a.tsx": 2 } })))).toEqual([]);
    expect(compareGroups(base, jsonGroups(F, JSON.stringify({ "說明": "x", "//": "y", "fe-tap": { "a.tsx": 2 } })))).toEqual([]);
    expect(compareGroups(base, jsonGroups(F, JSON.stringify({ "b.tsx": 1, "fe-tap": { "a.tsx": 2 } })))).toEqual([`${F}::(根)｜b.tsx：新增項目（原本沒有，現在 1）`]);
    const described = jsonGroups(F, JSON.stringify({ about: "old text", "a.tsx": 2 }));
    expect(compareGroups(described, jsonGroups(F, JSON.stringify({ about: "new text", "a.tsx": 2 })))).toEqual([]);
    expect(compareGroups(described, jsonGroups(F, JSON.stringify({ about: "old text", "a.tsx": 3 })))).toEqual([`${F}::(根)｜a.tsx：計數變大（原本 2，現在 3）`]);
    const emptied = jsonGroups(F, "{}\n");
    expect(compareGroups(emptied, jsonGroups(F, JSON.stringify({ about: "x" })))).toEqual([]);
    expect(compareGroups(emptied, jsonGroups(F, JSON.stringify({ about: "x", "c.tsx": 1 })))).toEqual([`${F}::(根)｜c.tsx：新增項目（原本沒有，現在 1）`]);
  });

  it("a count that was a number and is now not a finite number is a format error, at the top level and nested", () => {
    const F = "scripts/dup-baseline.json";
    for (const bad of ["1e9", "Infinity", "0x5", "9", " 1e3", true, null, { count: 2 }, [2]]) {
      expect(jsonTypeChanges(F, JSON.stringify({ "a.ts": 2 }), JSON.stringify({ "a.ts": bad })), `top ${JSON.stringify(bad)}`).toEqual([
        `${F}｜a.ts：原本是數字 2，現在是 ${JSON.stringify(bad)}；計數要寫成有限的數字。要放設定值或說明，請放進巢狀物件，或在 ratchetLib.mjs 的 DESCRIPTION_KEYS 加一個鍵（要審）`,
      ]);
      expect(jsonTypeChanges(F, JSON.stringify({ rule: { deep: { "a.ts": 2 } } }), JSON.stringify({ rule: { deep: { "a.ts": bad } } })), `nested ${JSON.stringify(bad)}`).toHaveLength(1);
    }
    // Lower, removed or brand new: not a type change (the groups judge those).
    expect(jsonTypeChanges(F, JSON.stringify({ "a.ts": 2, r: { "b.ts": 3 } }), JSON.stringify({ "a.ts": 1, "c.ts": "9", r: {} }))).toEqual([]);
    // A value that was a string may become another string or a number: layout-audit's viewport.
    const LAYOUT = "packages/frontend/e2e/layout-audit/baseline.json";
    expect(jsonTypeChanges(LAYOUT, JSON.stringify({ violations: [{ rule: "R1" }], viewport: { width: "1100" } }), JSON.stringify({ violations: [{ rule: "R1" }], viewport: { width: "1200" } }))).toEqual([]);
    expect(jsonTypeChanges(LAYOUT, JSON.stringify({ viewport: "1100" }), JSON.stringify({ viewport: "1200" }))).toEqual([]);
    expect(jsonTypeChanges(F, "{ nope", "{}")).toEqual([]);
  });

  it("a description string is not an item; an unreadable file or a root that is not an object or an array is a problem, not a deletion", () => {
    const F = "packages/markdown/src/test/guards/textCut.baseline.json";
    const base = jsonGroups(F, JSON.stringify({ "a.ts": 2 }));
    const fine: string[] = [];
    expect(compareGroups(base, jsonGroups(F, JSON.stringify({ about: "what this counts", "說明": "x", "//": "y", "a.ts": 2 }), fine))).toEqual([]);
    expect(fine).toEqual([]);
    expect(compareGroups(base, jsonGroups(F, JSON.stringify({ "a.ts": 2, "c.ts": "reason" })))).toEqual([`${F}::(根)｜c.ts：新增項目（原本沒有，現在 1）`]);
    for (const [text, message] of [["{ nope", `${F}：不是合法的 JSON，無法比對`], ["null", `${F}：根是 null，不是物件或陣列，無法比對`], ["7", `${F}：根是 7，不是物件或陣列，無法比對`], ['"x"', `${F}：根是 "x"，不是物件或陣列，無法比對`]]) {
      const problems: string[] = [];
      expect(() => jsonGroups(F, text, problems), text).not.toThrow();
      expect(problems, text).toEqual([message]);
    }
  });

  it("a top-level array: its values are items, a number-like string is not a problem", () => {
    const F = "scripts/dup-near-baseline.json";
    const problems: string[] = [];
    const before = jsonGroups(F, JSON.stringify(["a", "5"]), problems);
    expect(problems).toEqual([]);
    expect(compareGroups(before, jsonGroups(F, JSON.stringify(["a", "5"])))).toEqual([]);
    expect(compareGroups(before, jsonGroups(F, JSON.stringify(["a", "5", "b"])))).toEqual([`${F}::(根)｜2：新增項目（原本沒有，現在 1）`]);
    expect(jsonTypeChanges(F, JSON.stringify(["a", 5]), JSON.stringify(["a", "5"]))).toEqual([]);
  });

  it("fails on a count turned into a string, nested or at the top, even with a ratchet-override trailer", () => {
    const dir = repo();
    put(dir, BASELINE, JSON.stringify({ "be-console": { "a.ts": "1e9" } }));
    git(dir, "commit", "-q", "-am", "widen\n\nratchet-override: 試試看 https://github.com/oandy-rgb/Onden/issues/1#issuecomment-2");
    const result = check(dir);
    expect(result.ok).toBe(false);
    expect(result.errors.join("\n")).toContain(`${BASELINE}｜be-console › a.ts：原本是數字 2，現在是 "1e9"`);
  });

  it("a module-entry allowlist's top-level key is an entry: a new importer is a new item, not a new rule", () => {
    for (const F of ["packages/frontend/eslint-rules/module-entry-allowlist.json", "packages/backend/eslint-rules/module-entry-allowlist.json"]) {
      const base = jsonGroups(F, JSON.stringify({ "components/A": ["lib/x"] }));
      expect(compareGroups(base, jsonGroups(F, JSON.stringify({ "components/A": ["lib/x"], "components/B": ["lib/y"] }))), F).toEqual([`${F}::(根)｜components/B：新增項目（原本沒有，現在 1）`]);
      expect(compareGroups(base, jsonGroups(F, JSON.stringify({ "components/A": ["lib/x", "lib/z"] }))), F).toEqual([`${F}::components/A｜lib/z：新增項目（原本沒有，現在 1）`]);
      expect(compareGroups(base, jsonGroups(F, JSON.stringify({}))), F).toEqual([]);
      expect(compareGroups(jsonGroups(F, "{}"), jsonGroups(F, JSON.stringify({ "components/C": [] }))), F).toEqual([`${F}::(根)｜components/C：新增項目（原本沒有，現在 1）`]);
    }
    const RULES = "scripts/allowlist-baseline.json";
    expect(compareGroups(jsonGroups(RULES, JSON.stringify({ "be-console": { "a.ts": 1 } })), jsonGroups(RULES, JSON.stringify({ "be-console": { "a.ts": 1 }, "be-new": { "z.ts": 1 } })))).toEqual([]);
  });

  it("reads keys, counts, comments and strings with brackets in a marked literal", () => {
    const text = [
      "// ratchet:list A",
      'const A: Record<string, { count: number; reason: string }> = {',
      '  "a.ts": { count: 2, reason: "has ] and { inside, and, commas" }, // trailing, comment',
      '  "b.ts": { count: 1, reason: `${X}; y` },',
      "};",
      "// ratchet:list B",
      "rule.temporary = [NAV, \"c.ts\"];",
    ].join("\n");
    const groups = tsGroups("f.ts", text);
    expect([...groups.get("f.ts#A")!]).toEqual([["a.ts", 2], ["b.ts", 1]]);
    expect([...groups.get("f.ts#B")!]).toEqual([["NAV", 1], ["c.ts", 1]]);
  });
});
