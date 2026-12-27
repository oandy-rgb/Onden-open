// Taking the whole site down (asked when the website feature is turned off): every reader surface reads as never
// published, old editions included, nothing is deleted, and the next publish puts a site up again.
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { q } from "../db.js";
import { apiOnError } from "../httpError.js";

let WS = "";
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => WS }));
import publishRouter from "../modules/website/routes.js";
import { buildAndEnqueueSnapshot } from "../modules/website/publishing/snapshot.js";
import { publishedUrlFor, siteShowsMedia } from "../modules/website/publishing/servedSite.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { seedQ } from "./helpers/seedQ.js";
import { seedUpload } from "./helpers/mediaRecords.js";
import { makeSpace, putInSpace } from "./helpers/spaceFixtures.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";

registerShippedModules();
const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");

let currentActor: ActorCtx | null = null;
const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
app.onError(apiOnError);
app.use("*", async (c, next) => { c.set("actor", currentActor); await next(); });
app.route("/api", publishRouter);

let owner: ActorCtx; let space = ""; let note = "";
const PICTURE = `${randomUUID()}.png`;

const read = async (path = "/api/site") => {
  currentActor = null;
  return (await app.request(path)).text();
};
const liveEdition = async (): Promise<string | null> => {
  currentActor = owner;
  return (await (await app.request("/api/site/up")).json() as { edition: string | null }).edition;
};
const takeDown = async (who: ActorCtx | null, named?: string) => {
  const edition = named ?? await liveEdition() ?? (await q<{ id: string }>(`SELECT id::text FROM publish_snapshots WHERE workspace_id=$1 LIMIT 1`, [WS])).rows[0]?.id;
  currentActor = who;
  return (await app.request("/api/site/take-down", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ edition }) })).status;
};
const publish = () => buildAndEnqueueSnapshot(WS, owner, { title: "SECRETTITLE", expectedHash: undefined });
const editions = async () => (await q(`SELECT 1 FROM publish_snapshots WHERE workspace_id=$1`, [WS])).rowCount;

describe.skipIf(!isTestDb)("taking the whole site down", () => {
  beforeAll(async () => {
    WS = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('Down', $1) RETURNING id::text`, [randomUUID()])).rows[0]!.id;
    owner = await persistActor(WS, { id: "", name: "Owner", role: "admin", type: "human" });
    space = await makeSpace(WS, "Down site", [{ id: owner.id, role: "manager" }], { publish: true, external_ai: false, backup: true });
    note = (await seedQ<{ id: string }>(
      `INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown)
       VALUES ($1,'manual','content','Page','page','BODYTEXT') RETURNING id::text`, [WS])).rows[0]!.id;
    await putInSpace(note, space);
    await seedUpload(PICTURE, WS, owner.id, note);
    await seedQ(`UPDATE content_nodes SET markdown = $2 WHERE id = $1`, [note, `BODYTEXT ![](/api/media/${PICTURE})`]);
  });

  it("only the site owner may, and only the owner's take-down leaves nothing to read", async () => {
    const first = await publish();
    await publish();
    expect(await read()).toContain("BODYTEXT");
    expect(await siteShowsMedia(WS, PICTURE)).toBe(true);
    const editor = await persistActor(WS, { id: "", name: "Editor", role: "editor", type: "human" });
    for (const who of [editor, null]) expect([401, 403]).toContain(await takeDown(who));
    // the request names the site it takes down: an edition that is not this workspace's takes nothing down
    expect(await takeDown(owner, randomUUID())).toBe(404);
    expect(await read()).toContain("BODYTEXT");

    await seedQ(`UPDATE outbox SET status='done' WHERE workspace_id=$1`, [WS]);
    const up = async () => (await liveEdition()) !== null;
    expect(await up()).toBe(true);
    expect(await takeDown(owner)).toBe(200);
    expect(await up()).toBe(false);
    for (const path of ["/api/site", `/api/site?edition=${first.id}`]) {
      const body = await read(path);
      expect(body).not.toContain("BODYTEXT");
      expect(body).not.toContain("SECRETTITLE");
      expect(JSON.parse(body).id).toBeNull();
    }
    expect(await publishedUrlFor(WS, note)).toBeNull();
    expect(await siteShowsMedia(WS, PICTURE)).toBe(false);
    expect((await q(`SELECT 1 FROM snapshot_media m JOIN publish_snapshots p ON p.id = m.snapshot_id
      WHERE p.workspace_id=$1 AND p.payload->'site_down' IS NOT NULL`, [WS])).rowCount).toBe(0);
    expect(await editions()).toBe(2); // nothing deleted
    currentActor = owner;
    expect((await (await app.request("/api/snapshots")).json() as Array<{ artifact_ref: string | null }>)[0]!.artifact_ref).toBeNull();
    // the static host and the stored copy are remade
    const queued = (await q<{ kind: string }>(`SELECT effect_kind AS kind FROM outbox WHERE workspace_id=$1 AND status='pending' ORDER BY 1`, [WS])).rows.map((r) => r.kind);
    expect(queued).toEqual(["pages_push", "site_bundle"]);

    await publish();
    expect(await read()).toContain("BODYTEXT");
    expect(await read(`/api/site?edition=${first.id}`)).not.toContain("BODYTEXT"); // the chain of editions ended
  });
});
