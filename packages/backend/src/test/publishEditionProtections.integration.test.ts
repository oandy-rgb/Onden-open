// What the owner's "delete an old edition" and the reader's "?edition=" are never allowed to do. Each test names one
// protection and fails when that protection is taken out of the product code (see the PR for the mutations tried).
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { q } from "../db.js";
import { apiOnError } from "../httpError.js";

let WS = "";
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => WS }));
import publishRouter from "../modules/website/routes.js";
import { buildAndEnqueueSnapshot, republishSite } from "../modules/website/publishing/snapshot.js";
import { websiteModule } from "../modules/website/index.js";
import { collectExtras } from "../services/backupExtras.js";
import { recordTakedowns } from "../modules/website/publishing/takenDown.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { seedQ } from "./helpers/seedQ.js";
import { makeSpace, putInSpace } from "./helpers/spaceFixtures.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";

registerShippedModules();
const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const stamp = randomUUID().replace(/\D/g, "").slice(0, 8);

let currentActor: ActorCtx | null = null;
const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
app.onError(apiOnError);
app.use("*", async (c, next) => { c.set("actor", currentActor); await next(); });
app.route("/api", publishRouter);

let owner: ActorCtx; let space = "";

async function publishedNote(title: string, markdown: string): Promise<string> {
  const id = (await seedQ<{ id: string }>(
    `INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown)
     VALUES ($1,'manual','content',$2,$3,$4) RETURNING id::text`, [WS, title, `s-${randomUUID()}`, markdown])).rows[0]!.id;
  await putInSpace(id, space);
  await setPublished(id, true);
  return id;
}
async function setPublished(id: string, on: boolean) {
  await seedQ(`DELETE FROM node_attributes WHERE node_id=$1 AND key='_published'`, [id]);
  await seedQ(`INSERT INTO node_attributes (workspace_id, node_id, key, value, value_type) VALUES ($1,$2,'_published',$3,'bool')`, [WS, id, String(on)]);
}
const setText = (id: string, md: string) => seedQ(`UPDATE content_nodes SET markdown=$2 WHERE id=$1`, [id, md]);
const publish = () => buildAndEnqueueSnapshot(WS, owner, { title: "Site", expectedHash: undefined });
const edition = async (id?: string) => {
  currentActor = null;
  const r = await app.request(`/api/site${id ? `?edition=${id}` : ""}`);
  return { status: r.status, body: await r.text() };
};
const remove = async (id: string, who: ActorCtx | null = owner) => {
  currentActor = who;
  const r = await app.request(`/api/snapshots/${id}/remove`, { method: "POST" });
  return { status: r.status, body: await r.text() };
};
const editionIds = async (ws = WS) => (await q<{ id: string }>(`SELECT id FROM publish_snapshots WHERE workspace_id=$1 ORDER BY created_at`, [ws])).rows.map(r => r.id);
const removalEvents = async () => (await q(`SELECT 1 FROM domain_events WHERE workspace_id=$1 AND event_type='PUBLISH_SNAPSHOT_REMOVED'`, [WS])).rowCount;

describe.skipIf(!isTestDb)("old editions: removal and reading", () => {
  beforeAll(async () => {
    WS = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('Editions', $1) RETURNING id::text`, [randomUUID()])).rows[0]!.id;
    owner = await persistActor(WS, { id: "", name: "Owner", role: "admin", type: "human" });
    space = await makeSpace(WS, `Site ${stamp}`, [{ id: owner.id, role: "manager" }], { publish: true, external_ai: false, backup: true });
  });

  it("the live edition cannot be deleted: 409 current_snapshot, the row and the event log stay as they were", async () => {
    await publishedNote(`live-${stamp}`, "x");
    await publish();
    const live = await publish();
    const events = await removalEvents();
    for (const id of [live.id, live.id.toUpperCase()]) {
      const r = await remove(id);
      expect(r.status).toBe(409);
      expect(r.body).toContain("current_snapshot");
    }
    expect(await editionIds()).toContain(live.id);
    expect(await removalEvents()).toBe(events);
  });

  it("an edition that is already gone answers 404 snapshot_missing, never success, and writes no second event", async () => {
    await publishedNote(`gone-${stamp}`, "x");
    const old = await publish();
    await publish();
    const events = await removalEvents();
    expect((await remove(old.id)).status).toBe(200);
    const again = await remove(old.id);
    expect(again.status).toBe(404);
    expect(again.body).toContain("snapshot_missing");
    expect(await removalEvents()).toBe(events! + 1);
  });

  it("an edition id from another workspace is a 404 there, and that workspace's editions are untouched", async () => {
    const other = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('Other', $1) RETURNING id::text`, [randomUUID()])).rows[0]!.id;
    const otherOwner = await persistActor(other, { id: "", name: "Other owner", role: "admin", type: "human" });
    const a = await buildAndEnqueueSnapshot(other, otherOwner, { title: "Other", expectedHash: undefined });
    await buildAndEnqueueSnapshot(other, otherOwner, { title: "Other", expectedHash: undefined });
    await publish();
    const r = await remove(a.id);
    expect(r.status).toBe(404);
    expect(await editionIds(other)).toContain(a.id);
  });

  it("only the site owner may delete an edition", async () => {
    const editor = await persistActor(WS, { id: "", name: "Editor", role: "editor", type: "human" });
    await publishedNote(`auth-${stamp}`, "x");
    const old = await publish();
    await publish();
    for (const who of [editor, null]) expect([401, 403]).toContain((await remove(old.id, who)).status);
    expect((await remove("not-a-uuid")).status).toBe(400);
    expect(await editionIds()).toContain(old.id);
  });

  it("deleting an edition queues the static outputs again, for the edition that stays live", async () => {
    await publishedNote(`out-${stamp}`, "x");
    const old = await publish();
    const live = await publish();
    await seedQ(`UPDATE outbox SET status='done' WHERE workspace_id=$1 AND effect_kind IN ('pages_push','site_bundle')`, [WS]);
    expect((await remove(old.id)).status).toBe(200);
    const pending = (await q<{ kind: string; edition: string }>(
      `SELECT effect_kind AS kind, payload->>'snapshotId' AS edition FROM outbox WHERE workspace_id=$1 AND status='pending' AND effect_kind IN ('pages_push','site_bundle') ORDER BY kind`, [WS])).rows;
    expect(pending).toEqual([{ kind: "pages_push", edition: live.id }, { kind: "site_bundle", edition: live.id }]);
  });

  it("a note taken down after an edition was published is gone from that edition at once, and a later republish does not bring the old edition back", async () => {
    const id = await publishedNote(`down-${stamp}`, `OLDTEXT-${stamp}`);
    const e1 = await publish();
    await setText(id, `NEWTEXT-${stamp}`);
    const e2 = await publish();
    expect((await edition(e1.id)).body).toContain(`OLDTEXT-${stamp}`);
    await setPublished(id, false);
    await recordTakedowns(WS);
    expect((await edition(e1.id)).body).not.toContain(`OLDTEXT-${stamp}`);
    expect((await edition()).body).not.toContain(`NEWTEXT-${stamp}`);
    await setPublished(id, true);
    expect((await edition(e1.id)).body).not.toContain(`OLDTEXT-${stamp}`);
    await publish();
    expect((await edition()).body).toContain(`NEWTEXT-${stamp}`);
    expect((await edition(e1.id)).body).not.toContain(`OLDTEXT-${stamp}`);
    expect((await edition(e2.id)).body).not.toContain(`NEWTEXT-${stamp}`);
  });

  it("an unknown edition reads as an empty site, not as someone else's edition: the old edition is looked up inside this workspace only", async () => {
    const other = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('Foreign', $1) RETURNING id::text`, [randomUUID()])).rows[0]!.id;
    const foreignOwner = await persistActor(other, { id: "", name: "Foreign owner", role: "admin", type: "human" });
    const foreignSpace = await makeSpace(other, `Foreign ${stamp}`, [{ id: foreignOwner.id, role: "manager" }], { publish: true, external_ai: false, backup: true });
    const foreignNote = (await seedQ<{ id: string }>(
      `INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown)
       VALUES ($1,'manual','content','Foreign','foreign-${stamp}',$2) RETURNING id::text`, [other, `FOREIGNSECRET-${stamp}`])).rows[0]!.id;
    await putInSpace(foreignNote, foreignSpace);
    await seedQ(`INSERT INTO node_attributes (workspace_id, node_id, key, value, value_type) VALUES ($1,$2,'_published','true','bool')`, [other, foreignNote]);
    const foreign = await buildAndEnqueueSnapshot(other, foreignOwner, { title: "Foreign", expectedHash: undefined });
    // This workspace's current snapshot claims the foreign edition id in a note's release chain, as a forged or corrupted row could.
    const mine = await publishedNote(`mine-${stamp}`, "mine");
    await publish();
    await seedQ(`UPDATE publish_snapshots SET payload = jsonb_set(payload, '{nodes}', (
        SELECT jsonb_agg(CASE WHEN n->>'id' = $2 THEN n || jsonb_build_object('release_ids', jsonb_build_array($3::text)) ELSE n END)
          FROM jsonb_array_elements(payload->'nodes') n))
       WHERE id = (SELECT id FROM publish_snapshots WHERE workspace_id=$1 ORDER BY created_at DESC LIMIT 1)`, [WS, mine, foreign.id]);
    // the foreign snapshot carries the same note id, so only a workspace-blind lookup could serve its text here
    await seedQ(`UPDATE publish_snapshots SET payload = jsonb_set(payload, '{nodes}', (
        SELECT jsonb_agg(n || jsonb_build_object('id', $2::text)) FROM jsonb_array_elements(payload->'nodes') n)) WHERE id=$1`, [foreign.id, mine]);
    const r = await edition(foreign.id);
    expect(r.body).not.toContain(`FOREIGNSECRET-${stamp}`);
  });

  it("a note taken down after an edition is gone from that edition's frozen list and links, though its host stays published", async () => {
    const TAG = `probetag${stamp}`;
    const tag = (await seedQ<{ id: string }>(
      `INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown)
       VALUES ($1,'manual','class_tag',$2,$2,'') RETURNING id::text`, [WS, TAG])).rows[0]!.id;
    const beta = await publishedNote(`BETASECRET${stamp}`, "beta body");
    await seedQ(`INSERT INTO node_tags (node_id, tag_id) VALUES ($1, $2)`, [beta, tag]);
    const body = (v: string) => ["```onden-query", `tags: ${TAG}`, "sort: title", "```", "", `see [[BETASECRET${stamp}]]${v}`].join("\n");
    const host = await publishedNote(`Host${stamp}`, body(""));
    const e1 = await publish();
    await setText(host, body(" v2"));
    await publish();
    expect((await edition(e1.id)).body).toContain(`BETASECRET${stamp}`);
    await setPublished(beta, false);
    await recordTakedowns(WS);
    // the host note is still published; only the old edition's frozen query rows and wikilink text could still name the taken-down note
    expect((await edition(e1.id)).body).not.toContain(`BETASECRET${stamp}`);
  });

  // Editions stamped in one instant: the live one is the highest id. The ids are re-issued in storage order (…0001 < …0002 < …),
  // so the live edition is the last one stored and a query without the `id DESC` tie-break meets a stale edition first and
  // picks it. (Random uuids would make that a matter of chance.)
  async function tiedEditions(): Promise<string[]> {
    const n = await publishedNote(`tie-${stamp}`, "x");
    for (const m of ["STALE0", "STALE1", "STALE2", "LIVE"]) { await setText(n, `${m}-${stamp}`); await publish(); }
    const old = (await q<Record<string, unknown> & { created_at: Date }>(`SELECT * FROM publish_snapshots WHERE workspace_id=$1`, [WS])).rows
      .sort((a, b) => a.created_at.getTime() - b.created_at.getTime());
    await seedQ(`DELETE FROM publish_snapshots WHERE workspace_id=$1`, [WS]);
    const ids: string[] = [];
    for (const [i, r] of old.entries()) {
      const id = `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`;
      ids.push(id);
      await seedQ(`INSERT INTO publish_snapshots (id, workspace_id, title, home_node_id, event_cursor, payload, artifact_ref, created_at)
                   VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,'2026-01-01T00:00:00Z')`,
        [id, WS, r.title, r.home_node_id, r.event_cursor, JSON.stringify(r.payload), r.artifact_ref]);
    }
    return ids;
  }

  it("editions stamped in the same instant: the list head, the delete refusal, the backup, the served site and the takedown record all follow the highest id", async () => {
    const ids = await tiedEditions();
    const live = ids[ids.length - 1]!;
    currentActor = owner;
    const list = (await (await app.request("/api/snapshots")).json()) as Array<{ id: string }>;
    expect(list[0]!.id).toBe(live); // the frontend treats row 0 as the live edition
    expect((await remove(live)).status).toBe(409); // ... and removal refuses exactly that one
    const extras = await collectExtras(WS, owner.id, true, new Set(), [space]);
    const liveRow = (await q<{ payload: unknown }>(`SELECT payload FROM publish_snapshots WHERE id = $1`, [live])).rows[0]!;
    expect(JSON.stringify(extras.site?.payload)).toBe(JSON.stringify(liveRow.payload));
    const served = (await edition()).body;
    expect(served).toContain(`LIVE-${stamp}`);
    expect(served).not.toContain(`STALE2-${stamp}`);
    // a takedown is recorded on the live edition only
    const victim = await publishedNote(`victim-${stamp}`, "v");
    await seedQ(`UPDATE publish_snapshots SET payload = jsonb_set(payload, '{nodes}', payload->'nodes' || jsonb_build_array(jsonb_build_object('id', $2::text, 'title','victim','slug','victim','markdown','v'))) WHERE workspace_id=$1`, [WS, victim]);
    await setPublished(victim, false);
    await recordTakedowns(WS);
    const marked = (await q<{ id: string }>(`SELECT id::text FROM publish_snapshots WHERE workspace_id=$1 AND payload->'taken_down' @> to_jsonb($2::text)`, [WS, victim])).rows.map(r => r.id);
    expect(marked).toEqual([live]);
  });

  it("editions stamped in the same instant: trashing a drawing the live edition lends a picture from asks for a site rebuild", async () => {
    const ids = await tiedEditions();
    const live = ids[ids.length - 1]!;
    const offSpace = await makeSpace(WS, `Private ${stamp}`, [{ id: owner.id, role: "manager" }], { publish: false, external_ai: false, backup: true });
    const drawing = (await seedQ<{ id: string }>(
      `INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown, space_id)
       VALUES ($1,'manual','content',$2,$3,'',$4) RETURNING id::text`, [WS, `drawing-${stamp}`, `d-${randomUUID()}`, offSpace])).rows[0]!.id;
    await seedQ(`UPDATE publish_snapshots SET payload = jsonb_set(payload, '{picture_sources}', $2::jsonb) WHERE id = $1`, [live, JSON.stringify([{ source_node_id: drawing }])]);
    await seedQ(`DELETE FROM outbox WHERE workspace_id=$1 AND effect_kind='site_rebuild'`, [WS]);
    await websiteModule.nodeHooks!.lifecycleCommitted!({ workspaceId: WS, actor: owner, nodeIds: [drawing], change: "trashed" } as never);
    expect((await q(`SELECT 1 FROM outbox WHERE workspace_id=$1 AND effect_kind='site_rebuild'`, [WS])).rowCount).toBe(1);
  });

  it("editions stamped in the same instant: republishing the site pushes the live edition", async () => {
    const ids = await tiedEditions();
    const live = ids[ids.length - 1]!;
    await seedQ(`DELETE FROM outbox WHERE workspace_id=$1`, [WS]);
    expect(await republishSite(WS, owner)).toBe(true);
    const pushed = (await q<{ s: string }>(`SELECT DISTINCT coalesce(payload->>'snapshotId', payload->>'snapshot_id') AS s FROM outbox WHERE workspace_id=$1 AND effect_kind IN ('site_bundle','pages_push')`, [WS])).rows.map(r => r.s);
    expect(pushed).toEqual([live]);
  });
});
