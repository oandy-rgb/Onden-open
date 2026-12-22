import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { BareItFailsReporter } from "../../scripts/lib/bareItFailsReporter.mjs";

export default defineConfig({
  // @onden/markdown is read from source (its dist exists only in the backend image).
  resolve: { alias: { "@onden/markdown": fileURLToPath(new URL("../markdown/src/index.ts", import.meta.url)) } },
  test: {
    // Counts bare `it.fails` (they must name their reason: scripts/lib/expectedFailure.mjs); the list only shrinks.
    reporters: ["default", new BareItFailsReporter()],
    sequence: { shuffle: { files: true, tests: true } },
  },
});
