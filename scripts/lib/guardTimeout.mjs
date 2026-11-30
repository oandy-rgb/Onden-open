// The time limit of a test that scans the repository. A guard reads and parses every source or test file, so its time
// grows with the number of files and with how many guards run beside it (the guard lane runs whole folders at once);
// vitest's 5 s default catches a hang, not a scan. One rule for all of them instead of a number on each test:
// every test file under a `test/guards/` folder, or named `*.guard.test.*`, runs with this limit, and a new guard gets
// it without remembering to ask. A test that needs more still passes its own number as the third argument of `it`.
// Applied by `applyGuardTimeouts`, called from each package's vitest setup file; checked by the `guardTimeout.guard.test.ts`
// of each package (a guard that ran under the default fails there).
export const GUARD_TEST_TIMEOUT_MS = 120_000;
export const GUARD_HOOK_TIMEOUT_MS = 120_000;

/** Is this test file a repo-scanning guard (by where it lives or what it is called)? */
export function isGuardTestFile(testPath) {
  const path = String(testPath ?? "").replaceAll("\\", "/");
  return /\/test\/guards\/[^/]+\.test\.tsx?$/.test(path) || /\.guard\.test\.tsx?$/.test(path);
}

/** The limits a test file runs under, or null when it keeps the package's own. */
export function guardTimeoutsFor(testPath) {
  return isGuardTestFile(testPath) ? { testTimeout: GUARD_TEST_TIMEOUT_MS, hookTimeout: GUARD_HOOK_TIMEOUT_MS } : null;
}

/** Called once per test file from a setup file: `applyGuardTimeouts(vi, expect.getState().testPath)`. */
export function applyGuardTimeouts(vi, testPath) {
  const limits = guardTimeoutsFor(testPath);
  if (limits) vi.setConfig(limits);
}
