// A permanent delete hands an uploaded file the deleted note owned to the oldest
// remaining note that still references it (services/purgedContent.ts
// forgetUnreferencedMedia), so the owner's readers keep reading it. That is
// right only inside the owner's space: spaces decide who reads a note, and the
// media rule (services/mediaAccess.ts canReadMedia) asks the owning note.
// Across spaces it would give the file to whoever pasted its URL into a note of
// their own, and to every reader of that note.
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Hono } from "hono";
import { encodeInk, type InkDocument } from "@onden/markdown/ink";
import { apiOnError } from "../httpError.js";
import { pool, q } from "../db.js";
import mediaRouter from "../routes/media.js";
import nodesRouter from "../routes/nodes.js";
import { MEDIA_DIR } from "../services/mediaStore.js";
import { canReadMedia } from "../services/mediaAccess.js";
import { anonymousMediaOwners } from "../services/mediaOwners.js";
import { buildAndEnqueueSnapshot } from "../modules/website/publishing/snapshot.js";
import { loadServedSite } from "../modules/website/publishing/servedSite.js";
import { purgeDeleted, trashNode } from "../services/nodeTrash.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { makeSpace } from "./helpers/spaceFixtures.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { seedQ } from "./helpers/seedQ.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

registerShippedModules();

let ws = "";
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => ws }));

let current: ActorCtx | null = null;
const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
app.onError(apiOnError);
app.use("*", async (c, next) => { c.set("actor", current); await next(); });
app.route("/api/media", mediaRouter);
app.route("/api/nodes", nodesRouter);
const api = (who: ActorCtx, method: string, path: string, body?: unknown) => {
  current = who;
  return app.request(path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
};
/** The status `who` (null: a visitor of the public site) gets for the file. */
const reads = async (who: ActorCtx | null, file: string): Promise<number> => {
  current = who;
  return (await app.request(`/api/media/${file}`)).status;
};

const ink = (id: string): string => encodeInk({
  version: 1, erased: {}, page: { width: 1000 },
  strokes: [{ id, color: "#15130d", size: 4, toolId: "pen", points: [[100, 60], [300, 110], [500, 70]] }],
} satisfies InkDocument);

afterAll(async () => { await pool.end(); });

describe.skipIf(!isTestDatabase())("a permanent delete hands an owned file over only inside the deleted note's space", () => {
  let author: ActorCtx;   // owns the workspace, edits space A (the notes that get deleted for good)
  let teammate: ActorCtx; // edits space A too
  let outsider: ActorCtx; // edits space B only: has seen a URL from A, reads nothing of A
  let reader: ActorCtx;   // views space B
  let stranger: ActorCtx; // in neither
  let spaceA = "";
  let spaceB = "";
  const files: string[] = [];
  const stamp = Date.now();

  const note = async (space: string, title: string, markdown: string, opts: { published?: boolean; ink?: string; ageDays?: number } = {}): Promise<string> => {
    const id = (await seedQ<{ id: string }>(
      `INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown, space_id, created_at)
       VALUES ($1,'manual','content',$2,$3,$4,$5, now() - ($6 || ' days')::interval) RETURNING id`,
      [ws, `${title} ${stamp}`, `${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${randomUUID().slice(0, 6)}`, markdown, space, String(opts.ageDays ?? 0)],
    )).rows[0]!.id;
    await seedQ(`INSERT INTO node_attributes (workspace_id, node_id, key, value, value_type) VALUES ($1,$2,'_published',$3,'bool')`,
      [ws, id, opts.published ? "true" : "false"]);
    if (opts.ink) await seedQ(`INSERT INTO node_attributes (workspace_id, node_id, key, value, value_type) VALUES ($1,$2,'ink_data',$3,'text')`, [ws, id, opts.ink]);
    return id;
  };
  /** An uploaded attachment owned by `owner` (its first note), uploaded by the author. */
  const attachment = async (owner: string): Promise<string> => {
    const file = `${randomBytes(16).toString("hex")}.png`;
    mkdirSync(MEDIA_DIR, { recursive: true });
    writeFileSync(join(MEDIA_DIR, file), "bytes");
    files.push(file);
    await seedQ(`INSERT INTO media_uploads (filename, workspace_id, uploader_actor_id, node_id) VALUES ($1,$2,$3,$4)`, [file, ws, author.id, owner]);
    return file;
  };
  const gone = async (id: string) => {
    await trashNode(author, ws, id);
    await purgeDeleted(author, ws, id);
  };
  const ownerOf = async (file: string) =>
    (await q<{ node_id: string | null }>(`SELECT node_id::text FROM media_uploads WHERE filename = $1`, [file])).rows;

  beforeAll(async () => {
    ws = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('Handover', $1) RETURNING id::text`, [randomUUID()])).rows[0]!.id;
    author = await persistActor(ws, { id: "", name: "Author", role: "admin", type: "human" });
    teammate = await persistActor(ws, { id: "", name: "Teammate", role: "editor", type: "human" });
    outsider = await persistActor(ws, { id: "", name: "Outsider", role: "editor", type: "human" });
    reader = await persistActor(ws, { id: "", name: "Reader", role: "editor", type: "human" });
    stranger = await persistActor(ws, { id: "", name: "Stranger", role: "editor", type: "human" });
    const publishes = { publish: true, external_ai: true, backup: true };
    spaceA = await makeSpace(ws, `Handover A ${stamp}`, [{ id: author.id, permission: "edit" }, { id: teammate.id, permission: "edit" }], publishes);
    spaceB = await makeSpace(ws, `Handover B ${stamp}`, [{ id: outsider.id, permission: "edit" }, { id: reader.id, permission: "view" }], publishes);
  });
  afterAll(async () => {
    for (const file of files) rmSync(join(MEDIA_DIR, file), { force: true });
    await q(`DELETE FROM outbox WHERE workspace_id = $1`, [ws]);
    await q(`DELETE FROM publish_snapshots WHERE workspace_id = $1`, [ws]);
    await seedQ(`DELETE FROM content_nodes WHERE workspace_id = $1`, [ws]);
  });

  it("an attachment of a deleted note does not go to a note of another space that pasted its URL", async () => {
    const mine = await note(spaceA, "Private A", "text");
    const file = await attachment(mine);
    // Seen in A's text, then pasted into a note of the outsider's own space.
    await note(spaceB, "Paste in B", `![](/api/media/${file})`);
    expect(await canReadMedia(outsider, file, ws)).toBe(false); // pasting a URL grants nothing

    await gone(mine);

    // Still there for the one who uploaded it, and for nobody through a note of B.
    expect(await ownerOf(file)).toEqual([{ node_id: null }]);
    expect(await reads(author, file)).toBe(200);
    for (const who of [outsider, reader, stranger, null]) expect(await reads(who, file), who?.name ?? "visitor").toBe(404);
    expect(existsSync(join(MEDIA_DIR, file))).toBe(true);

    // The note of B is saved again with the URL still in it: that claims nothing.
    const paste = (await q<{ id: string }>(`SELECT id::text FROM content_nodes WHERE workspace_id = $1 AND title = $2`, [ws, `Paste in B ${stamp}`])).rows[0]!.id;
    expect((await api(outsider, "PATCH", `/api/nodes/${paste}`, { markdown: `![](/api/media/${file}) edited` })).status).toBe(200);
    expect(await ownerOf(file)).toEqual([{ node_id: null }]);
    for (const who of [outsider, reader, stranger, null]) expect(await reads(who, file), who?.name ?? "visitor").toBe(404);
    expect(await reads(author, file)).toBe(200);
  });

  it("an attachment goes to the oldest note of the same space that still references it, even when a note of another space is older", async () => {
    const mine = await note(spaceA, "Shared A", "text");
    const file = await attachment(mine);
    const olderElsewhere = await note(spaceB, "Older paste in B", `![](/api/media/${file})`, { ageDays: 3 });
    const sameSpace = await note(spaceA, "Also A", `see ![](/api/media/${file})`, { ageDays: 1 });
    await note(spaceA, "Later A", `again ![](/api/media/${file})`);

    await gone(mine);

    expect(await ownerOf(file)).toEqual([{ node_id: sameSpace }]);
    expect(sameSpace).not.toBe(olderElsewhere);
    // The readers of the deleted note's space keep reading it; B's do not.
    for (const who of [author, teammate]) expect(await reads(who, file), who.name).toBe(200);
    for (const who of [outsider, reader, stranger, null]) expect(await reads(who, file), who?.name ?? "visitor").toBe(404);
  });

  it("a file nothing references any more still goes, in either space", async () => {
    const mine = await note(spaceA, "Alone A", "text");
    const file = await attachment(mine);
    await gone(mine);
    expect(await ownerOf(file)).toEqual([]);
    await vi.waitFor(() => expect(existsSync(join(MEDIA_DIR, file))).toBe(false)); // removed once the delete commits
  });

  it("a handwriting page that was published, taken down and pasted elsewhere stays the publisher's alone after the note is deleted for good", async () => {
    const sketch = await note(spaceA, "Sketch", "words", { published: true, ink: ink("handover-stroke") });
    const open = await note(spaceB, "Open B", "a published note of B", { published: true });
    const publish = () => buildAndEnqueueSnapshot(ws, { id: author.id, type: "human" }, { title: "Site" });
    await publish();
    const served = async () => (await loadServedSite(ws)).payload.nodes as Array<{ id: string; markdown: string }>;
    const file = /\/api\/media\/(ink-[0-9a-f]{64}\.svg)/.exec((await served()).find((n) => n.id === sketch)!.markdown)![1]!;
    expect(await reads(null, file)).toBe(200); // published: the site shows it

    // A reader of the site pastes its address into a published note of space B, which publishes.
    await seedQ(`UPDATE content_nodes SET markdown = $2 WHERE id = $1`, [open, `a published note of B\n\n![](/api/media/${file})`]);
    await publish();
    // Taken down afterwards (the served site is the latest snapshot minus takedowns), then deleted for good.
    await seedQ(`UPDATE node_attributes SET value = 'false' WHERE node_id = $1 AND key = '_published'`, [sketch]);
    expect(await reads(null, file)).toBe(404);
    expect(await reads(outsider, file)).toBe(404);

    await gone(sketch);

    expect(await ownerOf(file)).toEqual([{ node_id: null }]);
    for (const who of [outsider, reader, stranger, teammate, null]) expect(await reads(who, file), who?.name ?? "visitor").toBe(404);
    expect(await reads(author, file)).toBe(200); // who published it
    // The site shows the note of B, and its text no longer names the file (servedSite.ts withoutBlockedMedia).
    const shown = (await served()).find((n) => n.id === open)!.markdown;
    expect(shown).toContain("a published note of B");
    expect(shown).not.toContain(file);
    expect(await reads(null, file)).toBe(404);

    // The published note of B is saved again with the address still in it, and the site is published again: still not shown.
    expect((await api(outsider, "PATCH", `/api/nodes/${open}`, { markdown: `a published note of B\n\n![](/api/media/${file}) edited` })).status).toBe(200);
    expect(await ownerOf(file)).toEqual([{ node_id: null }]);
    for (const who of [outsider, reader, stranger, teammate, null]) expect(await reads(who, file), who?.name ?? "visitor").toBe(404);
    expect(await reads(author, file)).toBe(200);
    await publish();
    expect(await reads(null, file)).toBe(404);
  });

  it("a handwriting page is not handed to a note of its own space either: a published note of space A that names it gets no reader from it", async () => {
    const sketch = await note(spaceA, "Sketch 2", "words", { published: true, ink: ink("same-space-stroke") });
    const refs = await note(spaceA, "Names the page", "a published note of A", { published: true });
    const publish = () => buildAndEnqueueSnapshot(ws, { id: author.id, type: "human" }, { title: "Site" });
    await publish();
    const served = async () => (await loadServedSite(ws)).payload.nodes as Array<{ id: string; markdown: string }>;
    const file = /\/api\/media\/(ink-[0-9a-f]{64}\.svg)/.exec((await served()).find((n) => n.id === sketch)!.markdown)![1]!;
    // A note of the same space names its address, and the site is published with both.
    await seedQ(`UPDATE content_nodes SET markdown = $2 WHERE id = $1`, [refs, `a published note of A\n\n![](/api/media/${file})`]);
    await publish();
    expect(await reads(null, file)).toBe(200);

    await gone(sketch);

    // No note owns it, the record says it was released, and the readers of A and the site get nothing from the other note.
    expect(await ownerOf(file)).toEqual([{ node_id: null }]);
    expect((await q<{ released: boolean }>(`SELECT released_at IS NOT NULL AS released FROM media_uploads WHERE filename = $1`, [file])).rows).toEqual([{ released: true }]);
    expect(await reads(teammate, file)).toBe(404);
    expect(await reads(null, file)).toBe(404);
    expect(await reads(author, file)).toBe(200); // who published it
    // The note of A is saved again with the address in it: still nobody's.
    expect((await api(teammate, "PATCH", `/api/nodes/${refs}`, { markdown: `a published note of A\n\n![](/api/media/${file}) edited` })).status).toBe(200);
    expect(await ownerOf(file)).toEqual([{ node_id: null }]);
    expect(await reads(teammate, file)).toBe(404);
    expect(await reads(null, file)).toBe(404);
  });

  // Each way a note can come to name the address of a file that was left without an owner, each on a file of its own: none gives the file readers.
  const ways: Record<string, (ctx: { url: string; pasted: string; other: string }) => Promise<void>> = {
    "a note's text saved again": async ({ url, pasted }) => {
      expect((await api(outsider, "PATCH", `/api/nodes/${pasted}`, { markdown: `![](${url}) edited` })).status).toBe(200);
    },
    "an attribute value": async ({ url, other }) => {
      expect((await api(outsider, "PUT", `/api/nodes/${other}/attributes/cover`, { value: url })).status).toBe(200);
    },
    "a page design": async ({ url, other }) => {
      expect((await api(outsider, "PATCH", `/api/nodes/${other}`, { presentation: { blocks: [{ type: "hero", props: { image: url } }] } })).status).toBe(200);
    },
    "a copy of the note": async ({ pasted }) => {
      expect((await api(outsider, "POST", `/api/nodes/${pasted}/duplicate`, {})).status).toBe(201);
    },
    "the note deleted and brought back": async ({ pasted }) => {
      expect((await api(outsider, "DELETE", `/api/nodes/${pasted}`)).status).toBe(200);
      expect((await api(outsider, "POST", `/api/nodes/${pasted}/undelete`)).status).toBe(200);
    },
    "an older version of the note brought back": async ({ pasted, url }) => {
      const first = (await q<{ version_key: string }>(`SELECT version_key FROM note_versions WHERE workspace_id = $1 AND note_id = $2 ORDER BY ordinal LIMIT 1`, [ws, pasted])).rows[0]!.version_key;
      expect((await api(outsider, "PATCH", `/api/nodes/${pasted}`, { markdown: "without it" })).status).toBe(200);
      expect((await api(outsider, "POST", `/api/nodes/${pasted}/versions/${first}/restore`, {})).status).toBe(200);
      expect(((await (await api(outsider, "GET", `/api/nodes/${pasted}`)).json()) as { markdown: string }).markdown).toContain(url);
    },
  };
  for (const [way, run] of Object.entries(ways)) {
    it(`a file left without an owner gets no reader from ${way}`, async () => {
      const mine = await note(spaceA, "Left A", "text");
      const file = await attachment(mine);
      const url = `/api/media/${file}`;
      const made = await api(outsider, "POST", "/api/nodes", { title: `Names it ${stamp} ${way}`, space_id: spaceB, markdown: `![](${url})` });
      expect(made.status).toBe(201);
      const pasted = ((await made.json()) as { id: string }).id;
      const other = ((await (await api(outsider, "POST", "/api/nodes", { title: `Other in B ${stamp} ${way}`, space_id: spaceB, markdown: "x" })).json()) as { id: string }).id;
      await gone(mine);
      expect(await ownerOf(file)).toEqual([{ node_id: null }]);

      await run({ url, pasted, other });

      expect(await ownerOf(file)).toEqual([{ node_id: null }]);
      for (const who of [outsider, reader, stranger, null]) expect(await reads(who, file), who?.name ?? "visitor").toBe(404);
      expect(await reads(author, file)).toBe(200);
    });
  }

  // A publish forgets the record of a page it replaced in its transaction; the bytes go after the commit. This is the moment between the two.
  it("a file the server drew whose record is gone while its bytes are still there is nobody's, though a published note names it", async () => {
    const file = `ink-${randomBytes(32).toString("hex")}.svg`;
    mkdirSync(MEDIA_DIR, { recursive: true });
    writeFileSync(join(MEDIA_DIR, file), "<svg xmlns=\"http://www.w3.org/2000/svg\"/>");
    files.push(file);
    await note(spaceB, "Names a forgotten page", `![](/api/media/${file})`, { published: true });
    await buildAndEnqueueSnapshot(ws, { id: author.id, type: "human" }, { title: "Site" });
    expect(await ownerOf(file)).toEqual([]);
    expect(await anonymousMediaOwners(ws, file)).toEqual([]); // the site rule agrees: no note decides
    for (const who of [author, outsider, reader, stranger, null]) expect(await reads(who, file), who?.name ?? "visitor").toBe(404);
  });

  it("a file the server drew is never claimed by a save, whatever put its record there (a restored backup names its files itself)", async () => {
    const file = `ink-${randomBytes(32).toString("hex")}.svg`;
    mkdirSync(MEDIA_DIR, { recursive: true });
    writeFileSync(join(MEDIA_DIR, file), "<svg xmlns=\"http://www.w3.org/2000/svg\"/>");
    files.push(file);
    await seedQ(`INSERT INTO media_uploads (filename, workspace_id, uploader_actor_id) VALUES ($1,$2,$3)`, [file, ws, author.id]);
    const saved = await api(outsider, "POST", "/api/nodes", { title: `Names a page ${stamp}`, space_id: spaceB, markdown: `![](/api/media/${file})` });
    expect(saved.status).toBe(201);
    expect(await ownerOf(file)).toEqual([{ node_id: null }]);
    for (const who of [outsider, reader, null]) expect(await reads(who, file), who?.name ?? "visitor").toBe(404);
  });

  it("a file just uploaded and not saved into any note is claimed by the first save that names it, and that note's space reads it", async () => {
    const file = `${randomBytes(16).toString("hex")}.png`;
    mkdirSync(MEDIA_DIR, { recursive: true });
    writeFileSync(join(MEDIA_DIR, file), "bytes");
    files.push(file);
    await seedQ(`INSERT INTO media_uploads (filename, workspace_id, uploader_actor_id) VALUES ($1,$2,$3)`, [file, ws, author.id]);
    expect(await reads(teammate, file)).toBe(404); // not saved anywhere yet: the uploader's alone
    const saved = await api(author, "POST", "/api/nodes", { title: `First save ${stamp}`, space_id: spaceA, markdown: `![](/api/media/${file})` });
    expect(saved.status).toBe(201);
    expect(await ownerOf(file)).toEqual([{ node_id: ((await saved.json()) as { id: string }).id }]);
    for (const who of [author, teammate]) expect(await reads(who, file), who.name).toBe(200);
    for (const who of [outsider, reader, null]) expect(await reads(who, file), who?.name ?? "visitor").toBe(404);
  });
});
