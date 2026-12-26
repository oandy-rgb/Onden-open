// A picture inside a placed sticker is shown on the published site exactly while a picture in a note's text would be: the
// stored page file only names it, and every answer puts it in, or a grey box, by the picture's own gate. So a note that
// takes its picture back takes it out of other notes' published pages at once, without a publish.

import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Hono } from "hono";
import { encodeInk, type StickerArt } from "@onden/markdown/ink";
import { splitPagePictures, encodePageImages } from "@onden/markdown/page-images";
import { q } from "../db.js";
import { seedQ } from "./helpers/seedQ.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { joinDefaultSpace, makeSpace, publishDefaultSpace, putInSpace } from "./helpers/spaceFixtures.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { buildAndEnqueueSnapshot, buildCandidate } from "../modules/website/publishing/snapshot.js";
import { siteShowsMedia } from "../modules/website/publishing/servedSite.js";
import { loadServedSite } from "../modules/website/publishing/servedSite.js";
import { bundleSiteFiles } from "../modules/website/publishing/mediaBundle.js";
import mediaRoutes from "../routes/media.js";
import { mediaFiles } from "../services/mediaFiles.js";
import { MEDIA_DIR } from "../services/mediaStore.js";
import type { ActorCtx } from "../types.js";
import { seedUpload } from "./helpers/mediaRecords.js";

registerShippedModules();

let ws = "";
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => ws }));

const strokes = encodeInk({ version: 1, erased: {}, page: { width: 1000 }, strokes: [{ id: "s", toolId: "pen", color: "#000000", size: 4, points: [[10, 10], [90, 90]] }] });
const stuckWith = (file: string) => {
  const art: StickerArt = { v: 1, box: { w: 100, h: 100 }, ink: { strokes: [], shapes: [] }, texts: [], images: [{ x: 0, y: 0, w: 100, h: 100, src: `/api/media/${file}`, alt: "" }] };
  return splitPagePictures(encodePageImages({ v: 1, pages: { page: { images: [{ id: "k", x: 100, y: 100, w: 200, h: 200, src: "", alt: "貓", updated_at: "", art }] } } })).page_stickers;
};
const PNG = Buffer.from("png-bytes-of-a");
const inlined = `data:image/png;base64,${PNG.toString("base64")}`;

describe.skipIf(!isTestDatabase())("a sticker's picture on the published site (DB)", () => {
  let actor: ActorCtx, spaceId = "", file = "", a = "", b = "";

  async function note(title: string, markdown: string): Promise<string> {
    const id = (await seedQ<{ id: string }>(
      `INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown, space_id) VALUES ($1,'manual','content',$2,$3,$4,$5) RETURNING id::text`,
      [ws, title, `${title}-${randomUUID().slice(0, 6)}`, markdown, spaceId])).rows[0]!.id;
    await attr(id, "ink_data", strokes);
    await attr(id, "page_stickers", stuckWith(file));
    await attr(id, "_published", "true", "bool");
    return id;
  }
  const attr = (id: string, key: string, value: string, type = "text") => seedQ(
    `INSERT INTO node_attributes (workspace_id, node_id, key, value, value_type) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (node_id, key) DO UPDATE SET value = EXCLUDED.value`, [ws, id, key, value, type]);
  const publish = (id: string, on: boolean) => attr(id, "_published", String(on), "bool");

  /** Publishes, and answers with B's page file name. */
  async function publishSite(): Promise<string> {
    await buildAndEnqueueSnapshot(ws, actor, { title: "Site", expectedHash: undefined });
    return [...(await buildCandidate(ws, { title: "Site", actor })).handwritingPages].find(([, f]) => f.nodeId === b)![0];
  }
  /** The file as a visitor with no account gets it. */
  async function visit(name: string, headers: Record<string, string> = {}) {
    const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
    app.use("*", async (c, next) => { c.set("actor", null); await next(); });
    app.route("/api/media", mediaRoutes as never);
    const res = await app.request(`/api/media/${name}`, { headers });
    return { status: res.status, etag: res.headers.get("etag")!, svg: res.status === 200 ? await res.text() : "" };
  }
  beforeAll(async () => {
    ws = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('sticker-public', $1) RETURNING id::text`, [randomUUID()])).rows[0]!.id;
    await publishDefaultSpace(ws);
    const who = (await q<{ id: string }>(`INSERT INTO actors (workspace_id, name, type) VALUES ($1,'Author','human') RETURNING id`, [ws])).rows[0]!.id;
    actor = { id: who, name: "Author", role: "admin", type: "human" };
    await joinDefaultSpace(ws, actor.id, "admin");
    spaceId = (await q<{ id: string }>(`SELECT id::text FROM spaces WHERE workspace_id = $1 AND is_default`, [ws])).rows[0]!.id;
  });
  beforeEach(async () => {
    await q(`DELETE FROM outbox WHERE workspace_id = $1`, [ws]);
    await q(`DELETE FROM publish_snapshots WHERE workspace_id = $1`, [ws]);
    await seedQ(`DELETE FROM content_nodes WHERE workspace_id = $1`, [ws]);
    file = `${randomUUID().replace(/-/g, "")}.png`;
    await mediaFiles().write(file, PNG);
    a = await note("A", "");
    b = await note("B", `![](/api/media/${file})`);
    // A owns the picture (it was saved with it first); B is a copy of A.
    await seedUpload(file, ws, actor.id, a);
  });

  it("the page file holds no picture; a visitor gets it put in while its note is on the site", async () => {
    const name = await publishSite();
    expect(readFileSync(join(MEDIA_DIR, name), "utf8")).not.toContain("base64");
    const seen = await visit(name);
    expect(seen.svg).toContain(inlined);
    expect((await visit(name, { "if-none-match": seen.etag })).status).toBe(304);
  });

  it.each([
    ["unpublished", () => publish(a, false)],
    ["put in the trash", () => seedQ(`UPDATE content_nodes SET deleted_at = now() WHERE id = $1`, [a])],
    ["moved to a space that does not publish", async () => putInSpace(a, await makeSpace(ws, `closed-${randomUUID()}`, [{ id: actor.id, permission: "edit" }]))],
  ])("the note owning the picture is %s: gone from B's page at once, the lines stay, and a cached copy is not confirmed", async (_how, takeBack) => {
    const name = await publishSite();
    const before = await visit(name);
    expect(before.svg).toContain(inlined);
    await takeBack();
    expect(await siteShowsMedia(ws, file)).toBe(false);
    const after = await visit(name, { "if-none-match": before.etag });
    expect(after.status).toBe(200);
    expect(after.svg).not.toContain(inlined);
    expect(after.svg).toContain('fill="#8884"');
    expect(after.svg).toContain("<path");
    // The static copy (zip export, GitHub Pages) takes the same answer.
    const copied = await bundleSiteFiles([{ path: "index.html", content: `<img src="/api/media/${name}">` }], ws);
    expect(String(copied.find((f) => f.path === `media/${name}`)?.content)).not.toContain(inlined);
  });

  it("a drawing embedded in another note's published text follows the same way", async () => {
    await attr(b, "page_stickers", "");
    const c = await note("C", "![[B]]");
    await attr(b, "page_stickers", stuckWith(file));
    await buildAndEnqueueSnapshot(ws, actor, { title: "Site", expectedHash: undefined });
    const host = async () => JSON.stringify(((await loadServedSite(ws)).payload.nodes as Array<{ id: string; markdown: string }>).find((n) => n.id === c)!.markdown);
    const drawn = async () => Buffer.from(/data:image\/svg\+xml;base64,([A-Za-z0-9+/=]+)/.exec(await host())![1]!, "base64").toString();
    expect(await drawn()).toContain(inlined);
    await publish(a, false);
    expect(await drawn()).not.toContain(inlined);
  });

  it("a picture of a note that was never public is a grey box", async () => {
    await publish(a, false);
    const name = await publishSite();
    expect((await visit(name)).svg).not.toContain(inlined);
  });
});
