// @vitest-environment node
// scripts/prOpenGate.mjs is the PreToolUse hook that runs the guard lane before an agent opens a PR for review.
// The lane itself is replaced by a stub here (it takes minutes); what is tested is which commands it stops, which
// PR text it judges, the skip line, the commit-first rule, the pass memory, and that the hook is wired at all.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bodyFromArgs, reviewRequest, run, skipReason, UNRESOLVED } from "../../../../../scripts/prOpenGate.mjs";

const REPO = join(__dirname, "../../../../..");
const hook = (command: string, cwd?: string) => JSON.stringify({ tool_name: "Bash", tool_input: { command }, ...(cwd ? { cwd } : {}) });

/** A throwaway git repository with one commit, so the commit-first rule and the pass memory have something real. */
function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), "pr-open-gate-"));
  const g = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" });
  g("init", "-q");
  g("config", "user.email", "t@example.invalid");
  g("config", "user.name", "t");
  writeFileSync(join(dir, "a.txt"), "a\n");
  g("add", "a.txt");
  g("commit", "-qm", "a");
  return dir;
}

describe("which commands ask for review", () => {
  it("stops gh pr create and gh pr ready, also after cd … &&", () => {
    expect(reviewRequest("gh pr create --base main --title x --body-file b.md")).toMatchObject({ verb: "create" });
    expect(reviewRequest("cd ../wt && gh pr create -t x -F b.md")).toMatchObject({ verb: "create" });
    expect(reviewRequest("gh pr ready 2501")).toMatchObject({ verb: "ready" });
  });
  it("lets drafts, undo and everything else through", () => {
    for (const c of ["gh pr create --draft -t x", "gh pr create -d -t x", "gh pr ready --undo 12", "gh pr view 12", "gh pr list", "git commit -m 'gh pr create'x", "echo hi"]) {
      expect(reviewRequest(c), c).toBeNull();
    }
  });
});

describe("the PR text it judges", () => {
  it("reads --body-file / -F relative to the command's directory, and --body / -b inline", () => {
    const dir = mkdtempSync(join(tmpdir(), "pr-body-"));
    writeFileSync(join(dir, "b.md"), "## 驗收卡\n");
    expect(bodyFromArgs(" --body-file b.md -t x", { cwd: dir })).toBe("## 驗收卡\n");
    expect(bodyFromArgs(` -F "${join(dir, "b.md")}"`, { cwd: "/" })).toBe("## 驗收卡\n");
    expect(bodyFromArgs(' --body "一行\\"引號\\"" -t x')).toBe('一行"引號"');
    expect(bodyFromArgs(" -b 'x y'")).toBe("x y");
    expect(bodyFromArgs(" -t x")).toBeNull();
  });
  it("reads the heredoc agents usually write: --body \"$(cat <<'EOF' … EOF)\", and --body-file - <<EOF", () => {
    const viaCat = "gh pr create --base main -t \"x\" --body \"$(cat <<'EOF'\n## 驗收卡\n說 --draft 跟 && 都只是字\nEOF\n)\"";
    const request = reviewRequest(viaCat);
    expect(request).toMatchObject({ verb: "create" }); // "--draft" and "&&" in the text are not a flag and a second command
    expect(bodyFromArgs(request!.args)).toBe("## 驗收卡\n說 --draft 跟 && 都只是字");
    const oneLine = reviewRequest('gh pr create -t x --body "寫了 --draft 和 && 兩個字"');
    expect(oneLine).toMatchObject({ verb: "create" });
    expect(bodyFromArgs(oneLine!.args)).toBe("寫了 --draft 和 && 兩個字");
    const viaStdin = "gh pr create -t x --body-file - <<EOF\nhello\nEOF";
    expect(bodyFromArgs(reviewRequest(viaStdin)!.args)).toBe("hello");
  });
  it("a body built by another command cannot be read before it runs", () => {
    expect(bodyFromArgs(' --body "$(make-body)"')).toBe(UNRESOLVED);
    expect(bodyFromArgs(" -b `make-body`")).toBe(UNRESOLVED);
  });
  it("a skip needs a reason", () => {
    expect(skipReason("前言\n守門略過：這台缺後端依賴\n")).toBe("這台缺後端依賴");
    expect(skipReason("守門略過：")).toBeNull();
    expect(skipReason("沒有")).toBeNull();
  });
});

describe("the hook", () => {
  const passingLane = () => ({ ok: true, output: "guard lane passed\n" });
  const failingLane = () => ({ ok: false, output: "== x\n-- docs covered by changes: FAILED (1s)\nguard lane FAILED: docs covered by changes\n" });

  it("does nothing for commands that do not ask for review, and for other tools", () => {
    let ran = 0;
    const lane = () => { ran++; return passingLane(); };
    expect(run(hook("gh pr view 1"), { runLane: lane }).code).toBe(0);
    expect(run(JSON.stringify({ tool_name: "Write", tool_input: {} }), { runLane: lane }).code).toBe(0);
    expect(run("not json", { runLane: lane }).code).toBe(0);
    expect(ran).toBe(0);
  });

  it("stops a PR while something is uncommitted, before running the lane", () => {
    const dir = repo();
    writeFileSync(join(dir, "a.txt"), "changed\n");
    let ran = 0;
    const out = run(hook("gh pr create -t x -b y", dir), { runLane: () => { ran++; return passingLane(); } });
    expect(out.code).toBe(2);
    expect(out.stderr).toContain("commit");
    expect(ran).toBe(0);
  });

  it("stops a PR the lane fails, naming the step, and lets it through once the lane passes", () => {
    const dir = repo();
    const failed = run(hook("gh pr create -t x -b y", dir), { runLane: failingLane });
    expect(failed.code).toBe(2);
    expect(failed.stderr).toContain("docs covered by changes");
    expect(run(hook("gh pr create -t x -b y", dir), { runLane: passingLane }).code).toBe(0);
  });

  it("remembers a pass for the same commit and text, not for different text", () => {
    const dir = repo();
    let ran = 0;
    const lane = () => { ran++; return passingLane(); };
    run(hook("gh pr create -t x -b same", dir), { runLane: lane });
    run(hook("gh pr create -t x -b same", dir), { runLane: lane });
    expect(ran).toBe(1);
    run(hook("gh pr create -t x -b other", dir), { runLane: lane });
    expect(ran).toBe(2);
  });

  it("a 守門略過 line opens the PR without the lane", () => {
    const dir = repo();
    let ran = 0;
    const out = run(hook("gh pr create -t x -b '守門略過：缺依賴'", dir), { runLane: () => { ran++; return failingLane(); } });
    expect(out.code).toBe(0);
    expect(ran).toBe(0);
  });

  it("stops a PR whose text it cannot read, saying to use --body-file", () => {
    const dir = repo();
    const out = run(hook('gh pr create -t x --body "$(make-body)"', dir), { runLane: passingLane });
    expect(out.code).toBe(2);
    expect(out.stderr).toContain("--body-file");
  });
  it("a 守門略過 line inside a heredoc body is honoured", () => {
    const dir = repo();
    let ran = 0;
    const out = run(hook("gh pr create -t x --body \"$(cat <<'EOF'\n守門略過：缺依賴\nEOF\n)\"", dir), { runLane: () => { ran++; return failingLane(); } });
    expect(out.code).toBe(0);
    expect(ran).toBe(0);
  });
  it("passes the PR text to the lane", () => {
    const dir = repo();
    let seen: string | null = null;
    run(hook("gh pr create -t x -b '## 驗收卡'", dir), { runLane: (_cwd: string, body: string | null) => { seen = body; return passingLane(); } });
    expect(seen).toBe("## 驗收卡");
  });
});

describe("a script started as a hook really runs", () => {
  // `import.meta.url === \`file://${process.argv[1]}\`` is false when the path has characters the URL percent-encodes
  // (the owner's checkout is under ~/桌面/), so the script's main block never ran there: the edit hook let everything
  // through on that laptop. Scripts compare paths instead (fileURLToPath(import.meta.url) === resolve(process.argv[1])).
  // The list once passed "packages/*/scripts", a pathspec that names the directories but none of the files in them, so
  // packages/backend/scripts/drillInvariants.ts kept the pattern and the restore drill ran empty (deploy-log 2026-12-14).
  it("no script decides it is the main module by comparing a file:// string", () => {
    const listed = execFileSync("git", ["ls-files", "scripts", ":(glob)packages/*/scripts/**", ":(glob)packages/*/src/**"], { cwd: REPO, encoding: "utf8" }).split("\n");
    const self = "packages/frontend/src/test/guards/prOpenGate.guard.test.ts";
    expect(listed).toContain("packages/backend/scripts/drillInvariants.ts");
    const offenders = listed.filter((f) => /\.(m?js|ts)$/.test(f) && f !== self)
      .filter((f) => /`file:\/\/\$\{process\.argv\[1\]\}`/.test(readFileSync(join(REPO, f), "utf8")));
    expect(offenders).toEqual([]);
  });
  it("the gate stops a review request in a checkout whose path is not ASCII", () => {
    const dir = mkdtempSync(join(tmpdir(), "守門-"));
    execFileSync("git", ["init", "-q"], { cwd: dir });
    writeFileSync(join(dir, "a.txt"), "a\n");
    execFileSync("git", ["add", "a.txt"], { cwd: dir });
    execFileSync("git", ["-c", "user.email=t@example.invalid", "-c", "user.name=t", "commit", "-qm", "a"], { cwd: dir });
    writeFileSync(join(dir, "a.txt"), "changed\n");
    let code = 0;
    try {
      execFileSync("node", [join(REPO, "scripts/prOpenGate.mjs")], { cwd: dir, input: hook("gh pr create -t x -b y", dir), stdio: "pipe" });
    } catch (err) { code = (err as { status: number }).status; }
    expect(code).toBe(2);
  });
});

describe("wiring", () => {
  it(".claude/settings.json runs it before every Bash call, with a time limit longer than the lane", () => {
    const settings = JSON.parse(readFileSync(join(REPO, ".claude/settings.json"), "utf8"));
    const entries = (settings.hooks?.PreToolUse ?? []).filter((e: { matcher?: string }) => e.matcher === "Bash");
    const commands = entries.flatMap((e: { hooks: { command: string; timeout?: number }[] }) => e.hooks);
    const gate = commands.find((h: { command: string }) => h.command.includes("scripts/prOpenGate.mjs"));
    expect(gate).toBeTruthy();
    expect(gate.timeout).toBeGreaterThanOrEqual(900);
  });
});
