import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { BareItFailsReporter } from "../../scripts/lib/bareItFailsReporter.mjs";
const GUARD_TIMEOUT_SETUP = fileURLToPath(new URL("../../scripts/lib/guardTimeoutSetup.mjs", import.meta.url));

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    testTimeout: 20_000,
    setupFiles: [GUARD_TIMEOUT_SETUP],
    // The self-check puts a secret file in the tool's home folder (selfCheck.mjs). Tests run stand-in tools, and a test
    // can end while a check still runs in the background; a home that does not exist keeps the person's real home
    // untouched (the check then leaves that file out). selfCheck.test.ts gives its stand-ins a real temporary home.
    env: { HOME: "/nonexistent/onden-ai-answerer-test-home" },
    // Counts bare `it.fails` (they must name their reason: scripts/lib/expectedFailure.mjs); the list only shrinks.
    reporters: ["default", new BareItFailsReporter()],
  },
});
