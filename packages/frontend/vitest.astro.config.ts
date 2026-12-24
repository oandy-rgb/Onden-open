import { getViteConfig } from "astro/config";
import { BareItFailsReporter } from "../../scripts/lib/bareItFailsReporter.mjs";
import { workspaceSourceAliases } from "../../scripts/lib/workspaceAliases.mjs";

// Tests that render .astro components (Astro's container API) need Astro's own
// Vite plugins, which the main vitest.config.ts (React + jsdom) doesn't load.
// Run with `npm run test:astro` (CI runs it after the unit tests).
export default getViteConfig({
  // The @onden/* packages are read from source.
  resolve: { alias: workspaceSourceAliases() },
  test: {
    environment: "node",
    include: ["test-astro/**/*.test.ts"],
    // Two workers, as in vitest.config.ts (7 GB RAM, 16 cores).
    maxWorkers: 2,
    // Counts bare `it.fails` (they must name their reason: scripts/lib/expectedFailure.mjs); the list only shrinks.
    reporters: ["default", new BareItFailsReporter()],
  },
});
