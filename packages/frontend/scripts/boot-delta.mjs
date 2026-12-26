// How much boot JS this change adds: builds the working tree and its merge base on this machine and compares
// their dist/boot-report.json. Nothing is written down between runs, so there is no recorded size to go stale.
//
//   npm run boot:delta              against the branch this one was cut from: origin/main or an origin/base/* batch
//   npm run boot:delta -- <ref>     against another branch (a PR stacked on another PR's branch names it)
//
// It says which commit it compared with and how far behind HEAD that is: more commits than the change has means the
// growth includes other people's. The merge base is checked out in a temporary worktree that borrows this checkout's
// node_modules. Both builds are bare `astro build`s, so packages/frontend/dist is left as one: `npm run build` again before using it.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { bootGrowthLine } from "./check-boot-bundle.mjs";

// A function, not a constant: the test imports pickBase where import.meta.url is not a file URL.
const repoRoot = () => fileURLToPath(new URL("../../..", import.meta.url));
const gitHere = (...args) => execFileSync("git", args, { cwd: repoRoot(), encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).trim();

/**
 * The commit HEAD was cut from, among origin/main and the origin/base/* batches: the merge base closest to HEAD that is
 * on that branch's own first-parent line (a batch that merged this branch in later does not count).
 */
export function pickBase(git = gitHere) {
  const refs = git("for-each-ref", "--format=%(refname:short)", "refs/remotes/origin/main", "refs/remotes/origin/base").split("\n").filter(Boolean);
  const found = refs.flatMap((ref) => {
    let commit;
    // A branch with no history in common (or cut off by a shallow clone) has no merge base: git exits 1.
    try { commit = git("merge-base", "HEAD", ref); } catch { return []; }
    if (!git("rev-list", "--first-parent", ref).split("\n").includes(commit)) return [];
    return [{ ref, commit, ahead: Number(git("rev-list", "--count", `${commit}..HEAD`)) }];
  });
  // Ties keep the first ref listed by name after main.
  found.sort((a, b) => a.ahead - b.ahead || Number(b.ref === "origin/main") - Number(a.ref === "origin/main"));
  if (!found.length) throw new Error("no origin/main to compare with: git fetch origin, or name a branch (npm run boot:delta -- <ref>)");
  return found[0];
}

function namedBase(ref) {
  const commit = gitHere("merge-base", "HEAD", ref);
  return { ref, commit, ahead: Number(gitHere("rev-list", "--count", `${commit}..HEAD`)) };
}

/** Builds the frontend of the checkout at `repo` and returns its boot JS size in gzip bytes. */
function bootGzip(repo) {
  const frontend = join(repo, "packages/frontend");
  rmSync(join(frontend, "dist"), { recursive: true, force: true });
  execFileSync("npx", ["astro", "build"], { cwd: frontend, stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, ASTRO_TELEMETRY_DISABLED: "1" } });
  return JSON.parse(readFileSync(join(frontend, "dist/boot-report.json"), "utf8")).gzipTotal;
}

function main() {
  const root = repoRoot();
  const picked = process.argv[2] ? namedBase(process.argv[2]) : pickBase();
  const base = picked.commit;
  console.log(`comparing with ${base.slice(0, 10)} (merge base with ${picked.ref}), ${picked.ahead} commit(s) before HEAD`);
  if (gitHere("diff", "--name-only", base, "--", "package-lock.json")) {
    console.warn("package-lock.json differs from the merge base: the merge base is built with this checkout's packages.");
  }
  const temp = mkdtempSync(join(tmpdir(), "onden-boot-delta-"));
  const baseRepo = join(temp, "base");
  const links = [];
  try {
    gitHere("worktree", "add", "--quiet", "--detach", baseRepo, base);
    for (const folder of ["node_modules", "packages/frontend/node_modules"]) {
      if (!existsSync(join(root, folder))) continue;
      symlinkSync(join(root, folder), join(baseRepo, folder), "junction");
      links.push(join(baseRepo, folder));
    }
    console.log(bootGrowthLine(bootGzip(baseRepo), bootGzip(root)));
    console.log("packages/frontend/dist now holds a bare build (no notices, no checks): npm run build before using it.");
  } finally {
    // Unlinked first, so removing the worktree can never reach into this checkout's packages.
    for (const link of links) unlinkSync(link);
    if (existsSync(baseRepo)) gitHere("worktree", "remove", "--force", baseRepo);
    rmSync(temp, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
