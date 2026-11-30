// Vitest setup file (listed in each package's vitest.config.ts `setupFiles`): gives a repo-scanning guard its time
// limit. The rule and the reason are in guardTimeout.mjs.
import { expect, vi } from "vitest";
import { applyGuardTimeouts } from "./guardTimeout.mjs";

applyGuardTimeouts(vi, expect.getState().testPath);
