// A published handwriting page (`ink-<sha256>.svg`, generated_media) outlives the note that published it when a stored publish
// snapshot of another note still names the file (services/purgedContent.ts forgetUnreferencedMedia keeps it). It must stay a
// record: a file with no record falls to the rule for files from before migration 090 — "any signed-in member reads it" — which
// would hand the page of a restricted note to people outside its space.
//   * the note is deleted for good: its record stays, with no note (its publisher alone reads it, as before migration 344);
//   * no other note takes it over, of the same space or another;
//   * the publisher alone reads a page no note names now.
// SAFETY: only runs against a *_test database; skips otherwise.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Hono } from "hono";
import { randomBytes } from "node:crypto";
import { apiOnError } from "../httpError.js";
import { getWorkspaceId, pool, q } from "../db.js";
import nodeRouter from "../routes/nodes.js";
import { storeGeneratedMedia } from "../services/media.js";
import { canReadMedia } from "../services/mediaAccess.js";
import { mediaFiles } from "../services/mediaFiles.js";
import { mediaUpload } from "../services/mediaOwners.js";
import { recordSnapshotMedia } from "../services/snapshotMedia.js";
import { sha256Hex } from "../utils.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { makeSpace } from "./helpers/spaceFixtures.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { seedQ } from "./helpers/seedQ.js";

registerShippedModules();

function appFor(actor: ActorCtx) {
  const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
  app.onError(apiOnError);
  app.use("*", async (c, next) => { c.set("actor", actor); await next(); });
  app.route("/api/nodes", nodeRouter);
  return app;
}
const json = (method: string, body?: unknown) => ({ method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

describe.skipIf(!isTestDatabase())("a handwriting page whose note is deleted for good", () => {
  let ws = "";
  const stamp = Date.now();
  // Alice owns the workspace (only a manager of a space deletes for good) and publishes. Bob reads what Alice's space and his own share;
  // Carol is in neither space.
  const alice: ActorCtx = { id: "", name: "Alice", role: "admin", type: "human" };
  const bob: ActorCtx = { id: "", name: "Bob", role: "editor", type: "human" };
  const carol: ActorCtx = { id: "", name: "Carol", role: "editor", type: "human" };
  let aliceSpace = "";
  let bobSpace = "";
  let sharedSpace = "";
  const files: string[] = [];
  const snapshots: string[] = [];

  const create = async (title: string, spaceId: string, by: ActorCtx = alice) => {
    const res = await appFor(by).request("/api/nodes", json("POST", { title: `GMP ${title} ${stamp}`, markdown: "", space_id: spaceId }));
    expect(res.status).toBe(201);
    return (await res.json() as { id: string }).id;
  };
  /** What a publish does for a handwriting note: the page file recorded as the note's, and a stored snapshot naming it. */
  const page = async (file: string, firstNote: string, ...named: string[]) => {
    await storeGeneratedMedia({ workspaceId: ws, filename: file, render: () => `<svg xmlns="http://www.w3.org/2000/svg"><!-- ${file} --></svg>`, ownerNodeId: firstNote, uploaderActorId: alice.id });
    const payload = { nodes: named.map((id) => ({ id, markdown: `![](/api/media/${file})` })) };
    const snapshot = (await q<{ id: string }>(`INSERT INTO publish_snapshots (workspace_id, title, event_cursor, payload) VALUES ($1, 'site', 0, $2::jsonb) RETURNING id::text`, [ws, JSON.stringify(payload)])).rows[0]!.id;
    await recordSnapshotMedia(snapshot, payload);
    snapshots.push(snapshot);
  };
  const purge = async (id: string) => {
    expect((await appFor(alice).request(`/api/nodes/${id}`, json("DELETE"))).status).toBe(200);
    const preview = await appFor(alice).request(`/api/nodes/${id}/purge-preview`);
    const plan = await preview.json() as { ids: string[] };
    if (!Array.isArray(plan.ids)) throw new Error(`preview ${preview.status} ${JSON.stringify(plan)}`);
    const res = await appFor(alice).request(`/api/nodes/${id}/purge`, json("POST", { expected_ids: plan.ids }));
    expect(res.status, await res.clone().text()).toBe(200);
  };
  const newFile = () => { const file = `ink-${randomBytes(32).toString("hex")}.svg`; files.push(file); return file; };
  const recorded = async (file: string) => (await q<{ node_id: string | null }>(`SELECT node_id::text FROM generated_media WHERE filename = $1`, [file])).rows;

  beforeAll(async () => {
    await q(`INSERT INTO workspaces (name, slug) VALUES ('Test', 'default') ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name`);
    ws = await getWorkspaceId();
    for (const a of [alice, bob, carol]) Object.assign(a, await persistActor(ws, a));
    aliceSpace = await makeSpace(ws, `gmp-alice-${stamp}`, [{ id: alice.id, role: "editor" }]);
    bobSpace = await makeSpace(ws, `gmp-bob-${stamp}`, [{ id: bob.id, role: "editor" }]);
    sharedSpace = await makeSpace(ws, `gmp-shared-${stamp}`, [{ id: alice.id, role: "editor" }, { id: bob.id, role: "editor" }]);
  });

  afterAll(async () => {
    await seedQ(`DELETE FROM publish_snapshots WHERE id = ANY($1::uuid[])`, [snapshots]);
    await seedQ(`DELETE FROM generated_media WHERE filename = ANY($1::text[])`, [files]);
    await seedQ(`DELETE FROM content_nodes WHERE workspace_id = $1 AND title LIKE $2`, [ws, `GMP %${stamp}%`]);
    for (const file of files) await mediaFiles().remove(file);
    await pool.end();
  });

  it("two notes publish the same page and the first is deleted for good: someone outside its space still cannot read it", async () => {
    const file = newFile();
    const first = await create("first", sharedSpace);
    const second = await create("second", sharedSpace);
    await page(file, first, first, second);
    // one record per file, the first publisher's note; Carol is in no space that has either note
    expect(await recorded(file)).toEqual([{ node_id: first }]);
    expect(await canReadMedia(carol, file, ws)).toBe(false);

    await purge(first);

    // the file stays (the snapshot still names it for the second note) and nobody outside the space reads it
    expect(await mediaFiles().info(file)).not.toBeNull();
    expect(await canReadMedia(carol, file, ws)).toBe(false);
    expect(await canReadMedia(null, file, ws)).toBe(false);
    // the record stays with no note: the one who published it still reads it, nobody else is handed it
    expect(await recorded(file)).toEqual([{ node_id: null }]);
    expect(await canReadMedia(alice, file, ws)).toBe(true);
    expect(await canReadMedia(bob, file, ws)).toBe(false);
  });

  it("a note of another space that still names the page does not take it over", async () => {
    const file = newFile();
    const first = await create("owner", aliceSpace);
    const second = await create("heir", bobSpace, bob);
    await page(file, first, first, second);
    // while the first note is here it decides: Bob does not read the page, whoever else names it
    expect(await canReadMedia(bob, file, ws)).toBe(false);

    await purge(first);

    expect(await recorded(file)).toEqual([{ node_id: null }]);
    expect((await mediaUpload(ws, file))?.nodeId).toBeNull();
    expect(await canReadMedia(bob, file, ws)).toBe(false);
    expect(await canReadMedia(alice, file, ws)).toBe(true);
    expect(await canReadMedia(carol, file, ws)).toBe(false);
    expect(await canReadMedia(null, file, ws)).toBe(false);
  });

  it("a page nothing but a saved version names after its only note is gone: its publisher alone reads it", async () => {
    const file = newFile();
    const only = await create("only", aliceSpace);
    await page(file, only, only);
    // a saved version of some other note keeps the file, as in services/purgedContent.ts: the file stays, no note names it
    const version = `kept ![](/api/media/${file})`;
    const hash = sha256Hex(version);
    await q(`INSERT INTO blobs (hash, content, size_bytes) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [hash, version, Buffer.byteLength(version)]);
    try {
      await purge(only);
      expect(await mediaFiles().info(file)).not.toBeNull();
      expect(await canReadMedia(carol, file, ws)).toBe(false);
      expect(await canReadMedia(bob, file, ws)).toBe(false);
      expect(await canReadMedia(alice, file, ws)).toBe(true);
      expect(await recorded(file)).toEqual([{ node_id: null }]);
    } finally {
      await seedQ(`DELETE FROM blobs WHERE hash = $1`, [hash]);
    }
  });
});
