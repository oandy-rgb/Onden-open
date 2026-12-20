import { defineConfig } from "vitest/config";
import base from "./vitest.config.js";

// The vitest config Stryker uses (stryker.config.mjs): only the tests that reach the three mutated files
// (sanitizeSchema, mediaEmbed, mediaSanitize). With the whole suite, Stryker's first run (the dry run) was red before it
// mutated anything: a test that compares the generated highlight-grammar table with what the generator writes failed
// there (Stryker works in place and rewrites source files while it runs). A new test for one of those files belongs
// in this list.
// Spread, not mergeConfig: merging would append to base's include instead of replacing it.
export default defineConfig({
  ...base,
  test: {
    ...base.test,
    include: [
      "src/liteEmbed.test.ts",
      "src/mediaEmbed.test.ts",
      "src/mediaTypes.test.ts",
      "src/publishedRenderHostile.test.ts",
      "src/sanitizeBehaviour.test.ts",
      "src/sanitizeSchema.test.ts",
      "src/urlSchemes.test.ts",
    ],
  },
});
