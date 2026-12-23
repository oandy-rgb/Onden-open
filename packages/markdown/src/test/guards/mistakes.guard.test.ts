// Guard: the records of mistakes (docs/agents/mistakes/, one file per entry). An entry is a title and three fields, written only
// in four cases; a second time needs a test; a cited test exists and CI runs it. Rules: scripts/mistakesLib.mjs. The howto file
// lists no entry, or every PR would edit the same file and every tested merge train would have to run again.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { ARCHIVE_DIR, CASES, ENTRY_DIR, HOWTO_FILE, KINDS, citedTestProblems, entryFileName, entryTemplate, mistakesProblems, parseEntryFile, readEntries } from "../../../../../scripts/mistakesLib.mjs";
import { makeResolver } from "../../../../../scripts/mistakesTests.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "../../../../..");
const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

function fixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "mistakes-guard-"));
  dirs.push(root);
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), text);
  }
  return root;
}

const heading = "2026-11-30　某個測試的例子";
const TEST = "`測試：a.test.ts › suite > case`";
const happened = "〔擁有者先發現〕清單少一項。證據：#1";
const entry = (fields: Partial<Record<"happened" | "kind" | "guard", string>> = {}) =>
  `### ${heading}\n- **發生了什麼**：${fields.happened ?? happened}\n- **種類**：${fields.kind ?? KINDS[0]}\n- **現在靠什麼擋**：${fields.guard ?? TEST}\n`;
const problemsOf = (text: string, more: Record<string, string> = {}) => mistakesProblems(fixture({ [`${ENTRY_DIR}/${entryFileName(heading)}`]: text, ...more })).join("\n");

describe("mistake entries: a title and three fields", () => {
  it("the real records follow the rules and cite tests that exist", () => {
    expect(mistakesProblems(repoRoot)).toEqual([]);
    const entries = readEntries(repoRoot);
    const files = entries.flatMap((e) => e.tests.map((t) => t.file));
    if (!files.length) return;
    const resolver = makeResolver(repoRoot);
    resolver.prepare(files);
    expect(citedTestProblems(entries, resolver.resolve)).toEqual([]);
  }, 300_000);

  it("accepts an entry with a test, and one with 還沒有 and a reason", () => {
    expect(problemsOf(entry())).toBe("");
    expect(problemsOf(entry({ guard: "還沒有：只發生在對話裡" }))).toBe("");
  });

  it("refuses an empty template, an old seven-field entry and a fourth line, and says what to do", () => {
    expect(problemsOf(entryTemplate(heading))).toMatch(/只能是/);
    const old = `### ${heading}\n- **類別**：邊界沒走到\n- **機制**：測試\n`;
    for (const text of [old, `${entry()}- 又發生了一次\n`]) expect(problemsOf(text)).toMatch(/--new .*改寫成三欄；不是就刪掉這個檔/);
  });

  it("refuses a case outside the four, a missing story or evidence, and a kind outside the list", () => {
    expect(problemsOf(entry({ happened: "清單少一項。證據：#1" }))).toContain("哪一種情況");
    expect(problemsOf(entry({ happened: "〔審查發現〕清單少一項。證據：#1" }))).toContain("哪一種情況");
    expect(problemsOf(entry({ happened: "〔擁有者先發現〕證據：#1" }))).toContain("寫一句發生的事");
    expect(problemsOf(entry({ happened: "〔擁有者先發現〕清單少一項。" }))).toContain("證據：");
    expect(problemsOf(entry({ kind: "邊界沒走到" }))).toContain("「種類」只能是");
  });

  it("refuses 還沒有 without a reason, both, neither, and an exemption without the owner's comment link", () => {
    expect(problemsOf(entry({ guard: "還沒有" }))).toContain("後面要寫原因");
    for (const guard of ["以後小心", `還沒有：${TEST}`]) expect(problemsOf(entry({ guard }))).toContain("二選一");
    expect(problemsOf(entry({ guard: `${TEST} 〔修正前紅不適用：要實機〕` }))).toContain("留言連結");
    expect(problemsOf(entry({ guard: `${TEST} 〔修正前紅不適用：要實機 https://github.com/oandy-rgb/Onden/issues/1#issuecomment-2〕` }))).toBe("");
  });

  it("a second time names an earlier entry that exists, and 還沒有 is refused", () => {
    const earlier = `${ARCHIVE_DIR}/2026-11-01-0123abcd.md`;
    const again = `〔同一種錯第二次：${earlier}〕清單又少一項。證據：#2`;
    const files = { [earlier]: "舊的一筆" };
    expect(problemsOf(entry({ happened: again }), files)).toBe("");
    expect(problemsOf(entry({ happened: again }))).toContain("指名一個存在的前一筆");
    expect(problemsOf(entry({ happened: "〔同一種錯第二次〕又少一項。證據：#2" }), files)).toContain("指名一個存在的前一筆");
    expect(problemsOf(entry({ happened: again, guard: "還沒有：之後做" }), files)).toContain("不能寫「還沒有」");
  });

  it("refuses a file name that does not match its title, and an entry listed in the howto file", () => {
    expect(mistakesProblems(fixture({ [`${ENTRY_DIR}/2026-11-30-deadbeef.md`]: entry() })).join("\n")).toContain("檔名與標題不符");
    expect(mistakesProblems(fixture({ [`${ENTRY_DIR}/notes.md`]: entry() })).join("\n")).toContain("檔名要是");
    expect(mistakesProblems(fixture({ [HOWTO_FILE]: `# 說明\n\n${entry()}` })).join("\n")).toContain("不得列紀錄");
    expect(mistakesProblems(fixture({ [HOWTO_FILE]: `# 說明\n\n\`\`\`\n${entry()}\`\`\`\n` }))).toEqual([]);
  });

  it("the howto file lists the same cases and kinds as the script", () => {
    const howto = readFileSync(join(repoRoot, HOWTO_FILE), "utf8");
    const column = (title: string) => {
      const table = howto.split(`| ${title} |`)[1]?.split("\n\n")[0] ?? "";
      return table.split("\n").slice(2).map((row) => row.split("|")[1].trim());
    };
    expect(column("情況")).toEqual(CASES);
    expect(column("種類")).toEqual(KINDS);
  });
});

describe("a cited test has to exist and run in CI (a repository on disk)", () => {
  const files = { "packages/a/src/x.test.ts": "", "packages/a/src/y.test.ts": "", "packages/a/src/orphan.test.ts": "" };
  const config = "packages/a/vitest.config.ts";
  const ownershipOf = () => ({
    r: { files: new Set<string>() },
    owned: new Map([
      ["packages/a/src/x.test.ts", [{ kind: "vitest", id: config, ran: true }]],
      ["packages/a/src/y.test.ts", [{ kind: "vitest", id: config, ran: true }]],
      ["packages/a/src/orphan.test.ts", [{ kind: "vitest", id: "packages/a/vitest.fuzz.config.ts", ran: false }]],
    ]),
  });
  const collectors = {
    vitest: () => new Map([["packages/a/src/x.test.ts", new Map([["suite > works", "run"], ["suite > skipped", "skip"], ["suite > later", "todo"]])]]),
    playwright: () => new Map(),
  };

  it("passes a test that exists; reports a missing name, skip, todo, a file no CI job runs and a missing file", () => {
    const root = fixture(files);
    execFileSync("git", ["init", "-q"], { cwd: root });
    execFileSync("git", ["add", "-A"], { cwd: root });
    const r = makeResolver(root, { ownershipOf, collectors } as never);
    r.prepare(["packages/a/src/x.test.ts", "packages/a/src/orphan.test.ts", "packages/a/src/gone.test.ts"]);
    const why = (file: string, name: string) => citedTestProblems([parseEntryFile("e.md", entry({ guard: `\`測試：${file} › ${name}\`` }))], r.resolve).join("\n");
    expect(why("packages/a/src/x.test.ts", "suite > works")).toBe("");
    expect(why("packages/a/src/x.test.ts", "suite > nope")).toContain("沒有叫這個名字的測試");
    expect(why("packages/a/src/x.test.ts", "suite > skipped")).toContain("skip");
    expect(why("packages/a/src/x.test.ts", "suite > later")).toContain("todo");
    expect(why("packages/a/src/orphan.test.ts", "suite > works")).toContain("沒有任何 CI 工作會跑");
    expect(why("packages/a/src/gone.test.ts", "suite > works")).toContain("不存在");
  });

  it("the real collector finds a test of this repository", () => {
    const me = "packages/markdown/src/test/guards/mistakes.guard.test.ts";
    const resolver = makeResolver(repoRoot);
    resolver.prepare([me]);
    expect(resolver.resolve(me, "a cited test has to exist and run in CI (a repository on disk) > the real collector finds a test of this repository")).toEqual({ ok: true });
  }, 300_000);
});
