// scripts/changelog.sh writes the release notes `gh release create` takes, so the first release (no earlier tag, the whole history)
// has to fit GitHub's limit and still name the migrations. Runs the real script on a repository made on disk.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const SCRIPT = join(__dirname, "../../../../scripts/changelog.sh");
const GITHUB_RELEASE_BODY_LIMIT = 125_000;

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

/** `count` squash-merged PRs on main, oldest first; the first one adds a migration. */
function repo(count: number): string {
  const root = mkdtempSync(join(tmpdir(), "changelog-"));
  dirs.push(root);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: root });
  const data = (text: string) => `data ${Buffer.byteLength(text)}\n${text}\n`;
  let stream = "";
  for (let n = 1; n <= count; n++) {
    stream += `commit refs/heads/main\ncommitter t <t@example.invalid> ${1_700_000_000 + n} +0000\n`;
    stream += data(`feat: ${"a change somebody can read about ".repeat(3)}(#${n})`);
    if (n === 1) stream += `M 100644 inline packages/backend/db/migrations/001_first.sql\n${data("SELECT 1;")}`;
  }
  execFileSync("git", ["fast-import", "--quiet"], { cwd: root, input: stream });
  return root;
}

const notes = (root: string) => execFileSync("bash", [SCRIPT, "v0.1.0"], { cwd: root, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });

describe("changelog.sh with no earlier tag (the first release)", () => {
  it("fits in a GitHub release, and says how many PRs it left out", () => {
    const out = notes(repo(1500));
    expect(out.length).toBeLessThan(GITHUB_RELEASE_BODY_LIMIT);
    expect(out).toContain("(#1500)"); // the newest are the ones listed
    expect(out).toContain("另外 1300 個 PR");
  });

  it("lists the migrations", () => {
    expect(notes(repo(2))).toContain("- `001_first.sql`");
  });
});
