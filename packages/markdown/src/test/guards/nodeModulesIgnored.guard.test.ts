// Guard: a `node_modules` that is a symbolic link (a worktree borrowing another checkout's install) is ignored
// like the folder. A rule ending in "/" matches folders only, and git records a link as a file, so such links were
// committed by a merge and broke `npm ci` on every other machine.
import { execFileSync, spawnSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "../../../../..");

describe("node_modules links stay out of the repository", () => {
  it("the ignore rules match a node_modules that is not a folder (a symbolic link), at the root and in a package", () => {
    // Paths that do not exist are checked as files, which is how git sees a symbolic link.
    const paths = ["node_modules-link-probe/node_modules", "packages/no-such-package/node_modules"];
    const ignored = paths.filter((p) => spawnSync("git", ["check-ignore", "-q", "--no-index", p], { cwd: ROOT }).status === 0);
    expect(ignored).toEqual(paths);
  });

  it("no node_modules is tracked at the root or in a package", () => {
    const tracked = execFileSync("git", ["ls-files", "--", "node_modules", "packages/*/node_modules"], { cwd: ROOT, encoding: "utf8" })
      .split("\n").filter(Boolean);
    expect(tracked).toEqual([]);
  });
});
