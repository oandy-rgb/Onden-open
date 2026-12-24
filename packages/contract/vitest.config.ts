import { defineConfig } from "vitest/config";
import { BareItFailsReporter } from "../../scripts/lib/bareItFailsReporter.mjs";
import { workspaceSourceAliases } from "../../scripts/lib/workspaceAliases.mjs";

export default defineConfig({
  // The @onden/* packages are read from source.
  resolve: { alias: workspaceSourceAliases() },
  test: {
    // Counts bare `it.fails` (they must name their reason: scripts/lib/expectedFailure.mjs); the list only shrinks.
    reporters: ["default", new BareItFailsReporter()],
    sequence: { shuffle: { files: true, tests: true } },
  },
});
