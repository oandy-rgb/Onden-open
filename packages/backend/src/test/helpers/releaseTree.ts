// An earlier release's own program, on disk, ready to run (upgradeFromReleases.integration.test.ts; issue #3357 row 216).
//
// RELEASES are the last three different commits of docs/deploy-log.md, newest first. The log and the private commits are not in the public mirror that runs CI
// (scripts/public-mirror/README.md), so each entry also names the public commit made from it ("同步：私人庫 <sha>"): the same code. The list is written here and
// does not follow the log by itself; after a deploy, put the new one first and drop the last. ONDEN_UPGRADE_FROM=<full commit>[,…] runs others instead.
//
// Where the files come from: this checkout when it has the commit, else a `git fetch --depth=1` of the public commit into a throwaway repository (CI's checkout
// is shallow; the fetch needs the network and no credentials, and leaves this repository as it was). A release that can be found in neither way fails the test.
//
// The old program runs from its own sources (tsx), with its own @onden/* packages and its own database engine (OWN_ENGINE, at the versions of its lock file:
// the engine writes the files the new program then opens, and the program reaches into it, pgliteDiskFs.ts). The other third-party packages are THIS
// checkout's node_modules: a difference only their version makes is not seen here.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type Release = { commit: string; publicCommit?: string };

export const RELEASES: Release[] = [
  { commit: "c2e3f55c0f520704e6a5c77c82885ec0c47f6d3a", publicCommit: "bfc9c8c011b446b2800cb8ba6ce6df3a9008f9e0" }, // 2026-12-26
  { commit: "5d8eae48233f984c29a5d670003fb353727b5843", publicCommit: "89172f836b466ff405215533cad656a32d52350e" }, // 2026-12-25 16:46
  { commit: "0bfd29fe649689b0398f5337d059c8a5c92e25a0", publicCommit: "7a1388cdd787dfa7d859793112f0990e131789a5" }, // 2026-12-25 08:58
];

export function releasesUnderTest(): Release[] {
  const asked = process.env.ONDEN_UPGRADE_FROM?.split(",").map((s) => s.trim()).filter(Boolean);
  if (!asked?.length) return RELEASES;
  return asked.map((commit) => RELEASES.find((r) => r.commit.startsWith(commit)) ?? { commit });
}

export const REPOSITORY = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../..");
const PUBLIC_REPOSITORY = "https://github.com/oandy-rgb/Onden-open";
const PACKAGES = ["backend", "contract", "desktop", "markdown", "site"];
const ENGINE_SCOPE = "@electric-sql";
const OWN_ENGINE = [`${ENGINE_SCOPE}/pglite`, `${ENGINE_SCOPE}/pglite-pgvector`];

const git = (cwd: string, args: string[]) => execFileSync("git", ["-C", cwd, ...args], { stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 30 });

/** The git directory and commit that hold the release. */
function locate(release: Release, scratch: string): [string, string] {
  try {
    git(REPOSITORY, ["cat-file", "-e", `${release.commit}^{commit}`]);
    return [REPOSITORY, release.commit];
  } catch {
    if (!release.publicCommit) throw new Error(`release ${release.commit}: not in this checkout, and no public commit is named for it`);
    const bare = join(scratch, `fetch-${release.publicCommit.slice(0, 9)}.git`);
    git(scratch, ["init", "-q", "--bare", bare]);
    git(bare, ["fetch", "-q", "--depth=1", PUBLIC_REPOSITORY, release.publicCommit]);
    return [bare, release.publicCommit];
  }
}

export type ReleaseTree = { root: string; backend: string; desktopSrc: string; file: (path: string) => string };

type Locked = { version: string; integrity: string };
const lockedIn = (root: string, name: string) =>
  (JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8")) as { packages: Record<string, Locked> }).packages[`node_modules/${name}`]!;

/** Puts the release's database engine in `modules`: this checkout's where both locks name one version, else the package its lock names, from the registry. */
function installOwnEngine(root: string, modules: string, scratch: string): void {
  mkdirSync(join(modules, ENGINE_SCOPE));
  for (const name of OWN_ENGINE) {
    const wanted = lockedIn(root, name);
    if (wanted.version === lockedIn(REPOSITORY, name).version) {
      symlinkSync(join(REPOSITORY, "node_modules", name), join(modules, name));
      continue;
    }
    const answer = execFileSync("npm", ["pack", "--json", `${name}@${wanted.version}`], {
      cwd: scratch, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, NODE_DISABLE_COMPILE_CACHE: "1" }, // npm switches Node's compile cache on, which stays behind in the temp directory
    });
    const [packed] = JSON.parse(answer) as Array<{ filename: string; integrity: string }>;
    if (packed!.integrity !== wanted.integrity) throw new Error(`${name}@${wanted.version}: the registry's package is not the one the release's lock names`);
    mkdirSync(join(modules, name));
    execFileSync("tar", ["-xzf", join(scratch, packed!.filename), "-C", join(modules, name), "--strip-components=1"]);
  }
}

/** Lays the release out under `scratch` as a small checkout of its own. */
export function releaseTree(release: Release, scratch: string): ReleaseTree {
  const [repository, commit] = locate(release, scratch);
  const root = join(scratch, release.commit.slice(0, 9));
  mkdirSync(root);
  const tar = git(repository, ["archive", commit, "--", ...PACKAGES.map((p) => `packages/${p}`), "scripts/lib", "package.json", "package-lock.json"]);
  execFileSync("tar", ["-x", "-C", root], { input: tar, maxBuffer: 1 << 30 });

  // node_modules: the third-party packages of this checkout, and the release's own database engine and @onden/* packages
  const modules = join(root, "node_modules");
  mkdirSync(join(modules, "@onden"), { recursive: true });
  for (const name of readdirSync(join(REPOSITORY, "node_modules"))) {
    if (name !== "@onden" && name !== ENGINE_SCOPE) symlinkSync(join(REPOSITORY, "node_modules", name), join(modules, name));
  }
  installOwnEngine(root, modules, scratch);
  const nested = join(REPOSITORY, "packages/backend/node_modules");
  if (existsSync(nested)) symlinkSync(nested, join(root, "packages/backend/node_modules"));
  for (const name of PACKAGES) {
    const manifestPath = join(root, "packages", name, "package.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { name: string; exports?: Record<string, unknown> };
    if (!manifest.name.startsWith("@onden/")) continue;
    // their exports point Node at dist/, which is not built; the sources they also name ("types") are what tsx runs
    for (const entry of Object.values(manifest.exports ?? {})) {
      const conditions = entry as { types?: string; default?: string };
      if (conditions.types?.endsWith(".ts") && !conditions.types.endsWith(".d.ts")) conditions.default = conditions.types;
    }
    writeFileSync(manifestPath, JSON.stringify(manifest));
    symlinkSync(join(root, "packages", name), join(modules, manifest.name));
  }
  return { root, backend: join(root, "packages/backend"), desktopSrc: join(root, "packages/desktop/src"), file: (path) => join(root, path) };
}
