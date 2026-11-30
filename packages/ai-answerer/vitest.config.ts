import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
const GUARD_TIMEOUT_SETUP = fileURLToPath(new URL("../../scripts/lib/guardTimeoutSetup.mjs", import.meta.url));

export default defineConfig({
  test: { include: ["src/**/*.test.ts"], testTimeout: 20_000, setupFiles: [GUARD_TIMEOUT_SETUP] },
});
