// Guard for the 'the fix was red before' check (scripts/mistakesRed.mjs). A small repository on disk with real product bugs:
// the merge-base has them, the branch fixes them and adds entries. A test that fails on an assertion before the fix is accepted;
// one that already passed, one that only failed to load, an end-to-end test and a malformed entry are reported.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { KINDS, entryFileName } from "../../../../../scripts/mistakesLib.mjs";
import { namePattern, outcomeOf, proveRed } from "../../../../../scripts/mistakesRed.mjs";

const ROOT = join(__dirname, "../../../../..");
const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const nameOf = (title: string) => entryFileName(`2026-11-23　${title}`);
const entry = (title: string, guard: string) => ({ [`docs/agents/mistakes/${nameOf(title)}`]: `### 2026-11-23　${title}\n- **發生了什麼**：〔擁有者先發現〕x。證據：#1\n- **種類**：${KINDS[0]}\n- **現在靠什麼擋**：${guard}\n` });
const cite = (file: string, name: string) => `\`測試：${file} › ${name}\``;
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" }).trim();
const put = (root: string, files: Record<string, string>) => { for (const [p, t] of Object.entries(files)) { mkdirSync(dirname(join(root, p)), { recursive: true }); writeFileSync(join(root, p), t); } };
const test = (from: string, name: string, expr: string, want: string) => `import { ${expr.split("(")[0]} } from '${from}';\ndescribe('${name}', () => { it('works', () => { expect(${expr}).toBe(${want}); }); });\n`;

const LINK = "https://github.com/oandy-rgb/Onden/issues/1#issuecomment-2";
const TITLES = ["修了而且有紅", "修在另一個套件", "修之前也會過", "只是載不進來", "只有端對端", "擁有者放行", "還沒有", "格式不對"];

describe("a fix has to be red before it", () => {
  it("judges each new entry against the merge-base's product code, and leaves old entries alone", () => {
    const root = mkdtempSync(join(tmpdir(), "mistakes-red-"));
    dirs.push(root);
    git(root, "init", "-q");
    // node_modules like an npm workspace: third-party packages, plus a link back into packages/
    mkdirSync(join(root, "node_modules/@w"), { recursive: true });
    symlinkSync(join(ROOT, "node_modules/vitest"), join(root, "node_modules/vitest"), "dir");
    symlinkSync("../../packages/lib", join(root, "node_modules/@w/lib"), "dir");
    put(root, {
      ".gitignore": "node_modules\n",
      "vitest.config.mjs": "export default { test: { globals: true, include: ['src/test/**/*.test.js'] } };\n",
      "src/greet.js": "export const greet = () => 'hi';\n", // the bug: the name is ignored
      "packages/lib/package.json": '{ "name": "@w/lib", "type": "module", "exports": "./index.js" }\n',
      "packages/lib/index.js": "export const twice = (n) => n;\n",
      ...entry("舊的一筆", "舊格式，不在這次的範圍"),
    });
    git(root, "add", "-A"); git(root, "commit", "-qm", "base");
    const base = git(root, "rev-parse", "HEAD");
    put(root, {
      "src/greet.js": "export const greet = (n) => `hi ${n}`;\n", // the fixes
      "packages/lib/index.js": "export const twice = (n) => 2 * n;\n",
      "src/extra.js": "export const extra = () => 1;\n",
      "src/test/fix.test.js": test("../greet.js", "fix", "greet('a')", "'hi a'"),
      "src/test/lib.test.js": test("@w/lib", "lib", "twice(2)", "4"),
      "src/test/already.test.js": test("../greet.js", "already", "greet('a').slice(0, 2)", "'hi'"),
      "src/test/loads.test.js": test("../extra.js", "loads", "extra()", "1"),
      ...entry(TITLES[0], cite("src/test/fix.test.js", "fix > works")),
      ...entry(TITLES[1], cite("src/test/lib.test.js", "lib > works")),
      ...entry(TITLES[2], cite("src/test/already.test.js", "already > works")),
      ...entry(TITLES[3], cite("src/test/loads.test.js", "loads > works")),
      ...entry(TITLES[4], cite("e2e/x.spec.ts", "page > works")),
      ...entry(TITLES[5], `${cite("e2e/x.spec.ts", "page > works")} 〔修正前紅不適用：要實機觸控 ${LINK}〕`),
      ...entry(TITLES[6], "還沒有：只發生在對話裡"),
      ...entry(TITLES[7], "以後小心"),
    });
    git(root, "add", "-A"); git(root, "commit", "-qm", "fixes, tests and entries");

    const locate = (f: string) => (f.startsWith("e2e/") ? { kind: "playwright", id: "x" } : { kind: "vitest", id: "vitest.config.mjs" });
    const { results, failed } = proveRed(root, { base, locate });
    const by = (pick: (v: { status: string; message: string }) => string) =>
      Object.fromEntries(results.map((r) => [TITLES.find((t) => nameOf(t) === r.entry.key), pick(r.verdict)]));
    expect(by((v) => v.status)).toEqual({ 修了而且有紅: "ok", 修在另一個套件: "ok", 修之前也會過: "red", 只是載不進來: "red", 只有端對端: "red", 擁有者放行: "exempt", 還沒有: "none", 格式不對: "red" });
    const said = by((v) => v.message);
    expect(said["修之前也會過"]).toBe("這個測試在修之前也會過，擋不住這個錯");
    expect(said["只是載不進來"]).toMatch(/不是因為斷言失敗/);
    expect(said["只有端對端"]).toMatch(/端對端.*留言連結/);
    expect(failed).toBe(true);
  }, 180_000);

  it("tells an assertion failure from a load failure in vitest's report, and anchors the name", () => {
    const report = (status: string, failureMessages: string[]) => ({ testResults: [{ status: "failed", assertionResults: [{ fullName: "a b", status, failureMessages }] }] });
    expect(outcomeOf(report("failed", ["AssertionError: expected 1 to be 2\n at x"]), "a > b")).toBe("assertion");
    expect(outcomeOf(report("failed", ["TypeError: x is not a function"]), "a > b")).toBe("other");
    expect(outcomeOf(report("passed", []), "a > b")).toBe("passed");
    expect(outcomeOf({ testResults: [{ status: "failed", assertionResults: [] }] }, "a > b")).toBe("other");
    expect(namePattern("a (x) > b.c")).toBe("^a \\(x\\) b\\.c$");
  });

  // CI runs the script with node, which refuses a missing named export; vitest's import would only make it undefined.
  it("runs as the CI step runs it: node loads the script and everything it imports", () => {
    const out = execFileSync(process.execPath, [join(ROOT, "scripts/mistakesRed.mjs"), "--base", "HEAD"], { cwd: ROOT, encoding: "utf8", env: { ...process.env, GITHUB_STEP_SUMMARY: "" } });
    expect(out).toMatch(/這次沒有新增錯誤紀錄/);
  }, 60_000);
});
