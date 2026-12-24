import { defineConfig } from "vitest/config";
import { BareItFailsReporter } from "../../scripts/lib/bareItFailsReporter.mjs";
import { workspaceSourceAliases } from "../../scripts/lib/workspaceAliases.mjs";

// `npm run bench` (frontend part): real app code in plain Node, no jsdom, no
// shuffling, one file at a time. Kept apart from vitest.config.ts so the
// regular suite never picks the benchmark up.
export default defineConfig({
  // The @onden/* packages are read from source.
  resolve: { alias: workspaceSourceAliases() },
  test: {
    environment: "node",
    include: ["scripts/bench/*.perf.ts"],
    fileParallelism: false,
    maxWorkers: 1,
    testTimeout: 600_000,
    // Counts bare `it.fails` (they must name their reason: scripts/lib/expectedFailure.mjs); the list only shrinks.
    reporters: ["default", new BareItFailsReporter()],
  },
});
