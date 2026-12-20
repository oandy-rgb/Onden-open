import { BareItFailsReporter } from "../../scripts/lib/bareItFailsReporter.mjs";
import { defineConfig } from "vitest/config";
import { testResultsReporters } from "../../scripts/lib/testResultsReporter.mjs";

export default defineConfig({
  test: {
    sequence: { shuffle: { files: true, tests: true } },
    // ONDEN_TEST_RESULTS=<file> also writes the per-test results (scripts/lib/testResultsReporter.mjs; CI uploads them).
    reporters: ["default", new BareItFailsReporter(), ...testResultsReporters()],
  },
});
