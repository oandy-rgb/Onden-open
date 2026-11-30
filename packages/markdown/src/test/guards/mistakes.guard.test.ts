// Guard: 犯過的錯一筆一檔（docs/agents/mistakes/）。說明檔 docs/agents/mistakes.md 不列紀錄，
// 否則每張 PR 都改同一個檔、別人合併後已測過的合併列車全部要重測。規則見 scripts/mistakesLib.mjs。
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { ENTRY_DIR, HOWTO_FILE, entryFileName, entryTemplate, mistakesProblems } from "../../../../../scripts/mistakesLib.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "../../../../..");
const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const heading = "2026-11-30　某個測試的例子";
const good = `### ${heading}\n- **類別**：邊界沒走到\n- **機制**：〔第 1 層〕測試\n`;

function fixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "mistakes-guard-"));
  dirs.push(root);
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), text);
  }
  return root;
}

describe("mistakes: one file per entry", () => {
  it("the real docs follow the rule", () => {
    expect(mistakesProblems(repoRoot)).toEqual([]);
  });

  it("accepts a well-named entry and a fresh template", () => {
    const name = entryFileName(heading);
    expect(mistakesProblems(fixture({ [HOWTO_FILE]: "# 說明\n", [`${ENTRY_DIR}/${name}`]: good }))).toEqual([]);
    expect(mistakesProblems(fixture({ [`${ENTRY_DIR}/${name}`]: entryTemplate(heading) }))).toEqual([]);
  });

  it("names the same file for the same heading and different files for two headings on one day", () => {
    expect(entryFileName(heading)).toBe(entryFileName(heading));
    expect(entryFileName(heading)).not.toBe(entryFileName("2026-11-30　另一個例子"));
    expect(entryFileName(heading)).toMatch(/^2026-11-30-[0-9a-f]{8}\.md$/);
  });

  it("negative control: an entry appended to mistakes.md is red", () => {
    const root = fixture({ [HOWTO_FILE]: `# 說明\n\n${good}` });
    expect(mistakesProblems(root).join("\n")).toContain(`${HOWTO_FILE}：不得列紀錄`);
  });

  it("negative control: an entry file without 機制 is red", () => {
    const text = good.replace("- **機制**：〔第 1 層〕測試\n", "");
    const problems = mistakesProblems(fixture({ [`${ENTRY_DIR}/${entryFileName(heading)}`]: text }));
    expect(problems.join("\n")).toContain("缺少欄位 「機制」");
  });

  it("negative control: a wrong file name is red", () => {
    expect(mistakesProblems(fixture({ [`${ENTRY_DIR}/2026-11-30-deadbeef.md`]: good })).join("\n")).toContain("檔名與標題不符");
    expect(mistakesProblems(fixture({ [`${ENTRY_DIR}/notes.md`]: good })).join("\n")).toContain("檔名要是");
  });
});
