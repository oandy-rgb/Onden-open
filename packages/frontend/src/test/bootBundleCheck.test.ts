// scripts/check-boot-bundle.mjs fails the build when the JS loaded after sign-in
// grows past its budget, or one module brings more than its cap into it.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { pickBase } from "../../scripts/boot-delta.mjs";
import { bootGrowthLine, bootRoomLine, checkBootReport, BOOT_BUDGET_GZIP, DEFAULT_MODULE_CAP_GZIP } from "../../scripts/check-boot-bundle.mjs";
import { lateKeysInBoot, ownerOf as pluginOwnerOf, packageOf as pluginPackageOf, staticClosure as pluginClosure } from "../../scripts/bootReportPlugin.mjs";

const report = (modules: Record<string, number>, gzipTotal = BOOT_BUDGET_GZIP - 5_000) => ({
  chunks: ["a.js"],
  rawTotal: gzipTotal * 3,
  gzipTotal,
  modules: Object.fromEntries(Object.entries(modules).map(([id, gzip]) => [id, { raw: gzip * 3, gzip }])),
});

describe("check-boot-bundle", () => {
  it("passes a small boot set", () => {
    expect(checkBootReport(report({ core: BOOT_BUDGET_GZIP - 10_000, tasks: 400, rss: 2_000 }))).toEqual([]);
  });

  it("names the module that is over its cap and says to load it on use", () => {
    const problems = checkBootReport(report({ core: 380_000, kanban: DEFAULT_MODULE_CAP_GZIP + 1_000 }));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('module "kanban"');
    expect(problems[0]).toContain("lazyWithReload");
    expect(problems[0]).toContain("src/modules/kanban/index");
  });

  it("gives a module that is not listed the default cap, and a listed one its own", () => {
    expect(checkBootReport(report({ brand_new: DEFAULT_MODULE_CAP_GZIP + 1 }))).toHaveLength(1);
    expect(checkBootReport(report({ review: 2_800 }))).toEqual([]);
    expect(checkBootReport(report({ review: 2_800 }), { caps: {}, fallbackCap: 2_000 })).toHaveLength(1);
  });

  it("fails over the total budget and names the largest module shares", () => {
    const problems = checkBootReport(report({ core: 500_000, review: 2_500, rss: 2_000 }, BOOT_BUDGET_GZIP + 1));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("over its budget");
    expect(problems[0]).toContain("review");
  });

  it("does not hold the shell's own code (core) to a module cap", () => {
    expect(checkBootReport(report({ core: 450_000 }))).toEqual([]);
  });

  it("refuses the Markdown parser in the boot JS (a pure helper in a module that imports it brings it along)", () => {
    const problems = checkBootReport({ ...report({ core: 300_000 }), packages: ["react-dom", "unified", "micromark", "remark-wiki-link"] });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("unified, micromark");
  });

  it("refuses the board library and d3 in the boot JS, whatever the size", () => {
    const problems = checkBootReport({ ...report({ core: 300_000 }), packages: ["react-dom", "@xyflow/system", "d3-zoom"] });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("@xyflow/system, d3-zoom");
    expect(problems[0]).toContain("import type");
    expect(checkBootReport({ ...report({ core: 300_000 }), packages: ["react-dom", "fuse.js"] })).toEqual([]);
  });
});

describe("bootReportPlugin", () => {
  it("counts a file for the module directory it is in, else for core", () => {
    expect(pluginOwnerOf("/repo/packages/frontend/src/modules/rss/RssScreen.tsx")).toBe("rss");
    expect(pluginOwnerOf("/repo/packages/frontend/src/modules/index.ts")).toBe("core");
    expect(pluginOwnerOf("/repo/packages/frontend/src/components/App.tsx")).toBe("core");
  });

  it("names the npm package a file comes from, scoped or not", () => {
    expect(pluginPackageOf("/repo/node_modules/@xyflow/system/dist/esm/index.js")).toBe("@xyflow/system");
    expect(pluginPackageOf("/repo/node_modules/d3-zoom/src/zoom.js")).toBe("d3-zoom");
    expect(pluginPackageOf("/repo/packages/frontend/src/hooks/useGraphLayout.ts")).toBeNull();
  });

  it("follows static imports only", () => {
    const chunk = (imports: string[], dynamicImports: string[] = []) => ({ type: "chunk", imports, dynamicImports });
    const bundle = { "entry.js": chunk(["shared.js"], ["lazy.js"]), "shared.js": chunk([]), "lazy.js": chunk([]) };
    expect([...pluginClosure(bundle, ["entry.js"])].sort()).toEqual(["entry.js", "shared.js"]);
  });
});

describe("late zh-TW dictionary", () => {
  const late = '  "Only in a screen": "只在畫面裡",\n  "Used at boot": "開機就用",\n  "It\'s quoted": "有引號",\n';
  it("names the late keys a boot chunk holds as a string literal", () => {
    const bundle = { "a.js": { code: 'x(t("Used at boot"));y("It\'s quoted")' } };
    expect(lateKeysInBoot(bundle, ["a.js"], late)).toEqual(["Used at boot", "It's quoted"]);
  });
  it("passes when the boot chunks only hold the boot half", () => {
    expect(lateKeysInBoot({ "a.js": { code: 't("Something else")' } }, ["a.js"], late)).toEqual([]);
  });
});

describe("the boot size lines", () => {
  it("a build says only its own size's room under the budget", () => {
    expect(bootRoomLine(100_000, { budget: 105_120 })).toBe("boot JS room left 5.0 KiB; this change's own growth: npm run boot:delta (on another PR's branch: -- <that branch>)");
  });
  it("asks for a slimming round under 1.5 KiB of room", () => {
    expect(bootRoomLine(104_000, { budget: 105_120 })).toContain("the next slimming round is due");
  });
  it("counts growth from the merge base it was given, not from a number written down earlier", () => {
    expect(bootGrowthLine(100_000, 100_000)).toBe("boot JS vs merge base (97.7 KiB): ±0.0 KiB");
    expect(bootGrowthLine(100_000, 99_000)).toBe("boot JS vs merge base (97.7 KiB): -1.0 KiB");
    expect(bootGrowthLine(100_000, 104_000)).toBe("boot JS vs merge base (97.7 KiB): +3.9 KiB — over +1.0 KiB: say why in the PR description");
  });
});

describe("the base boot:delta compares with when none is named", () => {
  const withRepo = (run: (git: (...args: string[]) => string, commit: (name: string) => string) => void) => {
    const repo = mkdtempSync(join(tmpdir(), "onden-pick-base-"));
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: repo, encoding: "utf8" }).trim();
    const commit = (name: string) => { git("commit", "-q", "--allow-empty", "-m", name); return git("rev-parse", "HEAD"); };
    const publish = (branch: string) => git("update-ref", `refs/remotes/origin/${branch}`, "HEAD");
    try {
      git("init", "-q", "-b", "work");
      commit("start");
      publish("main");
      run(git, commit);
    } finally { rmSync(repo, { recursive: true, force: true }); }
  };

  it("takes the batch branch a change is stacked on, not main", () => withRepo((git, commit) => {
    const batch = commit("someone else's change in the batch");
    git("update-ref", "refs/remotes/origin/base/7", batch);
    commit("mine");
    expect(pickBase(git)).toEqual({ ref: "origin/base/7", commit: batch, ahead: 1 });
  }));

  it("takes main for a change cut from main", () => withRepo((git, commit) => {
    const main = git("rev-parse", "HEAD");
    commit("mine");
    expect(pickBase(git)).toEqual({ ref: "origin/main", commit: main, ahead: 1 });
  }));

  it("passes over a batch with no history in common", () => withRepo((git, commit) => {
    const main = git("rev-parse", "HEAD");
    git("checkout", "-q", "--orphan", "apart");
    commit("unrelated");
    git("update-ref", "refs/remotes/origin/base/apart", "HEAD");
    git("checkout", "-q", "work");
    commit("mine");
    expect(pickBase(git)).toEqual({ ref: "origin/main", commit: main, ahead: 1 });
  }));

  it("does not take a later batch that merged this branch in as its base", () => withRepo((git, commit) => {
    const main = git("rev-parse", "HEAD");
    const mine = commit("mine");
    git("checkout", "-q", "-b", "batch", main);
    commit("another change");
    git("merge", "-q", "--no-ff", "-m", "batch takes mine", mine);
    git("update-ref", "refs/remotes/origin/base/8", "HEAD");
    git("checkout", "-q", "work");
    expect(pickBase(git)).toEqual({ ref: "origin/main", commit: main, ahead: 1 });
  }));
});
