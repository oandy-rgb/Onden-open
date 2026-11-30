export const GUARD_TEST_TIMEOUT_MS: number;
export const GUARD_HOOK_TIMEOUT_MS: number;
export function isGuardTestFile(testPath: string | undefined): boolean;
export function guardTimeoutsFor(testPath: string | undefined): { testTimeout: number; hookTimeout: number } | null;
export function applyGuardTimeouts(vi: { setConfig(config: { testTimeout?: number; hookTimeout?: number }): void }, testPath: string | undefined): void;
