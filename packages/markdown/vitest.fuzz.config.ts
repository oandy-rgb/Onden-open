import { defineConfig } from "vitest/config";
import { BareItFailsReporter } from "../../scripts/lib/bareItFailsReporter.mjs";
import { pinRunSeed } from "../../scripts/lib/testSeed.mjs";

// `npm run test:fuzz` / `test:fuzz:long`: only the *.fuzz.test.ts files (the
// regular config leaves them out). One file per worker; no shuffle seed to
// replay here, the fuzz seed (FUZZ_SEED, else the run seed PROPS_SEED) is what reproduces a failure.
pinRunSeed();

export default defineConfig({
  test: {
    include: ["src/**/*.fuzz.test.ts"],
    maxWorkers: 2,
    reporters: ["default", new BareItFailsReporter()],
    testTimeout: 120_000,
  },
});
