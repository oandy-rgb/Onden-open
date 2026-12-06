// Guard: the three checks before anything is public (scripts/publishCheck.mjs) — the PR's 驗收卡, what the branch would make
// public, and commit messages with an address or a key — run in the guard lane, and public-push.sh calls the same file instead
// of keeping its own copy (issue #2425: they must outlive public-push.sh). Each check has a case that must turn red.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { carriedLines, exposureProblems, lookedAtReason, messageProblems, MAX_NEW_FILE_BYTES } from "../../../../../scripts/publishCheck.mjs";

const ROOT = join(__dirname, "../../../../..");
const CHECK = join(ROOT, "scripts/publishCheck.mjs");
const read = (file: string) => readFileSync(join(ROOT, file), "utf8");
// Built at run time so this file holds no token-shaped text itself.
const FAKE_GITHUB_TOKEN = `ghp_${"Q7wX".repeat(9)}`;
const FAKE_IP = ["203", "0", "113", "9"].join(".");

const card = [
  "## 驗收卡",
  "**改了什麼**：一句話",
  "**怎麼試**：1. 打開",
  "**證據**：綠的那一輪",
  "**測了什麼**：守門",
  "**沒測到什麼**：無",
].join("\n");

describe("what a branch would make public", () => {
  it("stops a new media, archive, database or key file, and a new file over 1 MiB", () => {
    expect(exposureProblems([{ path: "docs/shot.png", bytes: 10 }], [])).toHaveLength(1);
    expect(exposureProblems([{ path: "backup.sqlite", bytes: 10 }], [])).toHaveLength(1);
    expect(exposureProblems([{ path: "deploy.pem", bytes: 10 }], [])).toHaveLength(1);
    expect(exposureProblems([{ path: "data.json", bytes: MAX_NEW_FILE_BYTES + 1 }], [])).toHaveLength(1);
    expect(exposureProblems([{ path: "src/a.ts", bytes: MAX_NEW_FILE_BYTES }], [])).toEqual([]);
  });

  it("stops added text that looks like a key, but not the alphabet-style fakes tests use", () => {
    expect(exposureProblems([], [{ path: "a.ts", text: `const t = "${FAKE_GITHUB_TOKEN}";` }])).toHaveLength(1);
    expect(exposureProblems([], [{ path: "a.ts", text: `-----BEGIN OPENSSH ${"PRIVATE"} KEY-----` }])).toHaveLength(1);
    expect(exposureProblems([], [{ path: "a.ts", text: "const t = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789';" }])).toEqual([]);
  });

  it("reads the written look-first line from the PR description or a commit message", () => {
    expect(lookedAtReason(["## 驗收卡\n公開前已看過：新的說明圖片，沒有個人資料"])).toBe("新的說明圖片，沒有個人資料");
    expect(lookedAtReason(["公開前已看過：", "nothing"])).toBeNull();
  });
});

describe("commit messages", () => {
  it("stops a line with an address or a key; an ordinary message passes", () => {
    expect(messageProblems(`fix: deploy to ${FAKE_IP}`)).toHaveLength(1);
    expect(messageProblems(`token ${FAKE_GITHUB_TOKEN}`)).toHaveLength(1);
    expect(messageProblems("修正：側欄收合\n\nCo-Authored-By: Claude <noreply@anthropic.com>")).toEqual([]);
  });

  it("only the lines public-push.sh carries into the public commit are checked; the rest of a private message never goes public", () => {
    const message = `fix: 伺服器只綁 127.0.0.1\n\n部署到 ${FAKE_IP}\nratchet-override: 放寬 https://x/1\n文件不需要更新：a.md…仍然成立\n公開前已看過：說明圖`;
    expect(carriedLines(message)).toEqual(["ratchet-override: 放寬 https://x/1", "文件不需要更新：a.md…仍然成立", "公開前已看過：說明圖"]);
    expect(messageProblems(carriedLines(message).join("\n"))).toEqual([]);
    expect(messageProblems(carriedLines(`公開前已看過：圖在 ${FAKE_IP} 上截的`).join("\n"))).toHaveLength(1);
  });
});

describe("the guard lane step, on a small repository", () => {
  const dirs: string[] = [];
  afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf8" }).trim();

  /** A repo whose origin/main is one commit, and a branch on it. */
  function repo() {
    const dir = mkdtempSync(join(tmpdir(), "publish-")); dirs.push(dir);
    git(dir, "init", "-q");
    writeFileSync(join(dir, "a.ts"), "export const a = 1;\n");
    git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "base");
    git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
    const commit = (file: string, content: string | Buffer, message = "work") => {
      writeFileSync(join(dir, file), content);
      git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", message);
    };
    const run = (env: Record<string, string> = {}) => {
      const r = spawnSync("node", [CHECK, "guard"], { cwd: dir, encoding: "utf8", env: { PATH: process.env.PATH, ...env } });
      return { status: r.status, out: r.stdout + r.stderr };
    };
    return { dir, commit, run };
  }

  it("passes an ordinary branch with no PR, and says the card was not read", () => {
    const { commit, run } = repo();
    commit("b.ts", "export const b = 2;\n");
    const r = run();
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("略過  驗收卡");
  });

  it("stops a branch that adds an image, until the PR says it was looked at", () => {
    const { commit, run } = repo();
    commit("shot.png", Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const r = run();
    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain("shot.png");
    expect(run({ PR_BODY: "公開前已看過：說明用的截圖" }).status).toBe(0);
  });

  it("stops added text that looks like a key", () => {
    const { commit, run } = repo();
    commit("c.ts", `export const t = "${FAKE_GITHUB_TOKEN}";\n`);
    expect(run().status).toBe(1);
  });

  it("stops an address in a line that would be carried into the public commit, from a commit message or the PR", () => {
    const { commit, run } = repo();
    commit("b.ts", "export const b = 2;\n", `fix\n\n文件不需要更新：部署在 ${FAKE_IP} 的說明仍然成立`);
    const r = run();
    expect(r.status, r.out).toBe(1);
    expect(r.out).toContain("提交訊息");
    const clean = repo();
    clean.commit("b.ts", "export const b = 2;\n");
    expect(clean.run({ PR_BODY: `ratchet-override: 在 ${FAKE_IP} 量的` }).status).toBe(1);
  });

  it("passes an address in the rest of a commit message, which stays in the private repository", () => {
    const { commit, run } = repo();
    commit("b.ts", "export const b = 2;\n", "伺服器只綁 127.0.0.1");
    const r = run();
    expect(r.status, r.out).toBe(0);
    const other = repo();
    other.commit("b.ts", "export const b = 2;\n", `deploy to ${FAKE_IP}`);
    expect(other.run().status).toBe(0);
  });

  it("does not stop images the mirror leaves out (removed-paths.json: images under docs/), but does stop one elsewhere", () => {
    const docs = repo();
    mkdirSync(join(docs.dir, "docs/pr-assets"), { recursive: true });
    docs.commit("docs/pr-assets/after.png", Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const r = docs.run();
    expect(r.status, r.out).toBe(0);
    const pkg = repo();
    mkdirSync(join(pkg.dir, "packages/x"), { recursive: true });
    pkg.commit("packages/x/after.png", Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const p = pkg.run();
    expect(p.status, p.out).toBe(1);
    expect(p.out).toContain("packages/x/after.png");
  });

  it("public-push.sh's form (staged tree against a base) stops a staged image and passes a staged code file", () => {
    const { dir } = repo();
    const added = () => spawnSync("node", [CHECK, "added", "origin/main", "--cached"], { cwd: dir, encoding: "utf8" }).status;
    writeFileSync(join(dir, "b.ts"), "export const b = 2;\n"); git(dir, "add", "-A");
    expect(added()).toBe(0);
    writeFileSync(join(dir, "shot.png"), Buffer.from([0x89, 0x50])); git(dir, "add", "-A");
    expect(added()).toBe(1);
  });

  it("on a PR, stops a missing or incomplete 驗收卡 and passes a complete one", () => {
    const { commit, run } = repo();
    commit("b.ts", "export const b = 2;\n");
    const at = "2026-12-06T00:00:00Z";
    expect(run({ PR_CREATED_AT: at, PR_BODY: "## 做了什麼\n…" }).status).toBe(1);
    expect(run({ PR_CREATED_AT: at, PR_BODY: card.replace("**測了什麼**：守門", "**測了什麼**：") }).status).toBe(1);
    expect(run({ PR_CREATED_AT: at, PR_BODY: card }).status).toBe(0);
  });
});

describe("one copy of the checks", () => {
  it("the guard lane runs them", () => {
    expect(read("scripts/guard-lane.sh")).toContain("node scripts/publishCheck.mjs guard");
  });

  it("public-push.sh calls the same file and keeps no pattern of its own", () => {
    const push = read("scripts/public-mirror/public-push.sh");
    expect(push).toContain('publishCheck.mjs" added "$parent" --cached');
    expect(push).toContain('publishCheck.mjs" messages');
    expect(push).not.toMatch(/ghp_|PRIVATE KEY|\*\.png\|/);
  });

  it("the PR CI hands the guard lane the PR's creation time, which is what turns the card check on", () => {
    expect(read(".github/workflows/ci.yml")).toContain("PR_CREATED_AT: ${{ github.event.pull_request.created_at }}");
  });
});
