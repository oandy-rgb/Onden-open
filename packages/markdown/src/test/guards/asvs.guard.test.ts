// Guard: OWASP ASVS 5.0.0 level 2 is the acceptance list (owner, 2026-11-28: 「OWASP ASVS 拿來當事前驗收，寫成守門」).
// docs/security/asvs-requirements.json pins the standard (ids and levels, from OWASP's release file); docs/security/asvs-l2.json
// gives our status for each L1/L2 id. This guard keeps the map honest:
//   (a) every L1/L2 id of the pinned standard appears exactly once, with its level, and nothing else does;
//   (b) every test a "guarded" entry names exists, has that exact title, is not skipped or written to fail, and is run by CI;
//   (c) the gap, not-applicable and manual ids only shrink: scripts/ratchetLib.mjs reads them (asvsStatusGroups), checked by
//       ratchet.guard.test.ts, so a gap cannot leave by being relabelled;
//   (d) a "manual" entry checked more than 90 days ago is red, with its id named.
// The second half shows each rule failing on a small map. Logic: scripts/asvsLib.mjs.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { checkAsvsMap, checkPinnedRelease, checkTestRefs, MANUAL_MAX_DAYS, requirementsDigest, testRefs, type AsvsMap, type PinnedAsvs } from "../../../../../scripts/asvsLib.mjs";
import { unreachedTests } from "../../../../../scripts/ciReachLib.mjs";
import { ASVS_MAP, asvsStatusGroups, compareGroups, runRatchet } from "../../../../../scripts/ratchetLib.mjs";
import { testTitles } from "./sources";

const ROOT = join(__dirname, "../../../../..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const PINNED: PinnedAsvs = JSON.parse(read("docs/security/asvs-requirements.json"));
const MAP: AsvsMap = JSON.parse(read(ASVS_MAP));
const today = () => new Date().toISOString().slice(0, 10);
/** The release this repo was audited against (OWASP's 5.0.0 `.flat.json`). The pinned file is checked against these
 *  numbers, so a pinned list edited together with its own checksum is still red: moving to another release means
 *  changing this line, where a reviewer sees it. */
const PINNED_RELEASE = {
  version: "5.0.0",
  sourceSha256: "8201b20eec2908c3380ac600c91c8ba746346fbb808859366abb232027532311",
  requirementsSha256: "6219f005a0d302e6b9d1990d988292e24806b34d2a0f47463aa69ea35b928517",
  rows: 345,
  mapRows: 253,
};

describe("the ASVS L2 map", () => {
  it("the pinned standard is the audited 5.0.0 release: 345 rows, 253 at L1/L2, the same checksums", () => {
    expect(checkPinnedRelease(PINNED, PINNED_RELEASE).join("\n")).toBe("");
  });

  it("every L1/L2 requirement of the pinned standard has exactly one entry, of the right shape, and no manual check is older than 90 days", () => {
    expect(checkAsvsMap(PINNED, MAP, today()).join("\n")).toBe("");
  });

  it("every test a guarded requirement names exists, is not skipped, and is run by CI", () => {
    const refs = testRefs(MAP);
    const files = [...new Set(refs.map((r) => r.file))];
    const errors = checkTestRefs(refs, {
      exists: (file) => existsSync(join(ROOT, file)),
      titles: (file) => testTitles(file, read(file)),
      unreached: new Set(unreachedTests(ROOT, files.filter((f) => existsSync(join(ROOT, f))))),
    });
    expect(errors.join("\n")).toBe("");
  }, 180_000);
});

describe("the ASVS guard fails where it should (negative controls)", () => {
  const pinned = (requirements: [string, number][]): PinnedAsvs => ({
    version: "5.0.0",
    source: { file: "f.json", url: "https://example.invalid/f.json", sha256: "0" },
    text: { base: "https://example.invalid/", chapters: { V1: "v1.md", V2: "v2.md" } },
    requirementsSha256: requirementsDigest(requirements),
    requirements,
  });
  const P = pinned([["V1.1.1", 1], ["V1.1.2", 2], ["V2.1.1", 3]]);
  const na = (id: string, level: number) => ({ id, level, status: "not-applicable", reason: "no such feature" });
  const map = (...requirements: AsvsMap["requirements"]): AsvsMap => ({ version: "5.0.0", requirements });

  it("(a) a missing, a doubled, an L3 and an unknown id, and a wrong level, are each named", () => {
    expect(checkAsvsMap(P, map(na("V1.1.1", 1), na("V1.1.2", 2)), "2026-11-28")).toEqual([]);
    const errors = checkAsvsMap(P, map(na("V1.1.1", 1), na("V1.1.1", 1), na("V2.1.1", 3), na("V9.9.9", 1)), "2026-11-28").join("\n");
    expect(errors).toContain("V1.1.2（L2）：對照表裡沒有這一項");
    expect(errors).toContain("V1.1.1：對照表裡出現 2 次");
    expect(errors).toContain("V2.1.1：不是 ASVS 5.0.0 的 L1/L2 項目");
    expect(errors).toContain("V9.9.9：不是 ASVS 5.0.0 的 L1/L2 項目");
    expect(checkAsvsMap(P, map(na("V1.1.1", 2), na("V1.1.2", 2)), "2026-11-28")).toEqual(["V1.1.1：level 寫 2，標準裡是 1"]);
  });

  it("(a) a hand-edited pinned list no longer matches its checksum, and a chapter without a text link is named", () => {
    const edited = { ...P, requirements: P.requirements.filter(([id]) => id !== "V1.1.2") };
    expect(checkAsvsMap(edited, map(na("V1.1.1", 1)), "2026-11-28").join("\n")).toContain("requirementsSha256 不合");
    const unlinked = { ...P, text: { ...P.text, chapters: { V2: "v2.md" } } };
    expect(checkAsvsMap(unlinked, map(na("V1.1.1", 1), na("V1.1.2", 2)), "2026-11-28").join("\n")).toContain("V1.1.1：釘住的標準沒有 V1 這一章的原文連結");
  });

  it("(a) a pinned list edited together with its own checksum (a row dropped, a level changed) is still red against the guard's release", () => {
    expect(checkPinnedRelease(PINNED, PINNED_RELEASE)).toEqual([]);
    const dropped = PINNED.requirements.filter(([id]) => id !== "V1.2.2");
    const edited = { ...PINNED, requirements: dropped, requirementsSha256: requirementsDigest(dropped) };
    expect(checkAsvsMap(edited, { ...MAP, requirements: MAP.requirements.filter((e) => e.id !== "V1.2.2") }, today())).toEqual([]); // the map check alone is fooled
    expect(checkPinnedRelease(edited, PINNED_RELEASE)).toEqual([
      `釘住的編號清單算出來的雜湊和守門寫的 ${PINNED_RELEASE.requirementsSha256} 不同：清單被改過（刪列、改等級），要換版就連守門的這一行一起改`,
      "釘住的清單有 344 列，守門寫的是 345",
      "釘住的清單有 252 個 L1/L2 項目，守門寫的是 253",
    ]);
    const relevelled = PINNED.requirements.map(([id, level]): [string, number] => [id, id === "V1.2.2" ? 3 : level]);
    expect(checkPinnedRelease({ ...PINNED, requirements: relevelled, requirementsSha256: requirementsDigest(relevelled) }, PINNED_RELEASE)).toHaveLength(2);
    expect(checkPinnedRelease({ ...PINNED, source: { ...PINNED.source, sha256: "0" } }, PINNED_RELEASE)).toEqual([`釘住的發布檔 sha256 是 0，守門寫的是 ${PINNED_RELEASE.sourceSha256}`]);
  });

  it("an entry missing what its status needs, or with an unknown status, is named", () => {
    const errors = checkAsvsMap(P, map(
      { id: "V1.1.1", level: 1, status: "guarded", tests: ["no-separator"] },
      { id: "V1.1.2", level: 2, status: "gap", note: "no issue number" },
    ), "2026-11-28");
    expect(errors).toEqual(["V1.1.1：guarded 要列出測試，每個寫成「測試檔::測試名稱」", "V1.1.2：gap 要有 issue（編號）與 note（缺什麼）"]);
    expect(checkAsvsMap(P, map({ id: "V1.1.1", level: 1, status: "not-applicable" }, { id: "V1.1.2", level: 2, status: "done" }), "2026-11-28"))
      .toEqual(["V1.1.1：not-applicable 要寫 reason（為什麼不適用）", "V1.1.2：狀態「done」不認得（guarded／not-applicable／gap／manual）"]);
  });

  it(`(d) a manual check older than ${MANUAL_MAX_DAYS} days is named; one checked within ${MANUAL_MAX_DAYS} days passes`, () => {
    const manual = (lastChecked: string) => map(na("V1.1.1", 1), { id: "V1.1.2", level: 2, status: "manual", how: "read the threat model", lastChecked });
    expect(checkAsvsMap(P, manual("2026-08-30"), "2026-11-28")).toEqual([]); // 90 days
    expect(checkAsvsMap(P, manual("2026-08-29"), "2026-11-28")).toEqual(["V1.1.2：人工檢查上次是 2026-08-29（91 天前），超過 90 天：重查後更新 lastChecked"]);
    expect(checkAsvsMap(P, manual("someday"), "2026-11-28")).toEqual(["V1.1.2：manual 要有 lastChecked（YYYY-MM-DD）"]);
  });

  it("(b) a named test that is missing, has another title, is skipped, is written to fail, or that no CI job runs is named", () => {
    const refs = testRefs(map(
      { id: "V1.1.1", level: 1, status: "guarded", tests: ["a.test.ts::refuses a forged cookie", "gone.test.ts::anything"] },
      { id: "V1.1.2", level: 2, status: "guarded", tests: ["a.test.ts::sends HSTS", "a.test.ts::is skipped", "a.test.ts::records a hole", "b.test.ts::runs nowhere"] },
    ));
    const source = 'it("refuses a forged cookie", () => {});\ndescribe.skip("off", () => { it("is skipped", () => {}); });\nit.fails("records a hole", () => {});\n';
    const view = {
      exists: (file: string) => file !== "gone.test.ts",
      titles: (file: string) => testTitles(file, file === "a.test.ts" ? source : 'it("runs nowhere", () => {});'),
      unreached: new Set(["b.test.ts"]),
    };
    expect(checkTestRefs(refs, view)).toEqual([
      "V1.1.1：測試檔 gone.test.ts 不存在",
      "V1.1.2：a.test.ts 裡沒有叫「sends HSTS」的測試（寫 it()/test() 的完整標題）",
      "V1.1.2：a.test.ts 的「is skipped」被跳過（.skip／.todo／寫死的 skipIf、runIf），不算守住",
      "V1.1.2：a.test.ts 的「records a hole」寫成 .fails（斷言失敗才算通過，記的是還沒修的洞），不算守住",
      "V1.1.2：b.test.ts 沒有任何 CI 工作在跑（scripts/ciReachLib.mjs），不算守住",
    ]);
  });

  it("(b) test titles: it/test with modifiers and table tests count, describe/step do not, and .skip/.todo/.fixme or a literal skipIf(true)/runIf(false) on the test or a describe around it, or a skip inside its body, mark it skipped; .fails and a fail() inside its body are marked", () => {
    const source = [
      'describe("group", () => {',
      '  it("plain", () => {});',
      '  it.skipIf(!db)("conditional", () => {});',
      '  it.todo("later");',
      '  it.each([1])("each %s", () => {});',
      "});",
      'test.describe.skip("off", () => { test("inside", async () => {}); });',
      'test("pw", async () => { await test.step("a step", async () => {}); });',
      'test.fixme("broken", async () => {});',
      'it.fails("a known hole", () => {});',
      'it.skipIf(true)("never", () => {});',
      'it.runIf(false)("never either", () => {});',
      'describe.skipIf(true)("off too", () => { it("inside off", () => {}); });',
      'it.runIf(true)("runs", () => {});',
      'test("skips itself", async ({ page }) => { test.skip(process.env.CI === "1", "flaky"); });',
      'test("fails on purpose", async () => { test.fail(); });',
      'it("ctx skip", (ctx) => { if (!db) ctx.skip(); });',
      'it("destructured skip", ({ skip }) => { skip(); });',
      'test("info fixme", async ({ page }, testInfo) => { testInfo.fixme(); });',
      'it("calls nothing", (ctx) => { expect(ctx.task.name).toBe("calls nothing"); });',
    ].join("\n");
    expect(testTitles("x.spec.ts", source)).toEqual([
      { title: "plain", skipped: false, fails: false },
      { title: "conditional", skipped: false, fails: false },
      { title: "later", skipped: true, fails: false },
      { title: "each %s", skipped: false, fails: false },
      { title: "inside", skipped: true, fails: false },
      { title: "pw", skipped: false, fails: false },
      { title: "broken", skipped: true, fails: false },
      { title: "a known hole", skipped: false, fails: true },
      { title: "never", skipped: true, fails: false },
      { title: "never either", skipped: true, fails: false },
      { title: "inside off", skipped: true, fails: false },
      { title: "runs", skipped: false, fails: false },
      { title: "skips itself", skipped: true, fails: false },
      { title: "fails on purpose", skipped: false, fails: true },
      { title: "ctx skip", skipped: true, fails: false },
      { title: "destructured skip", skipped: true, fails: false },
      { title: "info fixme", skipped: true, fails: false },
      { title: "calls nothing", skipped: false, fails: false },
    ]);
  });

  describe("(c) the gap, not-applicable and manual ids are lists that only shrink", () => {
    const entry = (id: string, status: string) => (
      status === "gap" ? { id, level: 2, status, issue: 1, note: "x" }
        : status === "guarded" ? { id, level: 2, status, tests: ["a.test.ts::t"] }
          : status === "manual" ? { id, level: 2, status, how: "look", lastChecked: "2026-11-28" }
            : { id, level: 2, status, reason: "none" });
    const mapOf = (statuses: Record<string, string>) => JSON.stringify({ version: "5.0.0", requirements: Object.entries(statuses).map(([id, s]) => entry(id, s)) });
    const groups = (statuses: Record<string, string>) => asvsStatusGroups(ASVS_MAP, mapOf(statuses));
    const gapMap = (...gaps: string[]) => mapOf({ "V1.1.1": "not-applicable", ...Object.fromEntries(gaps.map((id) => [id, "gap"])) });

    it("a new gap is a ratchet failure naming the id; closing a gap is not", () => {
      const base = groups({ "V1.1.2": "gap" });
      expect(compareGroups(base, groups({ "V1.1.2": "gap", "V2.1.1": "gap" }))).toEqual([`${ASVS_MAP}::gap｜V2.1.1：新增項目（原本沒有，現在 1）`]);
      expect(compareGroups(base, groups({ "V1.1.2": "guarded" }))).toEqual([]);
    });

    it("a gap relabelled not-applicable or manual, or a guarded entry relabelled, is a ratchet failure too", () => {
      const base = groups({ "V1.1.2": "gap", "V2.1.1": "guarded" });
      expect(compareGroups(base, groups({ "V1.1.2": "not-applicable", "V2.1.1": "guarded" }))).toEqual([`${ASVS_MAP}::not-applicable｜V1.1.2：新增項目（原本沒有，現在 1）`]);
      expect(compareGroups(base, groups({ "V1.1.2": "manual", "V2.1.1": "guarded" }))).toEqual([`${ASVS_MAP}::manual｜V1.1.2：新增項目（原本沒有，現在 1）`]);
      expect(compareGroups(base, groups({ "V1.1.2": "gap", "V2.1.1": "not-applicable" }))).toEqual([`${ASVS_MAP}::not-applicable｜V2.1.1：新增項目（原本沒有，現在 1）`]);
    });

    it("a map that does not parse, or has no requirements list, throws instead of reading as empty", () => {
      expect(() => asvsStatusGroups(ASVS_MAP, "{ not json")).toThrow("不是有效的 JSON");
      expect(() => asvsStatusGroups(ASVS_MAP, '{"version":"5.0.0"}')).toThrow("沒有 requirements 陣列");
    });

    const dirs: string[] = [];
    afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
    const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });
    const put = (cwd: string, text: string) => {
      mkdirSync(dirname(join(cwd, ASVS_MAP)), { recursive: true });
      writeFileSync(join(cwd, ASVS_MAP), text);
    };

    it("the ratchet over a repository reads the map: a new gap fails, the owner's ratchet-override lets it through, an unreadable map fails even then", () => {
      const dir = mkdtempSync(join(tmpdir(), "asvs-ratchet-"));
      dirs.push(dir);
      git(dir, "init", "-q", "-b", "main");
      put(dir, gapMap("V1.1.2"));
      git(dir, "add", "-A");
      git(dir, "commit", "-q", "-m", "base");
      git(dir, "checkout", "-q", "-b", "work");
      put(dir, gapMap("V1.1.2", "V2.1.1"));
      const refused = runRatchet({ cwd: dir, mainRef: "main" });
      expect(refused.ok).toBe(false);
      expect(refused.errors.join("\n")).toContain("V2.1.1：新增項目");
      git(dir, "commit", "-q", "-am", "mark a gap\n\nratchet-override: the owner agreed this is a gap https://github.com/oandy-rgb/Onden/issues/1#issuecomment-2");
      expect(runRatchet({ cwd: dir, mainRef: "main" }).ok).toBe(true);
      put(dir, "{ broken");
      const unreadable = runRatchet({ cwd: dir, mainRef: "main" });
      expect(unreadable.ok).toBe(false); // a map that cannot be read is a format problem: the override does not pass it
      expect(unreadable.errors.join("\n")).toContain("不是有效的 JSON");
    });
  });
});
