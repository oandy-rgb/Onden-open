// A file the static host will not take must not hold the rest of the site back:
// a takedown goes out through the same push, so a refused big PDF or recording
// would leave the taken-down note public on that host. The host here is a fake
// GitHub behind fetch that, like the real one, refuses a blob over
// about 40 MiB (its documented 100 MB is for `git push`).
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { mkdirSync, writeFileSync, truncateSync, rmSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { q, pool } from "../db.js";
import { performPagesPush } from "../modules/website/publishing/pagesPush.js";
import { MEDIA_DIR } from "../services/mediaStore.js";
import { recordTakedowns } from "../modules/website/publishing/takenDown.js";
import { recordSnapshotMedia } from "../services/snapshotMedia.js";
import { gitBlobSha } from "../utils.js";
import { makeSpace, putInSpace } from "./helpers/spaceFixtures.js";
import { startFakeRenderer } from "./helpers/fakeRenderer.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { seedQ } from "./helpers/seedQ.js";

registerShippedModules();

const DB = process.env.DATABASE_URL ?? "";
const isTestDb = /onden_test(\?|$)/.test(DB) || /_test\b/.test(DB);
const WS = "00000000-0000-0000-0000-0000000c0b16";
const HOST_LIMIT = 40 * 1024 * 1024;
const BIG = 60 * 1024 * 1024;
const PDF = `b16f${"a".repeat(28)}.pdf`;
const RECORDING = `b16f${"b".repeat(28)}.mp3`;

const MARKDOWN = `[handout](/api/media/${PDF})\n\n![slides](/api/media/${PDF})\n\n![lecture](/api/media/${RECORDING})`;

/** The home page's media as the frontend renders it (MarkdownRenderer, MediaPlayer); the fake renderer's plain md2html
 *  drops media addresses, so this page is served in its place. */
const HOME = `<!DOCTYPE html><html lang="en"><head><meta property="og:image" content="/api/media/${PDF}"/></head><body><main>`
  + `<p><a href="/api/media/${PDF}">handout</a> <a href="/api/media/${PDF}#page=3">page three</a></p>`
  + `<p><img src="/api/media/${PDF}" alt="slides" class="md-image"/></p>`
  + `<p><span class="md-media-wrap"><audio class="md-audio" src="/api/media/${RECORDING}" controls="" preload="metadata"></audio>`
  + `<button type="button" class="md-audio-speed" data-audio-speed="" hidden="">1×</button></span></p></main></body></html>`;

/** The GitHub calls a push makes, holding the branch in memory. */
function fakeGitHub(limit = HOST_LIMIT) {
  const blobs = new Map<string, Buffer>();
  let tree: Array<{ path: string; sha: string }> = [];
  let branch: typeof tree | null = null;
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const real = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith("/site/home/")) return new Response(HOME, { headers: { "content-type": "text/html" } });
    if (!url.startsWith("https://api.github.com/")) return real(input, init);
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (url.includes("/git/blobs")) {
      const content = Buffer.from(body.content as string, "base64");
      if (content.length > limit) return reply(422, { message: "input too large" });
      const sha = gitBlobSha(content);
      blobs.set(sha, content);
      return reply(201, { sha });
    }
    if (url.includes("/git/trees/")) return branch ? reply(200, { tree: branch.map((e) => ({ ...e, type: "blob" })) }) : reply(404, { message: "Not Found" });
    if (url.includes("/git/trees")) { tree = body.tree; return reply(201, { sha: "tree" }); }
    if (url.includes("/git/commits")) return reply(201, { sha: "commit" });
    if (url.includes("/git/refs")) { branch = tree; return reply(200, {}); }
    return reply(500, { message: `unexpected ${url}` });
  });
  return {
    paths: () => (branch ?? []).map((e) => e.path),
    text: (path: string) => blobs.get(branch!.find((e) => e.path === path)!.sha)!.toString("utf8"),
  };
}

describe.skipIf(!isTestDb)("a file too big for the static host (DB)", () => {
  let renderer: Awaited<ReturnType<typeof startFakeRenderer>>;
  let publishing = "";
  let home = "";
  let secret = "";

  const note = async (slug: string, markdown: string) => {
    const id = (await seedQ<{ id: string }>(
      `INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown)
       VALUES ($1,'manual','content',$2,$2,$3) RETURNING id::text`, [WS, slug, markdown])).rows[0]!.id;
    await seedQ(`INSERT INTO node_attributes (workspace_id, node_id, key, value, value_type) VALUES ($1,$2,'_published','true','bool')`, [WS, id]);
    await putInSpace(id, publishing);
    return id;
  };

  beforeAll(async () => {
    await q(`INSERT INTO workspaces (id, name, slug) VALUES ($1, 'BigFile', $2) ON CONFLICT (id) DO NOTHING`, [WS, `big-file-${randomUUID()}`]);
    publishing = await makeSpace(WS, `big-file-${randomUUID()}`, [], { publish: true, external_ai: false, backup: true });
    mkdirSync(MEDIA_DIR, { recursive: true });
    for (const f of [PDF, RECORDING]) {
      writeFileSync(join(MEDIA_DIR, f), "x");
      truncateSync(join(MEDIA_DIR, f), BIG); // sparse on disk
    }
    renderer = await startFakeRenderer(WS);
    vi.stubEnv("GITHUB_PAGES_REPO", "owner/site");
    vi.stubEnv("GITHUB_PAGES_TOKEN", "test-token");
    home = await note("home", MARKDOWN);
    secret = await note("secret", "do not keep me online");
    const actor = (await seedQ<{ id: string }>(
      `INSERT INTO actors (id, workspace_id, name, type) VALUES (gen_random_uuid(),$1,'o','human') RETURNING id`, [WS])).rows[0]!.id;
    for (const f of [PDF, RECORDING]) {
      await q(`INSERT INTO media_uploads (filename, workspace_id, uploader_actor_id, node_id) VALUES ($1,$2,$3,$4)`, [f, WS, actor, home]);
    }
  });

  afterAll(async () => {
    // The fake fetch stays: after a failed push, uploads still in flight must not reach the real api.github.com.
    vi.unstubAllEnvs();
    await renderer?.close();
    for (const f of [PDF, RECORDING]) rmSync(join(MEDIA_DIR, f), { force: true });
    await q(`DELETE FROM publish_snapshots WHERE workspace_id = $1`, [WS]);
    await q(`DELETE FROM media_uploads WHERE workspace_id = $1`, [WS]);
    await pool.end();
  });

  /** A new publish of the two notes, so that the copy is made again from the files as they are now. */
  const publish = async (title: string) => {
    const payload = { nodes: [{ id: home, node_type: "content", title: "home", slug: "home", markdown: MARKDOWN }, { id: secret, node_type: "content", title: "secret", slug: "secret", markdown: "do not keep me online" }], edges: [], presentation: { template: "clean-docs", site: { brand: "B" } }, settings_frozen: true };
    const id = (await q<{ id: string }>(
      `INSERT INTO publish_snapshots (workspace_id, title, home_node_id, event_cursor, payload, artifact_ref)
       VALUES ($1,$2,NULL,0,$3,'/x/') RETURNING id`, [WS, title, payload])).rows[0]!.id;
    await recordSnapshotMedia(id, payload); // what a publish records beside its snapshot
    return id;
  };

  it("is left off the copy and linked, so a later takedown still reaches the host", async () => {
    const snapshotId = await publish("Site");
    const host = fakeGitHub();

    await performPagesPush({ snapshotId, workspaceId: WS });
    expect(host.paths()).toContain("site/secret/index.html");
    expect(host.paths().filter((p) => p.startsWith("media/"))).toEqual([]);
    const page = host.text("site/home/index.html");
    expect(page).not.toMatch(/(?:href|src)="(?:\.\.\/)*media\//); // nothing points at a file the copy lacks
    expect(page).toContain(`href="https://live.example/api/media/${PDF}"`);
    expect(page).toContain(`href="https://live.example/api/media/${RECORDING}"`);
    expect(page).toContain(">handout</a>"); // the author's own link keeps its words
    expect(page).toContain(`href="https://live.example/api/media/${PDF}#page=3"`);
    expect(page).toContain(`content="https://live.example/api/media/${PDF}"`);
    expect(page).not.toMatch(/<audio|<img|<button/); // no player, picture or speed button for a file that is not there

    await seedQ(`UPDATE node_attributes SET value = 'false' WHERE node_id = $1 AND key = '_published'`, [secret]);
    await recordTakedowns(WS); // as the write that unpublishes a note does (requestSiteRebuild)
    try {
      await performPagesPush({ snapshotId, workspaceId: WS });
      expect(host.paths()).not.toContain("site/secret/index.html");
    } finally {
      await seedQ(`UPDATE node_attributes SET value = 'true' WHERE node_id = $1 AND key = '_published'`, [secret]);
    }
  }, 120_000);

  it("a media file the host refuses under our limit is left off too, not failing the push", async () => {
    // GitHub does not publish its ceiling: it may sit below ours one day.
    const host = fakeGitHub(1024 * 1024);
    const files = [PDF, RECORDING].map((f) => join(MEDIA_DIR, f));
    for (const f of files) truncateSync(f, 2 * 1024 * 1024);
    try {
      await performPagesPush({ snapshotId: await publish("Small files"), workspaceId: WS });
    } finally {
      for (const f of files) truncateSync(f, BIG);
    }
    expect(host.paths().filter((p) => p.startsWith("media/"))).toEqual([]);
    const page = host.text("site/home/index.html");
    expect(page).not.toMatch(/(?:href|src)="(?:\.\.\/)*media\//);
    expect(page).toContain(`href="https://live.example/api/media/${PDF}"`);
  }, 120_000);
});
