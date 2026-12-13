// GitHub backup error-surfacing guard ([[restore-state]] data-safety).
//
// The remote GitHub backup is enqueued in the transactional outbox (migration
// 046) and performed by the retrying reconciler. For a failed backup to be
// SURFACED (retried, then dead-lettered with `last_error`) rather than silently
// lost, pushNoteToBackup MUST THROW on a genuine API failure — the outbox only
// catches throws to bump attempts. This file pins three properties so a future
// "don't let backup break anything" tweak can't silently reopen the hole that
// the fire-and-forget `.catch(() => null)` chain used to be:
//
//   1. a real API failure THROWS (so the outbox retries / dead-letters it);
//   2. "no remote configured" returns null (benign skip, treated as success);
//   3. a successful push returns the commit URL (the backup round-trips).
//
// No network, no DB — the Octokit client is injected via the test seam.

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { pushNoteToBackup } from "../services/githubBackup.js";
import { gitBlobSha } from "../utils.js";
import type { CreateOrUpdateFilesClient } from "../modules/website/publishing/types.js";

const ENV_KEYS = [
  "GITHUB_BACKUP_TOKEN", "GITHUB_TOKEN", "GITHUB_BACKUP_REPO",
  "GITHUB_BACKUP_BRANCH", "GITHUB_BACKUP_PATH_PREFIX",
] as const;
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const k of ENV_KEYS) { saved[k] = process.env[k]; delete process.env[k]; }
});
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

/** A client whose repository holds no file yet (getContent answers 404, as GitHub does), unless `held` names the file's text. */
function client(impl: CreateOrUpdateFilesClient["createOrUpdateFiles"], held: Record<string, string> = {}): CreateOrUpdateFilesClient {
  return {
    createOrUpdateFiles: impl,
    rest: { repos: { getContent: async ({ path }) => {
      if (!(path in held)) throw Object.assign(new Error("Not Found"), { status: 404 });
      return { data: { type: "file", sha: gitBlobSha(held[path]!) } };
    } } },
  };
}

describe("pushNoteToBackup — failures are surfaced, not swallowed", () => {
  it("THROWS when the GitHub API call fails (so the outbox retries/dead-letters it)", async () => {
    process.env.GITHUB_BACKUP_TOKEN = "tok";
    process.env.GITHUB_BACKUP_REPO = "owner/repo";
    const boom = client(async () => { throw new Error("403 rate limited"); });
    await expect(pushNoteToBackup("my-note", "# hi", "NODE_UPDATED", boom))
      .rejects.toThrow(/github backup push failed/);
    // and the original cause is preserved for `last_error` surfacing
    await expect(pushNoteToBackup("my-note", "# hi", "NODE_UPDATED", boom))
      .rejects.toThrow(/403 rate limited/);
  });

  it("returns null (benign skip) when no remote is configured — never throws", async () => {
    // token + repo both unset → nothing to do; must NOT throw (would dead-letter
    // every save on an instance that never configured a backup repo).
    const neverCalled = client(async () => { throw new Error("should not be called"); });
    await expect(pushNoteToBackup("my-note", "# hi", "NODE_UPDATED", neverCalled))
      .resolves.toBeNull();
  });

  it("returns null on a malformed GITHUB_BACKUP_REPO (not 'owner/repo')", async () => {
    process.env.GITHUB_BACKUP_TOKEN = "tok";
    process.env.GITHUB_BACKUP_REPO = "no-slash";
    const neverCalled = client(async () => { throw new Error("should not be called"); });
    await expect(pushNoteToBackup("my-note", "# hi", "NODE_UPDATED", neverCalled))
      .resolves.toBeNull();
  });

  it("round-trips: a successful push returns the commit URL + path", async () => {
    process.env.GITHUB_BACKUP_TOKEN = "tok";
    process.env.GITHUB_BACKUP_REPO = "owner/repo";
    let captured: { owner: string; repo: string; branch: string; files: Record<string, string | Buffer> } | null = null;
    const ok = client(async (args) => {
      captured = {
        owner: args.owner, repo: args.repo, branch: args.branch,
        files: args.changes[0].files,
      };
      return { data: { commit: { sha: "abc123" } } };
    });
    const res = await pushNoteToBackup("my-note", "# hello", "NODE_CREATED", ok);
    expect(res).not.toBeNull();
    expect(res!.url).toBe("https://github.com/owner/repo/commit/abc123");
    expect(res!.branch).toBe("main");
    expect(res!.filePath).toBe("notes/my-note.md");
    // the content actually round-trips to the API call
    expect(captured!.files["notes/my-note.md"]).toBe("# hello");
    expect(captured!.owner).toBe("owner");
    expect(captured!.repo).toBe("repo");
  });

  it("sanitises a path-traversal slug before it reaches the repo path", async () => {
    process.env.GITHUB_BACKUP_TOKEN = "tok";
    process.env.GITHUB_BACKUP_REPO = "owner/repo";
    let path = "";
    const ok = client(async (args) => {
      path = Object.keys(args.changes[0].files)[0];
      return { data: { commit: { sha: "deadbeef" } } };
    });
    await pushNoteToBackup("../../etc/passwd", "x", "NODE_UPDATED", ok);
    expect(path).toBe("notes/______etc_passwd.md");
    expect(path).not.toContain("..");
  });

  it("keeps letters of any script and one space-id folder; anything else is flattened", async () => {
    process.env.GITHUB_BACKUP_TOKEN = "tok";
    process.env.GITHUB_BACKUP_REPO = "owner/repo";
    const paths: string[] = [];
    const ok = client(async (args) => {
      paths.push(Object.keys(args.changes[0].files)[0]);
      return { data: { commit: { sha: "deadbeef" } } };
    });
    const space = "0b5f4e3c-1d2a-4b6c-8e9f-a1b2c3d4e5f6";
    await pushNoteToBackup("論文筆記.md", "x", "NODE_UPDATED", ok);
    await pushNoteToBackup("論文筆記-2.md", "x", "NODE_UPDATED", ok);
    await pushNoteToBackup(`${space}/日記.md`, "x", "NODE_UPDATED", ok);
    await pushNoteToBackup("a/b/c.md", "x", "NODE_UPDATED", ok);
    expect(paths).toEqual(["notes/論文筆記.md", "notes/論文筆記-2.md", `notes/${space}/日記.md`, "notes/a_b_c.md"]);
  });
});

// Every one of the owner's nodes queues the push of every save it holds, its own and the ones it took from another node (services/receivedDerivation.ts); the
// node on duty sends them, and rows a node held while off duty go out once it is on duty (services/outbox.ts `onDutyOnly`). The plugin makes a commit for every
// call, even of a file that is already there as it is: so a text the repository already holds is not committed again (one commit per change, not per node).
describe("pushNoteToBackup — a text the repository already holds is not committed again", () => {
  beforeEach(() => { process.env.GITHUB_BACKUP_TOKEN = "tok"; process.env.GITHUB_BACKUP_REPO = "owner/repo"; });

  it("the same text: no commit; another text, or no file yet: one commit", async () => {
    const commits: string[] = [];
    const commit: CreateOrUpdateFilesClient["createOrUpdateFiles"] = async (args) => {
      commits.push(String(args.changes[0].files["notes/my-note.md"]));
      return { data: { commit: { sha: "abc123" } } };
    };
    const held = { "notes/my-note.md": "# 同一份內文\n" };
    await pushNoteToBackup("my-note", "# 同一份內文\n", "RECEIVED: my note", client(commit, held));
    expect(commits).toEqual([]);
    await pushNoteToBackup("my-note", "# 改過的內文\n", "NODE_UPDATED", client(commit, held));
    await pushNoteToBackup("my-note", "# 同一份內文\n", "NODE_CREATED", client(commit));
    expect(commits).toEqual(["# 改過的內文\n", "# 同一份內文\n"]);
  });

  it("a file over 1 MB: asked for as an object (GitHub's default answer refuses it, 403 too_large); a too_large answer still commits, never a dead backup", async () => {
    const big = `# 很長的筆記\n${"字".repeat(400_000)}\n`; // over 1 MB in UTF-8
    const commits: number[] = [];
    const commit: CreateOrUpdateFilesClient["createOrUpdateFiles"] = async () => { commits.push(1); return { data: { commit: { sha: "abc123" } } }; };
    // GitHub as documented: files of 1–100 MB come back only in the raw or object form; the default form answers 403 too_large
    const asGithub = (held: string | null): CreateOrUpdateFilesClient => ({
      createOrUpdateFiles: commit,
      rest: { repos: { getContent: async (args) => {
        if ((args as { mediaType?: { format?: string } }).mediaType?.format !== "object") throw Object.assign(new Error("too_large"), { status: 403, response: { data: { errors: [{ code: "too_large" }] } } });
        if (held === null) throw Object.assign(new Error("Not Found"), { status: 404 });
        return { data: { type: "file", sha: gitBlobSha(held) } };
      } } },
    });
    await pushNoteToBackup("big", big, "NODE_UPDATED", asGithub(big));
    expect(commits).toHaveLength(0);
    await pushNoteToBackup("big", `${big}改`, "NODE_UPDATED", asGithub(big));
    expect(commits).toHaveLength(1);
    // a GitHub that still answers too_large: not known, so it commits as before this check existed
    const tooLarge: CreateOrUpdateFilesClient = {
      createOrUpdateFiles: commit,
      rest: { repos: { getContent: async () => { throw Object.assign(new Error("This API returns blobs up to 1 MB in size"), { status: 403, response: { data: { errors: [{ code: "too_large" }] } } }); } } },
    };
    await pushNoteToBackup("big", big, "NODE_UPDATED", tooLarge);
    expect(commits).toHaveLength(2);
  });

  it("a failure to read what the repository holds (not a missing file) throws, so the outbox tries again", async () => {
    const failing: CreateOrUpdateFilesClient = {
      createOrUpdateFiles: async () => { throw new Error("should not be called"); },
      rest: { repos: { getContent: async () => { throw Object.assign(new Error("502 Bad Gateway"), { status: 502 }); } } },
    };
    await expect(pushNoteToBackup("my-note", "# hi", "NODE_UPDATED", failing)).rejects.toThrow(/github backup push failed.*502/);
  });
});
