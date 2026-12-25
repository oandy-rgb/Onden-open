// @vitest-environment node
// The licence notices of adapted code travel with what is built (scripts/codeNotices.mjs). The real builds check their own output
// with the same function; this runs a real Vite build with the plugin, and shows the check failing without it.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "vite";
import { describe, expect, it } from "vitest";
import { CODE_NOTICES, codeNotices, missingNotices } from "../../scripts/codeNotices.mjs";

describe("licence notices in built output", () => {
  it.each([["with the plugin", true], ["without it", false]])("a build %s", async (_name, withPlugin) => {
    const root = mkdtempSync(join(tmpdir(), "onden-notices-"));
    try {
      writeFileSync(join(root, "entry.js"), "export default 1;\n");
      await build({ root, logLevel: "silent", configFile: false, plugins: withPlugin ? [codeNotices()] : [],
        build: { outDir: join(root, "out"), rollupOptions: { input: join(root, "entry.js") } } });
      expect(missingNotices(join(root, "out"))).toEqual(withPlugin ? [] : CODE_NOTICES.map((n) => n.served));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);
});
