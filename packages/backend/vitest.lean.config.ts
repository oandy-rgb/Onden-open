import { BareItFailsReporter } from "../../scripts/lib/bareItFailsReporter.mjs";
import { defineConfig } from "vitest/config";
import base from "./vitest.config.js";

// `npm run test:lean`: only the *.lean.test.ts files (the regular config leaves them out), without the database globalSetup
// and the skip gate: they compare the Lean model's executable (formal/lean, `lake build`) with the pure merge core, and a
// machine without Lean skips them by name (src/test/leanModel.lean.test.ts). CI's weekly job sets ONDEN_REQUIRE_LEAN=1.
export default defineConfig({
  resolve: base.resolve,
  test: {
    reporters: ["default", new BareItFailsReporter()],
    include: ["src/**/*.lean.test.ts"],
    maxWorkers: 1,
    testTimeout: 60_000,
  },
});
