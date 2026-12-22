// A permanent delete that arrives from another node (a change bundle: spine/stampedImport.ts applyChangeBundle) hands the deleted note's uploaded file over by
// the same rule as one made here (services/purgedContent.ts forgetUnreferencedMedia, reached through nodeTrash.ts purgedContent): only to the oldest note of the
// deleted note's own space that still names it, else the file is released (media_uploads.released_at) and a later save of a note of another space that names its
// address claims nothing (services/mediaOwners.ts). purgeMediaHandover.integration.test.ts runs the rule on one node; this runs it on the node that RECEIVES the
// delete, two whole databases (PGlite each, or a database of the `_test` server on a real Postgres). `media_uploads` is not carried between nodes
// (spine/syncClasses.json: separate), so each node keeps its own record of an uploaded file and decides at the delete it receives.
//
// SAFETY: node databases (a PGlite each, or a database of the test server on a real Postgres), closed after each test; only the files this test writes are removed.

import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import { apiOnError } from "../httpError.js";
import { q } from "../db.js";
import mediaRouter from "../routes/media.js";
import { MEDIA_DIR } from "../services/mediaStore.js";
import type { ActorCtx } from "../types.js";
import { admit, exchange, markWorld, peerOf } from "./helpers/stampedBundleWorld.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { seedQ } from "./helpers/seedQ.js";
import { setModulesOn } from "./helpers/setModulesOn.js";
import { buildSourceWorld, capture, fillFrom, openNode } from "./helpers/stampedWorld.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const open: RealNode[] = [];
const written: string[] = [];
afterEach(async () => {
  for (const n of open.splice(0)) await n.close().catch(() => undefined);
  for (const file of written.splice(0)) rmSync(join(MEDIA_DIR, file), { force: true });
});

/** A source A and a receiver B that joined from A's snapshot and admits A; every module on. */
async function twoPeers() {
  const na = await openNode("a"), nb = await openNode("b");
  open.push(na, nb);
  const world = await buildSourceWorld(na);
  const a = peerOf("A", na, world);
  await markWorld(a);
  await fillFrom(nb, world, await capture(na, world, 12_000));
  const b = peerOf("B", nb, world);
  await admit(b, a);
  for (const p of [a, b]) await onNode(p.node, () => setModulesOn(p.ws, null));
  return { a, b, world };
}

/** What `who` (null: a visitor) is told for the file, on the node this runs in. */
async function reads(who: ActorCtx | null, file: string): Promise<number> {
  const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
  app.onError(apiOnError);
  app.use("*", async (c, next) => { c.set("actor", who); await next(); });
  app.route("/api/media", mediaRouter);
  return (await app.request(`/api/media/${file}`)).status;
}

describe.runIf(isTestDb)("a permanent delete received from another node hands an uploaded file over only inside the deleted note's space", () => {
  /** On A: a note of space A that owns the file's address, and these notes naming it (space A: `same`, space B: `elsewhere`). Both nodes hold them. On B: the upload
   *  record the node that received the upload keeps, owned by that first note. Then A deletes the first note for good and B takes it. */
  async function deleteArrives(names: { same: boolean }) {
    const { a, b, world } = await twoPeers();
    const file = `${randomBytes(16).toString("hex")}.pdf`;
    mkdirSync(MEDIA_DIR, { recursive: true });
    writeFileSync(join(MEDIA_DIR, file), `%PDF-1.4 ${randomUUID()}`);
    written.push(file);
    const url = `/api/media/${file}`;
    const first = randomUUID(), elsewhere = randomUUID(), same = randomUUID();
    await onNode(a.node, async () => {
      await a.call("POST", "/api/nodes", { id: first, title: "Owns the file", markdown: `[doc](${url})`, space_id: world.spaceA });
      await a.call("POST", "/api/nodes", { id: elsewhere, title: "Names it from space B", markdown: `[doc](${url})`, space_id: world.spaceB });
      if (names.same) {
        await a.call("POST", "/api/nodes", { id: same, title: "Names it from space A", markdown: `[doc](${url})`, space_id: world.spaceA });
        // The friend (a reader of space B, not the uploader) is a reader of space A too in this case: people arrive by joining, so they are made before it.
        await seedQ(`INSERT INTO space_members (space_id, actor_id, permission) VALUES ($1, $2, 'view') ON CONFLICT DO NOTHING`, [world.spaceA, world.friend.id]);
      }
    });
    await exchange(a, b);
    await onNode(b.node, () => seedQ(`INSERT INTO media_uploads (filename, workspace_id, uploader_actor_id, node_id) VALUES ($1,$2,$3,$4)`, [file, b.ws, b.owner.id, first]));
    await onNode(a.node, async () => {
      await a.call("DELETE", `/api/nodes/${first}`);
      await a.call("POST", `/api/nodes/${first}/purge`, { expected_ids: [first] });
    });
    await exchange(a, b);
    const record = () => onNode(b.node, async () => (await q<{ node_id: string | null; released: boolean }>(
      `SELECT node_id::text, released_at IS NOT NULL AS released FROM media_uploads WHERE filename = $1`, [file])).rows);
    return { a, b, world, file, url, ids: { first, elsewhere, same }, record };
  }

  it("a file named only by a note of another space is released on the receiving node, and the saves that follow there claim nothing", async () => {
    const { b, world, file, url, ids, record } = await deleteArrives({ same: false });
    expect(await onNode(b.node, () => q(`SELECT 1 FROM content_nodes WHERE id = $1`, [ids.first])).then((r) => r.rows), "the delete reached B").toEqual([]);
    expect(await record()).toEqual([{ node_id: null, released: true }]);
    // The uploader reads it; the reader of space B (who may have seen the address) and a visitor do not.
    expect(await onNode(b.node, () => reads(b.owner, file))).toBe(200);
    expect(await onNode(b.node, () => reads(world.friend, file))).toBe(404);
    expect(await onNode(b.node, () => reads(null, file))).toBe(404);

    // The note of space B is saved again on B with its address still in it, and a new note of B names it: nothing is claimed.
    await onNode(b.node, async () => {
      await b.call("PATCH", `/api/nodes/${ids.elsewhere}`, { markdown: `[doc](${url}) edited` });
      await b.call("POST", "/api/nodes", { id: randomUUID(), title: "A later note of B", markdown: `[doc](${url})`, space_id: world.spaceB });
    });
    expect(await record()).toEqual([{ node_id: null, released: true }]);
    expect(await onNode(b.node, () => reads(world.friend, file))).toBe(404);
    expect(await onNode(b.node, () => reads(null, file))).toBe(404);
    expect(await onNode(b.node, () => reads(b.owner, file))).toBe(200);
  }, 300_000);

  it("a file also named by a note of the deleted note's own space goes to that note, and a visitor still gets nothing", async () => {
    const { b, world, file, ids, record } = await deleteArrives({ same: true });
    expect(await record()).toEqual([{ node_id: ids.same, released: false }]);
    // A reader of space A who did not upload it keeps reading it (the friend is one here), and so does the uploader; a visitor does not.
    expect(await onNode(b.node, () => reads(world.friend, file))).toBe(200);
    expect(await onNode(b.node, () => reads(b.owner, file))).toBe(200);
    expect(await onNode(b.node, () => reads(null, file))).toBe(404);
  }, 300_000);
});
