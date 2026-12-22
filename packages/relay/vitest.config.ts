import { BareItFailsReporter } from "../../scripts/lib/bareItFailsReporter.mjs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { testResultsReporters } from "../../scripts/lib/testResultsReporter.mjs";

export default defineConfig({
  resolve: { alias: { "@onden/pairing": fileURLToPath(new URL("../pairing/src/index.ts", import.meta.url)) } },
  test: {
    sequence: { shuffle: { files: true, tests: true } },
    // ONDEN_TEST_RESULTS=<file> also writes the per-test results (scripts/lib/testResultsReporter.mjs; CI uploads them).
    reporters: ["default", new BareItFailsReporter(), ...testResultsReporters()],
  },
});
