import { BareItFailsReporter } from "../../scripts/lib/bareItFailsReporter.mjs";
import { defineConfig } from "vitest/config";
import base from "./vitest.config.js";

// `npm run test:longrun`: only the *.longrun.test.ts files (the regular config leaves them out), with the regular database setup. Not with the ending
// that setup adds to every test of the suite (stampedEndingSetup.ts): the long run judges its own nodes. PGlite, whatever DATABASE_URL says about an
// engine: what it measures is the browser edition's too (how long a database of that size takes to open).
process.env.ONDEN_DB_DRIVER = "pglite";

export default defineConfig({
  resolve: base.resolve,
  test: {
    include: ["src/**/*.longrun.test.ts"],
    globalSetup: ["src/test/globalSetup.ts"],
    setupFiles: ["src/test/workerSetup.ts"],
    fileParallelism: false,
    maxWorkers: 2,
    reporters: ["default", new BareItFailsReporter()],
    env: base.test!.env,
  },
});
