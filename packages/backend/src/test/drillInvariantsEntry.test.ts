// scripts/restore-drill.sh runs `tsx scripts/drillInvariants.ts snapshot|compare …`, and the script acts only when it is the entry file.
// The check used to be `import.meta.url === \`file://${process.argv[1]}\``: import.meta.url is percent-encoded, argv[1] is not, so in the
// owner's checkout (under ~/桌面/) the script did nothing, wrote no snapshot and exited 0, and the drill reported success without checking
// anything (deploy-log 2026-12-14). These run the real script from a directory whose name has non-ASCII characters and a space, with no
// command: it must answer with its usage line and exit 2 (an empty run exits 0 and prints nothing). No database is touched.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const REPO = join(import.meta.dirname, "..", "..", "..", "..");
const tsx = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
const root = mkdtempSync(join(tmpdir(), "還原演練 drill-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function runDrill(script: string) {
  return spawnSync(process.execPath, ["--import", tsx, script], { encoding: "utf8", timeout: 60_000, env: { ...process.env, NODE_DISABLE_COMPILE_CACHE: "1" } });
}

describe("drillInvariants.ts knows it is the entry file", () => {
  it("when the file itself lives under a non-ASCII path with a space", () => {
    // A copy of the script in a layout whose imports (../../../scripts, ../../markdown, pg) resolve back into the repository.
    const checkout = join(root, "桌面 copy");
    mkdirSync(join(checkout, "packages", "backend", "scripts"), { recursive: true });
    copyFileSync(join(REPO, "packages/backend/scripts/drillInvariants.ts"), join(checkout, "packages/backend/scripts/drillInvariants.ts"));
    symlinkSync(join(REPO, "packages/backend/package.json"), join(checkout, "packages/backend/package.json")); // "type": "module"
    symlinkSync(join(REPO, "scripts"), join(checkout, "scripts"));
    symlinkSync(join(REPO, "node_modules"), join(checkout, "node_modules"));
    symlinkSync(join(REPO, "packages/markdown"), join(checkout, "packages/markdown"));
    const out = runDrill(join(checkout, "packages/backend/scripts/drillInvariants.ts"));
    expect(out.stderr).toContain("用法：drillInvariants.ts");
    expect(out.status).toBe(2);
  });

  it("when it is started through a link whose path is non-ASCII with a space", () => {
    const link = join(root, "桌面 link");
    symlinkSync(REPO, link);
    const out = runDrill(join(link, "packages/backend/scripts/drillInvariants.ts"));
    expect(out.stderr).toContain("用法：drillInvariants.ts");
    expect(out.status).toBe(2);
  });
});
