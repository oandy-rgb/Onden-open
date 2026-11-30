// Guard: a test that scans the repository is not held to vitest's 5 s default (a guard that read 7.4 s of files under the
// guard lane's load failed with "Test timed out in 5000ms" and passed alone in 2.9 s). scripts/lib/guardTimeout.mjs says which
// test files are guards and what limit they get; each package's vitest.config.ts lists the setup file that applies it.
// This file checks the three things that must hold: the setup is wired in every package that has a guard (a new package
// without it fails here), the effective limit of a guard file really is the long one (measured, not read off the config),
// and a file that is not a guard keeps the package's own limit (so the rule cannot grow into "everything is slow").
import { readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { GUARD_TEST_TIMEOUT_MS, guardTimeoutsFor, isGuardTestFile } from "../../../../../scripts/lib/guardTimeout.mjs";

const PACKAGES = resolve(__dirname, "../../../..");
const SETUP = resolve(PACKAGES, "../scripts/lib/guardTimeoutSetup.mjs");

function guardFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (name === "node_modules" || name === "dist") return [];
    if (statSync(path).isDirectory()) return guardFiles(path);
    return isGuardTestFile(path) ? [path] : [];
  });
}

describe("a repo-scanning guard runs under the long time limit", () => {
  it("this very guard file runs under it (the limit the runner gave this test, not read from the config)", ({ task }) => {
    expect(task.timeout).toBe(GUARD_TEST_TIMEOUT_MS);
  });

  it("every package that has a guard test lists the setup that applies the limit in its vitest.config.ts", async () => {
    const missing: string[] = [];
    for (const pkg of readdirSync(PACKAGES)) {
      const dir = join(PACKAGES, pkg);
      if (!statSync(dir).isDirectory() || guardFiles(join(dir, "src")).length === 0) continue;
      const config = (await import(join(dir, "vitest.config.ts"))).default;
      const setupFiles: string[] = config?.test?.setupFiles ?? [];
      if (!setupFiles.some((file) => resolve(dir, file) === SETUP)) missing.push(pkg);
    }
    expect(missing, `no guardTimeoutSetup in vitest.config.ts of: ${missing.join(", ")}`).toEqual([]);
  }, 120_000);

  it("what counts as a guard: the guards folders and *.guard.test.* files, nothing else", () => {
    for (const guard of [
      "/r/packages/backend/src/test/guards/x.guard.test.ts",
      "/r/packages/frontend/src/test/guards/dup.test.ts",
      "/r/packages/ai-answerer/src/adapters/safety.guard.test.ts",
      "C:\\r\\packages\\site\\src\\test\\guards\\a.test.tsx",
    ]) expect(guardTimeoutsFor(guard), guard).toEqual({ testTimeout: GUARD_TEST_TIMEOUT_MS, hookTimeout: GUARD_TEST_TIMEOUT_MS });
    // The negative control: the limit is not handed to a test that scans nothing.
    for (const other of [
      "/r/packages/backend/src/routes/nodes.test.ts",
      "/r/packages/backend/src/test/guards/helper.ts",
      "/r/packages/frontend/src/test/helpers/guards.test.ts",
      undefined,
    ]) expect(guardTimeoutsFor(other), String(other)).toBeNull();
  });
});
