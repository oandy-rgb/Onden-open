// Guard: 「預期失敗」只對指名的原因算通過（mistakes.md 2026-11-17、2026-11-18）。
// 輔助在 scripts/lib/expectedFailure.mjs；裸的 `it.fails` 由 scripts/lib/bareItFailsReporter.mjs 在每次 vitest 結束時計數，
// 基準 scripts/bare-it-fails-baseline.json 只准減少（目標是空物件）。
// 這裡放兩個反例：以別的原因失敗、已經會通過，輔助都必須紅；再用真的 vitest 跑一個含裸 it.fails 的專案，確認計數看得到。
// 計數只在接上它的設定裡有效，所以最後檢查每份 packages/*/vitest*.config.* 都接上了（反例：拿掉一份的登記就紅）。
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { BASELINE_FILE, bareItFailsProblems, unwiredVitestConfigs } from "../../../../../scripts/lib/bareItFailsReporter.mjs";
import { expectFailureBecause, itFailsBecause } from "../../../../../scripts/lib/expectedFailure.mjs";

describe("expectFailureBecause: red unless it fails for the named reason", () => {
  it("passes when it fails with a matching message (sync and async)", async () => {
    await expectFailureBecause(/expected 1 to be 2/, () => { expect(1).toBe(2); });
    await expectFailureBecause(/boom/, async () => { throw new Error("boom: the named defect"); });
  });

  it("matches the message of the cause too (fast-check wraps the real assertion in 'Property failed')", async () => {
    await expectFailureBecause(/the real assertion/, () => { throw new Error("Property failed after 3 tests", { cause: new Error("the real assertion") }); });
  });

  it("reads vitest's \"+0\" as the number 0, and leaves \"-0\" and \"+0.5\" alone", async () => {
    await expectFailureBecause(/from: \d+, to: 1 /, () => { expect({ from: 0, to: 1 }).toEqual({ from: 2, to: 1 }); });
    await expectFailureBecause(/expected -0 to be 1/, () => { expect(-0).toBe(1); });
    await expectFailureBecause(/^shift \+0\.5$/, () => { throw new Error("shift +0.5"); });
  });

  it("COUNTER-EXAMPLE: fails for another reason → red, and says what it actually failed with", async () => {
    const red = await expectFailureBecause(/named defect/, () => { throw new Error("Cannot find module './renamed.js'"); }).then(() => null, (error: Error) => error);
    expect(red, "a failure with a different message must not count as the pinned one").not.toBeNull();
    expect(red!.message).toContain("失敗的原因和釘住的不同");
    expect(red!.message).toContain("Cannot find module './renamed.js'");
  });

  it("COUNTER-EXAMPLE: it already passes → red, with the instruction to turn it into a plain test", async () => {
    for (const fn of [() => undefined, async () => undefined]) {
      const red = await expectFailureBecause(/anything/, fn).then(() => null, (error: Error) => error);
      expect(red, "a pinned failure that no longer fails is fixed: it must say so").not.toBeNull();
      expect(red!.message).toContain("已經修好");
    }
  });

  it("a non-Error throw is matched by its text", async () => {
    await expectFailureBecause(/plain string/, () => { throw "a plain string"; });
  });
});

describe("itFailsBecause registers an ordinary test (not a bare it.fails)", () => {
  itFailsBecause(/seven is not eight/)("passes while the named failure is there", () => { expect(7, "seven is not eight").toBe(8); });
  itFailsBecause(/arg-ok/)("keeps the options and timeout arguments", { timeout: 5_000 }, async () => { throw new Error("arg-ok"); });
});

describe("bare it.fails are counted from vitest's own task info and may only shrink", () => {
  const dirs: string[] = [];
  afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
  // moduleId is made relative to the repository root inside the reporter, so give it a path under it.
  const module = (file: string, fails: boolean[]) => ({ moduleId: join(BASELINE_FILE, "..", "..", file), children: { allTests: () => fails.map((f) => ({ task: { fails: f } })) } });

  it("fails a file with more bare it.fails than the baseline lists", () => {
    const problems = bareItFailsProblems([module("packages/x/a.test.ts", [true, false, true])], {});
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("packages/x/a.test.ts：2 個裸的 it.fails（基準 0）");
    expect(bareItFailsProblems([module("packages/x/a.test.ts", [true, true])], { "packages/x/a.test.ts": 2 })).toEqual([]);
    expect(bareItFailsProblems([module("packages/x/a.test.ts", [false, false])], {})).toEqual([]);
  });

  it("the committed baseline is an object of positive counts (target: empty)", async () => {
    const baseline = JSON.parse((await import("node:fs")).readFileSync(BASELINE_FILE, "utf8")) as Record<string, number>;
    for (const n of Object.values(baseline)) expect(n).toBeGreaterThan(0);
  });

  it("COUNTER-EXAMPLE: a real vitest run with a bare it.fails ends red; one with itFailsBecause does not", () => {
    const dir = mkdtempSync(join(tmpdir(), "bare-fails-"));
    dirs.push(dir);
    const reporter = pathToFileURL(join(BASELINE_FILE, "..", "lib", "bareItFailsReporter.mjs")).href;
    const vitest = pathToFileURL(join(BASELINE_FILE, "..", "..", "node_modules", "vitest", "dist", "index.js")).href;
    writeFileSync(join(dir, "vitest.config.mjs"), `import { defineConfig } from ${JSON.stringify(pathToFileURL(join(BASELINE_FILE, "..", "..", "node_modules", "vitest", "dist", "config.js")).href)};\nimport { BareItFailsReporter } from ${JSON.stringify(reporter)};\nexport default defineConfig({ test: { reporters: ["default", new BareItFailsReporter()] } });\n`);
    writeFileSync(join(dir, "bare.test.mjs"), `import { it } from ${JSON.stringify(vitest)};\nit.fails("a bare pin", () => { throw new Error("any reason at all"); });\n`);
    const run = (): { status: number; output: string } => {
      try { return { status: 0, output: execFileSync(process.execPath, [join(BASELINE_FILE, "..", "..", "node_modules", "vitest", "vitest.mjs"), "run", "--root", dir, "--config", join(dir, "vitest.config.mjs")], { encoding: "utf8", stdio: "pipe" }) }; }
      catch (error) { const e = error as { status: number; stdout: string; stderr: string }; return { status: e.status, output: `${e.stdout}${e.stderr}` }; }
    };
    const bare = run();
    expect(bare.status, bare.output).not.toBe(0);
    expect(bare.output).toContain("裸的 it.fails");
    writeFileSync(join(dir, "bare.test.mjs"), `import { it } from ${JSON.stringify(vitest)};\nimport { itFailsBecause } from ${JSON.stringify(pathToFileURL(join(BASELINE_FILE, "..", "lib", "expectedFailure.mjs")).href)};\nitFailsBecause(/named/)("a named pin", () => { throw new Error("named defect"); });\nit("plain", () => {});\n`);
    const named = run();
    expect(named.status, named.output).toBe(0);
  }, 120_000);
});

describe("every vitest config of every package counts bare it.fails", () => {
  const REPO = join(BASELINE_FILE, "..", "..");
  const configs = (): Record<string, string> => Object.fromEntries(readdirSync(join(REPO, "packages")).flatMap((pkg) => {
    let names: string[];
    try { names = readdirSync(join(REPO, "packages", pkg)); } catch { return []; }
    return names.filter((name) => /^vitest.*\.config\.(ts|mjs|js)$/.test(name)).map((name) => [`packages/${pkg}/${name}`, readFileSync(join(REPO, "packages", pkg, name), "utf8")]);
  }));

  it("each packages/*/vitest*.config registers BareItFailsReporter or spreads one that does", () => {
    const found = configs();
    expect(Object.keys(found).length, "the scan found no vitest configs").toBeGreaterThan(5);
    expect(unwiredVitestConfigs(found), "these vitest configs do not count bare it.fails: add reporters: [\"default\", new BareItFailsReporter()] (scripts/lib/bareItFailsReporter.mjs)").toEqual([]);
  });

  it("COUNTER-EXAMPLE: taking the registration out of one config (or out of the base another spreads) turns it red", () => {
    const registered = `import { BareItFailsReporter } from "../../scripts/lib/bareItFailsReporter.mjs";\nexport default defineConfig({ test: { reporters: ["default", new BareItFailsReporter()] } });\n`;
    const spreads = `import base from "./vitest.config.js";\nexport default defineConfig({ ...base, test: { ...base.test, include: ["x"] } });\n`;
    const bare = `export default defineConfig({ test: { include: ["x"] } });\n`;
    expect(unwiredVitestConfigs({ "packages/a/vitest.config.ts": registered, "packages/a/vitest.fuzz.config.ts": spreads })).toEqual([]);
    expect(unwiredVitestConfigs({ "packages/a/vitest.config.ts": registered, "packages/b/vitest.config.ts": bare })).toEqual(["packages/b/vitest.config.ts"]);
    expect(unwiredVitestConfigs({ "packages/a/vitest.config.ts": bare, "packages/a/vitest.fuzz.config.ts": spreads })).toEqual(["packages/a/vitest.config.ts", "packages/a/vitest.fuzz.config.ts"]);
    // Spreading the base but replacing its reporters drops the count.
    const overrides = spreads.replace(`include: ["x"]`, `reporters: ["dot"]`);
    expect(unwiredVitestConfigs({ "packages/a/vitest.config.ts": registered, "packages/a/vitest.fuzz.config.ts": overrides })).toEqual(["packages/a/vitest.fuzz.config.ts"]);
    // A base from another package does not count: "./" only.
    expect(unwiredVitestConfigs({ "packages/a/vitest.config.ts": registered, "packages/b/vitest.fuzz.config.ts": spreads })).toEqual(["packages/b/vitest.fuzz.config.ts"]);
    // Every real config, with the registration of the first one taken out, is red.
    const real = configs();
    const victim = Object.keys(real).find((p) => real[p].includes("new BareItFailsReporter()"))!;
    expect(unwiredVitestConfigs({ ...real, [victim]: real[victim].replace(/new BareItFailsReporter\(\),?\s*/, "") })).toContain(victim);
  });
});
