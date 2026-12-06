// git must not track a package's node_modules. `.gitignore` used to say `node_modules/`, and the
// trailing slash ignores only a directory, so a symlink named node_modules slipped into commits;
// checking such a commit out replaces the installed folder with a link (often to itself), and
// npm ci / vitest stop working. scripts/persona/node_modules is a deliberate link to shared tools
// outside the workspaces and is out of this guard's scope.
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../../../..");

describe("node_modules stays out of git", () => {
  it("no tracked path under packages/ has a node_modules segment", () => {
    const tracked = execFileSync("git", ["ls-files", "-z", "--", "packages"], { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
      .split("\0")
      .filter((path) => path.split("/").includes("node_modules"));
    expect(tracked).toEqual([]);
  });

  it(".gitignore ignores node_modules whether it is a folder or a link", () => {
    const lines = readFileSync(join(ROOT, ".gitignore"), "utf8").split("\n").map((line) => line.trim());
    expect(lines).toContain("node_modules");
  });
});
