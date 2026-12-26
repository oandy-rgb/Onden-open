// Guard: the public repo is the private repo (scripts/public-mirror/README.md). The mirror used to run by itself on every
// push to main; when that stopped (2026-11-16) public main fell behind and nothing said so. Now two steps nobody can skip
// refuse to go on while public main is not private main: sending a branch to the public CI, and building a deploy.
// Both ask scripts/public-mirror/verify.sh, which is run here against two small repositories on disk.
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const ROOT = join(__dirname, "../../../../..");
const VERIFY = join(ROOT, "scripts/public-mirror/verify.sh");
const read = (file: string) => readFileSync(join(ROOT, file), "utf8");

describe("public main is private main, or the next step stops", () => {
  const dirs: string[] = [];
  afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
  const temp = () => { const d = mkdtempSync(join(tmpdir(), "mirror-")); dirs.push(d); return d; };
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf8" }).trim();

  /** A private repo with `origin` and `open` remotes, both bare, and one commit on main that is on all three. */
  function world() {
    const origin = temp(); const open = temp(); const work = temp();
    git(origin, "init", "-q", "--bare"); git(open, "init", "-q", "--bare");
    git(work, "init", "-q");
    git(work, "remote", "add", "origin", origin); git(work, "remote", "add", "open", open);
    const commit = (text: string) => {
      writeFileSync(join(work, "code.ts"), text);
      git(work, "add", "-A"); git(work, "commit", "-q", "-m", "work");
      git(work, "push", "-q", "origin", "HEAD:main");
      return git(work, "rev-parse", "HEAD");
    };
    /** What the mirror does, without the stripping: one public commit that names the private commit it was made from. */
    const mirror = (sha: string) => {
      const parent = spawnSync("git", ["rev-parse", "-q", "--verify", "refs/remotes/open/main"], { cwd: work, encoding: "utf8" }).stdout.trim();
      const made = git(work, "commit-tree", `${sha}^{tree}`, ...(parent ? ["-p", parent] : []), "-m", `同步：私人庫 ${sha.slice(0, 9)}（main）`);
      git(work, "push", "-q", "open", `${made}:refs/heads/main`);
      git(work, "fetch", "-q", "open");
    };
    const verify = () => {
      git(work, "fetch", "-q", "origin", "main");
      return spawnSync("bash", [VERIFY, git(work, "rev-parse", "origin/main")], { cwd: work, encoding: "utf8" });
    };
    return { work, commit, mirror, verify };
  }

  it("passes when public main was made from private main", () => {
    const { commit, mirror, verify } = world();
    mirror(commit("one"));
    const result = verify();
    expect(result.status, result.stdout + result.stderr).toBe(0);
  });

  // The mirror leaves out what scripts/public-mirror/removed-paths.json lists; verify.sh must know such a file by its
  // name whatever script the name is in (git prints names outside ASCII quoted and escaped unless told not to).
  it("passes when the only difference is a left-out file whose name is not ASCII", () => {
    const { work, commit, verify } = world();
    mkdirSync(join(work, "docs/research/scan-2026-11-14"), { recursive: true });
    writeFileSync(join(work, "docs/research/scan-2026-11-14/00-總表.md"), "# 總表\n");
    const sha = commit("one");
    git(work, "rm", "-q", "-r", "--cached", "docs/research/scan-2026-11-14");
    const stripped = git(work, "write-tree");
    git(work, "reset", "-q");
    const made = git(work, "commit-tree", stripped, "-m", `同步：私人庫 ${sha.slice(0, 9)}（main）`);
    git(work, "push", "-q", "open", `${made}:refs/heads/main`);
    git(work, "fetch", "-q", "open");
    const result = verify();
    expect(result.status, result.stdout + result.stderr).toBe(0);
  });

  it("stops when private main moved and the mirror did not follow", () => {
    const { commit, mirror, verify } = world();
    mirror(commit("one"));
    commit("two");
    const result = verify();
    expect(result.status).not.toBe(0);
    expect(result.stdout).toContain("expected");
  });

  it("stops when the public copy differs in a code file from the commit it names", () => {
    const { work, commit, mirror, verify } = world();
    const first = commit("one");
    mirror(first);
    const second = commit("two");
    // A public commit that claims to be `second` but carries `first`'s tree.
    const lying = git(work, "commit-tree", `${first}^{tree}`, "-m", `同步：私人庫 ${second.slice(0, 9)}（main）`);
    git(work, "push", "-q", "-f", "open", `${lying}:refs/heads/main`);
    const result = verify();
    expect(result.status).not.toBe(0);
    expect(result.stdout).toContain("DIFFERENCE");
  });

  it("sending a branch to the public repo asks first, and only main may go up while it is behind", () => {
    const push = read("scripts/public-mirror/public-push.sh");
    const gate = push.indexOf('bash "$here/verify.sh" "$(git rev-parse origin/main)"');
    expect(gate, "public-push.sh no longer checks that public main is private main").toBeGreaterThan(-1);
    expect(push.slice(0, gate)).toContain('if [ "$branch" != main ]; then');
    // The check comes before anything is removed, committed or pushed.
    expect(gate).toBeLessThan(push.indexOf("git checkout -q --detach"));
    expect(gate).toBeLessThan(push.indexOf("git push"));
  });

  it("building a deploy asks first", () => {
    const deploy = read("scripts/deploy-vps.sh");
    const build = deploy.slice(deploy.indexOf("\nbuild() {"), deploy.indexOf("\n}\n", deploy.indexOf("\nbuild() {")));
    const gate = build.indexOf("scripts/public-mirror/verify.sh");
    expect(gate, "deploy-vps.sh build no longer checks that public main is private main").toBeGreaterThan(-1);
    expect(gate).toBeLessThan(build.indexOf("\n  upload\n"));
  });

  // A train (main and several PRs merged, with no PR of its own) is one diff for the guard lane, so an exemption one PR states
  // would cover the others. public-push.sh runs here against repositories on disk and a `gh` that lists the open PRs.
  describe("the exemptions a train carries into its public commit", () => {
    const SKIP = "不需要更新說明";
    const DOCS = "文件不需要更新：a.md 仍然成立";
    const RATCHET = "ratchet-override: 同意 https://github.com/x/y/issues/1";

    type Pr = { commit: string; body?: string };
    /** Pushes a train of these PRs (or, without `listed`, a branch nobody has a PR for) and returns the public commit message. */
    function pushed(prs: Pr[], { listed = true, own = "" } = {}) {
      const { work, commit, mirror } = world();
      for (const [key, value] of [["user.name", "t"], ["user.email", "t@t"], ["commit.gpgsign", "false"]]) git(work, "config", key!, value!);
      mkdirSync(join(work, "scripts"));
      writeFileSync(join(work, "scripts/check-md-links.mjs"), "console.log('ok');\n");
      mirror(commit("one"));
      const open = prs.map((pr, i) => {
        git(work, "checkout", "-q", "-B", `pr${i}`, "origin/main");
        writeFileSync(join(work, `pr${i}.ts`), "x\n");
        git(work, "add", "-A"); git(work, "commit", "-q", "-m", pr.commit);
        return { number: i + 1, headRefOid: git(work, "rev-parse", "HEAD"), body: pr.body ?? "" };
      });
      git(work, "checkout", "-q", "-B", "train", "origin/main");
      prs.forEach((_, i) => git(work, "merge", "-q", "--no-ff", "-m", `Merge pr${i}\n\n${i === 0 ? own : ""}`, `pr${i}`));
      const bin = temp();
      writeFileSync(join(bin, "prs.json"), JSON.stringify(listed ? open : []));
      writeFileSync(join(bin, "gh"), `#!/usr/bin/env bash\n[[ "$1 $2" == "pr list" ]] && cat "${join(bin, "prs.json")}" || exit 1\n`);
      chmodSync(join(bin, "gh"), 0o755);
      const run = spawnSync("bash", [join(ROOT, "scripts/public-mirror/public-push.sh"), "train", "train"],
        { cwd: work, encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
      expect(run.status, run.stdout + run.stderr).toBe(0);
      git(work, "fetch", "-q", "open");
      return git(work, "log", "-1", "--format=%B", "open/train");
    }

    it("leaves out what only one PR states, in a commit message or in its description", () => {
      const said = pushed([{ commit: `a\n\n${SKIP}\n${DOCS}` }, { commit: "b" }]);
      expect(said).not.toContain(SKIP);
      expect(said).not.toContain("文件不需要更新");
      expect(pushed([{ commit: "a", body: SKIP }, { commit: "b" }])).not.toContain(SKIP);
    });
    it("carries them when every PR states them, in either place", () => {
      const said = pushed([{ commit: `a\n\n${SKIP}\n${DOCS}` }, { commit: "b", body: `${SKIP}\n${DOCS}` }]);
      expect(said.split("\n")).toEqual(expect.arrayContaining([SKIP, DOCS]));
    });
    it("does not take a mention, or the template's comment, as stating it", () => {
      expect(pushed([{ commit: "a", body: `<!--\n${SKIP}\n-->` }, { commit: `b：提到「${SKIP}」` }])).not.toContain(`\n${SKIP}`);
    });
    it("keeps what the train's own merge commit states, and ratchet-override from any commit", () => {
      const said = pushed([{ commit: `a\n\n${RATCHET}` }, { commit: "b" }], { own: DOCS });
      expect(said.split("\n")).toEqual(expect.arrayContaining([RATCHET, DOCS]));
    });
    it("reads the commit messages of a branch with no PR", () => {
      expect(pushed([{ commit: `a\n\n${SKIP}\n${DOCS}` }], { listed: false }).split("\n")).toEqual(expect.arrayContaining([SKIP, DOCS]));
    });
  });
});
