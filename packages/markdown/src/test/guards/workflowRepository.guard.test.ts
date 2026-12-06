// Guard: a workflow tells the private repo from the public one by the repository's number (`github.repository_id`), never by
// its name. A rename keeps the number and changes the name, and the public repo is about to become the main one and the private
// one renamed (issue #2425): a condition on the name would silently skip every heavy job, or run the mirror job in the wrong repo.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "../../../../..");
const WORKFLOWS = join(ROOT, ".github/workflows");
/** oandy-rgb/Onden-open and oandy-rgb/Onden (issue #2425; `gh api repos/<owner>/<name> --jq .id`). */
const PUBLIC_REPO_ID = "1458528879";
const PRIVATE_REPO_ID = "1250349735";

/** Lines that compare `github.repository` (the name) with something: `==`/`!=` on either side, or startsWith/contains on it. */
function nameComparisons(text: string): string[] {
  const name = /github\.repository(?![_\w])/;
  return text.split("\n").filter((line) => {
    if (!name.test(line)) return false;
    return /github\.repository(?![_\w])\s*[!=]=|[!=]=\s*github\.repository(?![_\w])|\(\s*github\.repository(?![_\w])\s*,/.test(line);
  });
}

const workflows = readdirSync(WORKFLOWS).filter((f) => /\.ya?ml$/.test(f)).map((f) => ({ file: f, text: readFileSync(join(WORKFLOWS, f), "utf8") }));

describe("workflows pick the repository by its number, not its name", () => {
  it("no workflow compares github.repository with a name", () => {
    const found = workflows.flatMap(({ file, text }) => nameComparisons(text).map((line) => `${file}: ${line.trim()}`));
    expect(found, "use github.repository_id == '<number>' (gh api repos/<owner>/<name> --jq .id)").toEqual([]);
  });

  it("turns red when one name comparison is put back (negative control)", () => {
    const ci = workflows.find((w) => w.file === "ci.yml")!.text;
    const putBack = ci.replace(`github.repository_id == '${PUBLIC_REPO_ID}'`, "github.repository == 'oandy-rgb/Onden-open'");
    expect(putBack).not.toBe(ci);
    expect(nameComparisons(putBack)).toHaveLength(1);
    expect(nameComparisons("if: 'oandy-rgb/Onden' != github.repository")).toHaveLength(1);
    expect(nameComparisons("if: startsWith(github.repository, 'oandy-rgb/')")).toHaveLength(1);
    // Using the name in a URL or a label is fine: it is not a decision.
    expect(nameComparisons("echo ${{ github.server_url }}/${{ github.repository }}/actions/runs/1")).toEqual([]);
  });

  it("the public repo's heavy jobs and the private repo's mirror job still have their condition", () => {
    const text = (f: string) => workflows.find((w) => w.file === f)!.text;
    expect(text("ci.yml")).toContain(`github.repository_id == '${PUBLIC_REPO_ID}'`);
    expect(text("scheduled.yml")).toContain(`github.repository_id == '${PUBLIC_REPO_ID}'`);
    expect(text("public-mirror.yml")).toContain(`github.repository_id == '${PRIVATE_REPO_ID}'`);
  });
});
