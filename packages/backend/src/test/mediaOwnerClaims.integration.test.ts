// Audit D56: one rule decides who owns an uploaded file — the first note saved
// with a reference to it, wherever the reference is, until a permanent delete
// hands it on (services/mediaOwners.ts: the latest claim whose note is here).
// Before, only a title or body claimed: a cover uploaded into a media field of
// a note in a private space stayed unclaimed, so the next body save that
// pasted its URL — in a shared space — claimed it for that space; and an
// attribute-only file went to the OLDEST note referencing it, so adding the URL
// to an older note of one's own handed that note the file.
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Hono } from "hono";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { apiOnError } from "../httpError.js";
import { getWorkspaceId, pool, q, withTransaction } from "../db.js";
import nodeRouter from "../routes/nodes.js";
import { canReadMedia } from "../services/mediaAccess.js";
import { anonymousMediaOwners } from "../services/mediaOwners.js";
import { purgeDeleted, trashNode } from "../services/nodeTrash.js";
import { moveToSpace } from "../services/spaces.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { setWorkspaceOwner } from "./helpers/setOwner.js";
import { makeSpace } from "./helpers/spaceFixtures.js";
import { makeRng } from "./helpers/distSim/rng.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { seedQ } from "./helpers/seedQ.js";
import { ensureConfigNode, setSiteConfig, setChrome } from "./helpers/siteConfigFixture.js";
import { seedUpload, uploadOwner, uploadRows } from "./helpers/mediaRecords.js";

registerShippedModules();

function appFor(actor: ActorCtx) {
  const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
  app.onError(apiOnError);
  app.use("*", async (c, next) => { c.set("actor", actor); await next(); });
  app.route("/api/nodes", nodeRouter);
  return app;
}
const json = (method: string, body: unknown) => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe.skipIf(!isTestDatabase())("D56: every reference claims an upload, first one wins", () => {
  let ws = "";
  let defaultSpace = "";
  let privateSpace = "";
  const stamp = Date.now();
  // Alice and Bob share a private space; Carol is only in the default one.
  const alice: ActorCtx = { id: "", name: "Alice", role: "editor", type: "human" };
  const bob: ActorCtx = { id: "", name: "Bob", role: "editor", type: "human" };
  const carol: ActorCtx = { id: "", name: "Carol", role: "editor", type: "human" };

  const uploaded = async (by: ActorCtx, name: string) => {
    const file = `${stamp}${name}.webp`;
    await seedUpload(file, ws, by.id);
    return file;
  };
  const owner = async (file: string) =>
    (await uploadOwner(file)) ?? null;
  const create = async (by: ActorCtx, title: string, body: Record<string, unknown> = {}) => {
    const res = await appFor(by).request("/api/nodes", json("POST", { title: `MOC ${title} ${stamp}`, markdown: "", ...body }));
    expect(res.status).toBe(201);
    return (await res.json() as { id: string }).id;
  };
  const setAttribute = async (by: ActorCtx, nodeId: string, key: string, value: string) =>
    expect((await appFor(by).request(`/api/nodes/${nodeId}/attributes/${key}`, json("PUT", { value }))).status).toBe(200);

  beforeAll(async () => {
    await q(`INSERT INTO workspaces (name, slug) VALUES ('Test', 'default') ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name`);
    ws = await getWorkspaceId();
    for (const a of [alice, bob, carol]) Object.assign(a, await persistActor(ws, a));
    // Alice owns the workspace, as she does on a fresh database (the first person): deleting for good and moving between
    // spaces are the owner's. On a shared database another test file's person may own it otherwise.
    await setWorkspaceOwner(ws, alice.id);
    defaultSpace = (await q<{ id: string }>(`SELECT id::text FROM spaces WHERE workspace_id = $1 AND is_default`, [ws])).rows[0]!.id;
    privateSpace = await makeSpace(ws, `moc-private-${stamp}`, [{ id: alice.id, role: "editor" }, { id: bob.id, role: "editor" }]);
  });

  afterAll(async () => {
    await seedQ(`DELETE FROM content_nodes WHERE workspace_id = $1 AND title LIKE $2`, [ws, `MOC %${stamp}%`]);
    await pool.end();
  });

  it("a cover uploaded into a private note's media field stays private when a reader pastes it into a shared note", async () => {
    const file = await uploaded(alice, "-cover");
    const cover = await create(alice, "private cover", { space_id: privateSpace });
    await setAttribute(alice, cover, "cover", `/api/media/${file}`);
    expect(await owner(file)).toBe(cover);

    // Bob can read the cover note, so he has seen the URL; he pastes it into a
    // note in the space everyone shares.
    const shared = await create(bob, "shared paste", { space_id: defaultSpace, markdown: `![](/api/media/${file})` });
    expect((await appFor(bob).request(`/api/nodes/${shared}`, json("PATCH", { markdown: `again ![](/api/media/${file})` }))).status).toBe(200);

    expect(await owner(file)).toBe(cover);
    expect(await anonymousMediaOwners(ws, file)).toEqual([cover]);
    expect(await canReadMedia(carol, file, ws)).toBe(false);
    expect(await canReadMedia(null, file, ws)).toBe(false);
    expect(await canReadMedia(bob, file, ws)).toBe(true);
    expect(await canReadMedia(alice, file, ws)).toBe(true);
  });

  it("an attribute-first file is its note's; adding the URL to an attribute of an older note changes nothing", async () => {
    // Carol's note is the older one, in the space everyone shares.
    const older = await create(carol, "older", { space_id: defaultSpace });
    await seedQ(`UPDATE content_nodes SET created_at = now() - interval '1 day' WHERE id = $1`, [older]);
    const file = await uploaded(alice, "-field");
    const field = await create(alice, "field", { space_id: privateSpace });
    await setAttribute(alice, field, "photo", `/api/media/${file}`);
    expect(await owner(file)).toBe(field);

    await setAttribute(carol, older, "photo", `/api/media/${file}`);
    expect(await owner(file)).toBe(field);
    expect(await canReadMedia(carol, file, ws)).toBe(false);
  });

  it("a note created with a media attribute owns the file", async () => {
    const file = await uploaded(alice, "-created");
    const note = await create(alice, "created with", { space_id: privateSpace, attributes: [{ key: "pdf_url", value: `/api/media/${file}` }] });
    expect(await owner(file)).toBe(note);
    expect(await canReadMedia(carol, file, ws)).toBe(false);
  });

  it("a page design (presentation) claims its upload", async () => {
    const file = await uploaded(alice, "-design");
    const page = await create(alice, "design", { space_id: privateSpace });
    const presentation = { blocks: [{ type: "hero", props: { image: `/api/media/${file}`, caption: "x\n/api/media/never-uploaded.webp" } }] };
    expect((await appFor(alice).request(`/api/nodes/${page}`, json("PATCH", { presentation }))).status).toBe(200);
    expect(await owner(file)).toBe(page);

    await create(carol, "design paste", { space_id: defaultSpace, markdown: `![](/api/media/${file})` });
    expect(await owner(file)).toBe(page);
    expect(await canReadMedia(carol, file, ws)).toBe(false);
  });

  it("the site's logo and chrome uploads belong to the config note", async () => {
    // A workspace of its own: whether Carol reads the logo depends on whether
    // the workspace's site is published, and the shared default workspace may
    // hold another test's live site.
    const site = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('MOC site', $1) RETURNING id::text`, [`moc-${randomUUID()}`])).rows[0]!.id;
    const siteAlice = await persistActor(site, { id: "", name: "Alice", role: "editor", type: "human" });
    const siteCarol = await persistActor(site, { id: "", name: "Carol", role: "editor", type: "human" });
    const upload = async (name: string) => {
      const file = `${stamp}${name}.webp`;
      await seedUpload(file, site, siteAlice.id);
      return file;
    };
    const configId = await ensureConfigNode(site);
    const logo = await upload("-logo");
    const hero = await upload("-hero");
    await setSiteConfig(site, { logo: `/api/media/${logo}` });
    await setChrome(site, { header: [{ type: "hero", props: { image: `/api/media/${hero}` } }] });
    expect(await owner(logo)).toBe(configId);
    expect(await owner(hero)).toBe(configId);
    // The uploader still previews them (the config note itself is no member's note).
    expect(await canReadMedia(siteAlice, logo, site)).toBe(true);
    expect(await canReadMedia(siteCarol, logo, site)).toBe(false);
  });

  it("an unclaimed upload is its uploader's alone, whatever notes reference it", async () => {
    // Written past every claiming path (as a note whose owner was deleted for
    // good leaves it): the oldest reference no longer decides for an upload.
    const file = await uploaded(alice, "-unclaimed");
    await seedQ(`INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown, space_id, created_at)
             VALUES ($1, 'manual', 'content', $2, $2, $3, $4, now() - interval '2 days')`,
      [ws, `MOC raw ${stamp}`, `![](/api/media/${file})`, defaultSpace]);
    expect(await owner(file)).toBeNull();
    // The site rule (publish preview, pages push) agrees: no note decides.
    expect(await anonymousMediaOwners(ws, file)).toEqual([]);
    expect(await canReadMedia(carol, file, ws)).toBe(false);
    expect(await canReadMedia(null, file, ws)).toBe(false);
    expect(await canReadMedia(alice, file, ws)).toBe(true);
  });

  // A note deleted for good keeps its claim row (claims are append-only). When a note with the same id comes back — a backup
  // restore into another space, or a create that names the old id — it must not take the file back from the note the purge
  // handed it to, nor bring a released file an owner again.
  const deleteForGood = async (nodeId: string) => { await trashNode(alice, ws, nodeId); await purgeDeleted(alice, ws, nodeId, { expected: [nodeId] }); };
  const recreate = async (by: ActorCtx, id: string, space: string, markdown = "") => {
    const res = await appFor(by).request("/api/nodes", json("POST", { id, title: `MOC back ${stamp} ${randomUUID()}`, markdown, space_id: space }));
    expect(res.status, await res.clone().text()).toBe(201);
  };

  it("a note deleted for good and brought back with its id into a space Carol reads does not take the file from the note it was handed to", async () => {
    const file = await uploaded(alice, "-handed");
    const first = await create(alice, "handed first", { space_id: privateSpace, markdown: `![](/api/media/${file})` });
    const other = await create(alice, "handed other", { space_id: privateSpace, markdown: `![](/api/media/${file})` });
    expect(await owner(file)).toBe(first);
    await deleteForGood(first);
    expect(await owner(file)).toBe(other);
    // as a backup restored into the space everyone shares would bring it back
    await recreate(alice, first, defaultSpace, `![](/api/media/${file})`);
    expect(await owner(file)).toBe(other);
    expect(await canReadMedia(bob, file, ws)).toBe(true);
    expect(await canReadMedia(carol, file, ws)).toBe(false);
    expect(await anonymousMediaOwners(ws, file)).toEqual([other]);
  });

  it("Carol creating a note with the deleted note's id, without naming the file, gets nothing", async () => {
    const file = await uploaded(alice, "-taken-id");
    const first = await create(alice, "taken id first", { space_id: privateSpace, markdown: `![](/api/media/${file})` });
    await create(alice, "taken id other", { space_id: privateSpace, markdown: `![](/api/media/${file})` });
    await deleteForGood(first);
    await recreate(carol, first, defaultSpace);
    expect(await canReadMedia(bob, file, ws)).toBe(true);
    expect(await canReadMedia(carol, file, ws)).toBe(false);
  });

  it("a released upload stays nobody's when a note with the old claiming id comes back", async () => {
    const file = await uploaded(alice, "-released-back");
    const only = await create(alice, "released only", { space_id: privateSpace, markdown: `![](/api/media/${file})` });
    // Carol's paste in another space keeps the bytes, but the purge hands nothing to another space: the file is released
    await create(carol, "released paste", { space_id: defaultSpace, markdown: `![](/api/media/${file})` });
    await deleteForGood(only);
    expect(await uploadRows(file)).toEqual([{ node_id: null, released: true }]);
    await recreate(carol, only, defaultSpace);
    expect(await owner(file)).toBeNull();
    expect(await canReadMedia(carol, file, ws)).toBe(false);
    expect(await canReadMedia(null, file, ws)).toBe(false);
    expect(await anonymousMediaOwners(ws, file)).toEqual([]);
  });

  it("a note brought back with its id into another space does not get the file when the note it was handed to is deleted for good too", async () => {
    const file = await uploaded(alice, "-handed-twice");
    const first = await create(alice, "twice first", { space_id: privateSpace, markdown: `![](/api/media/${file})` });
    const other = await create(alice, "twice other", { space_id: privateSpace, markdown: `![](/api/media/${file})` });
    await deleteForGood(first);
    expect(await owner(file)).toBe(other);
    await recreate(alice, first, defaultSpace, `![](/api/media/${file})`);
    await deleteForGood(other);
    // no note of the private space names it any more: released, not given to the note that came back
    expect(await uploadRows(file)).toEqual([{ node_id: null, released: true }]);
    expect(await canReadMedia(carol, file, ws)).toBe(false);
    expect(await canReadMedia(null, file, ws)).toBe(false);
    expect(await anonymousMediaOwners(ws, file)).toEqual([]);
  });

  it("knowing a deleted note's id gets nothing when the note it was handed to goes too: the next note of its space takes it", async () => {
    const file = await uploaded(alice, "-handed-on");
    const first = await create(alice, "on first", { space_id: privateSpace, markdown: `![](/api/media/${file})` });
    const other = await create(alice, "on other", { space_id: privateSpace, markdown: `![](/api/media/${file})` });
    await deleteForGood(first);
    // pasted while `other` owns it, so this note has no claim of its own
    const later = await create(bob, "on later", { space_id: privateSpace, markdown: `![](/api/media/${file})` });
    await recreate(carol, first, defaultSpace);
    await deleteForGood(other);
    expect(await owner(file)).toBe(later);
    expect(await canReadMedia(bob, file, ws)).toBe(true);
    expect(await canReadMedia(carol, file, ws)).toBe(false);
    expect(await anonymousMediaOwners(ws, file)).toEqual([later]);
  });

  it("a note brought back with its id into the SAME space gets nothing when the note it was handed to goes: the file is released", async () => {
    // The hand-over would claim the file for the note that came back, but that note already has a claim (the primary key is
    // workspace, file, note), so the claim is skipped and the file is released: fewer readers than before, never more.
    const file = await uploaded(alice, "-same-space");
    const first = await create(alice, "same first", { space_id: privateSpace, markdown: `![](/api/media/${file})` });
    const other = await create(alice, "same other", { space_id: privateSpace, markdown: `![](/api/media/${file})` });
    await deleteForGood(first);
    expect(await owner(file)).toBe(other);
    await recreate(alice, first, privateSpace, `![](/api/media/${file})`);
    await deleteForGood(other);
    expect(await uploadRows(file)).toEqual([{ node_id: null, released: true }]);
    expect(await canReadMedia(bob, file, ws)).toBe(false);
    expect(await canReadMedia(alice, file, ws)).toBe(true); // its uploader
    expect(await anonymousMediaOwners(ws, file)).toEqual([]);
    // and no later save claims it, in whatever space
    await create(carol, "same paste", { space_id: defaultSpace, markdown: `![](/api/media/${file})` });
    expect(await owner(file)).toBeNull();
    expect(await canReadMedia(carol, file, ws)).toBe(false);
  });

  // Deletes for good, notes coming back with their old id, moves between spaces and pastes, at random. After every step
  // nobody reads the file who would not read it under the rule before the claims table (one owner column: a save claims it
  // while nobody owns it and it is not released; a purge of the owner hands it to the oldest note of the same space naming
  // it, else releases it; a note coming back with its id is a new note). Fewer readers is allowed (the same-space case
  // above); more is a leak. Visitors: the notes the site asks about (anonymousMediaOwners) are at most the model's owner.
  // More seeds: ONDEN_MEDIA_OWNER_SEEDS=<first>:<count>.
  const [firstSeed, seedCount] = (process.env.ONDEN_MEDIA_OWNER_SEEDS ?? "8100:12").split(":").map(Number) as [number, number];
  for (const seed of Array.from({ length: seedCount }, (_, i) => firstSeed + i)) {
    it(`random deletes, returns, moves and pastes never let more people read the file than before (seed ${seed})`, async () => {
      const rng = makeRng(seed);
      const file = await uploaded(alice, `-random-${seed}`);
      // Alice's own space: a note there keeps the file on disk whatever is deleted, and is never deleted or moved.
      const keeper = await makeSpace(ws, `moc-keeper-${stamp}-${seed}`, [{ id: alice.id, role: "editor" }]);
      type ModelNote = { id: string; space: string; names: boolean; order: number };
      const live = new Map<string, ModelNote>();
      const gone: string[] = [];
      let order = 0;
      let modelOwner: string | null = null;
      let released = false;
      const members = new Map([[privateSpace, [alice, bob]], [defaultSpace, [alice, bob, carol]]]);
      const spaces = [privateSpace, defaultSpace];
      const saved = (id: string, space: string, names: boolean) => {
        live.set(id, { id, space, names, order: order++ });
        if (names && modelOwner === null && !released) modelOwner = id;
      };
      const ref = `![](/api/media/${file})`;

      saved(await create(alice, `r${seed} first`, { space_id: privateSpace, markdown: ref }), privateSpace, true);
      await create(alice, `r${seed} keeper`, { space_id: keeper, markdown: ref });
      const log: string[] = [];
      for (let step = 0; step < 18; step++) {
        const notes = [...live.values()].sort((a, b) => a.order - b.order);
        const roll = rng.int(5);
        if (roll === 0 || notes.length === 0) {
          const space = rng.pick(spaces);
          const by = rng.pick(members.get(space)!);
          const names = rng.chance(0.8);
          log.push(`paste ${by.name} ${space === privateSpace ? "private" : "shared"} ${names}`);
          saved(await create(by, `r${seed} s${step}`, { space_id: space, markdown: names ? ref : "" }), space, names);
        } else if (roll === 1) {
          const note = rng.pick(notes);
          log.push(`name in #${note.order}`);
          expect((await appFor(alice).request(`/api/nodes/${note.id}`, json("PATCH", { markdown: `s${step} ${ref}` }))).status).toBe(200);
          note.names = true;
          if (modelOwner === null && !released) modelOwner = note.id;
        } else if (roll === 2) {
          const note = rng.pick(notes);
          const to = note.space === privateSpace ? defaultSpace : privateSpace;
          log.push(`move #${note.order}`);
          await moveToSpace(alice, ws, note.id, to, null);
          note.space = to;
        } else if (roll === 3) {
          const note = rng.pick(notes);
          log.push(`delete #${note.order}`);
          await deleteForGood(note.id);
          live.delete(note.id);
          gone.push(note.id);
          if (modelOwner === note.id) {
            const heir = [...live.values()].filter((n) => n.space === note.space && n.names).sort((a, b) => a.order - b.order)[0];
            modelOwner = heir?.id ?? null;
            if (!heir) released = true;
          }
        } else {
          const back = gone.filter((id) => !live.has(id));
          if (back.length === 0) continue;
          const id = rng.pick(back);
          const space = rng.pick(spaces);
          const by = rng.pick(members.get(space)!);
          const names = rng.chance(0.5);
          log.push(`back ${by.name} ${space === privateSpace ? "private" : "shared"} ${names}`);
          await recreate(by, id, space, names ? ref : "");
          saved(id, space, names);
        }
        const modelReads = (actor: ActorCtx) => actor.id === alice.id
          || (modelOwner !== null && members.get(live.get(modelOwner)!.space)!.some((m) => m.id === actor.id));
        for (const actor of [bob, carol]) {
          if (await canReadMedia(actor, file, ws)) expect(modelReads(actor), `${actor.name} reads after ${log.join(", ")}`).toBe(true);
        }
        for (const site of await anonymousMediaOwners(ws, file)) expect(site, `site after ${log.join(", ")}`).toBe(modelOwner);
      }
    });
  }

  it("a file only another workspace holds is not readable here through a note that pastes its address, trashed or not", async () => {
    const elsewhere = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('MOC elsewhere', $1) RETURNING id::text`, [`moc-${randomUUID()}`])).rows[0]!.id;
    const owner = await persistActor(elsewhere, { id: "", name: "Owner", role: "editor", type: "human" });
    const theirs = `${stamp}-elsewhere.webp`;
    await seedUpload(theirs, elsewhere, owner.id);
    expect(await canReadMedia(carol, theirs, ws)).toBe(false);
    const paste = await create(carol, "foreign paste", { space_id: defaultSpace, markdown: `![](/api/media/${theirs})` });
    expect(await canReadMedia(carol, theirs, ws)).toBe(false);
    expect(await anonymousMediaOwners(ws, theirs)).toEqual([]);
    await trashNode(carol, ws, paste);
    expect(await canReadMedia(carol, theirs, ws)).toBe(false);
    expect(await anonymousMediaOwners(ws, theirs)).toEqual([]);

    // a file the other workspace imported (no upload record anywhere): the same
    const imported = `${randomBytes(16).toString("hex")}.png`;
    await seedQ(`INSERT INTO imported_media (workspace_id, actor_id, content_hash, extension, filename) VALUES ($1, $2, $3, '.png', $4)`,
      [elsewhere, owner.id, randomBytes(32).toString("hex"), imported]);
    expect(await canReadMedia(carol, imported, ws)).toBe(false);
    await create(carol, "foreign import paste", { space_id: defaultSpace, markdown: `![](/api/media/${imported})` });
    expect(await canReadMedia(carol, imported, ws)).toBe(false);
    expect(await anonymousMediaOwners(ws, imported)).toEqual([]);
  });

  it("migration 107 claims an unclaimed upload for the note that decided for it (oldest reference), and only unclaimed ones", async () => {
    const migration = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../db/migrations/107_media_owner_attributes.sql"), "utf8");
    const raw = async (title: string, age: string, markdown = "") => (await seedQ<{ id: string }>(
      `INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown, space_id, created_at)
       VALUES ($1, 'manual', 'content', $2, $2, $3, $4, now() - $5::interval) RETURNING id::text`,
      [ws, `MOC ${title} ${stamp}`, markdown, privateSpace, age])).rows[0]!.id;
    const viaAttribute = await uploaded(alice, "-m107-attr");
    const viaPresentation = await uploaded(alice, "-m107-pres");
    const alreadyClaimed = await uploaded(alice, "-m107-claimed");
    const nowhere = await uploaded(alice, "-m107-nowhere");

    const oldest = await raw("m107 oldest", "3 days");
    const newer = await raw("m107 newer", "1 day", `![](/api/media/${viaAttribute})`);
    await seedQ(`INSERT INTO node_attributes (workspace_id, node_id, key, value, source) VALUES ($1, $2, 'cover', $3, 'explicit')`,
      [ws, oldest, `/API/MEDIA/${viaAttribute.toUpperCase()}`]);
    const designed = await raw("m107 design", "2 days");
    await seedQ(`UPDATE content_nodes SET presentation = $2 WHERE id = $1`, [designed, JSON.stringify({ image: `/api/media/${viaPresentation}` })]);
    await seedQ(`UPDATE content_nodes SET markdown = $2 WHERE id = $1`, [oldest, `![](/api/media/${alreadyClaimed})`]);
    await q(`INSERT INTO media_claims (workspace_id, filename, node_id) VALUES ($1, $2, $3)`, [ws, alreadyClaimed, newer]);

    // The migration is a workspace-wide UPDATE: on the shared test database it
    // would scan (and claim) every other test's uploads too, and slow down as
    // the database grows. (CREATE TABLE AS takes no bind parameters; the
    // filenames and ids are this test's own.) Run its exact SQL against temporary copies of this
    // test's rows instead — a temp table shadows the public one of the same
    // name for unqualified references — and roll them away afterwards.
    const files = [viaAttribute, viaPresentation, alreadyClaimed, nowhere];
    const nodes = [oldest, newer, designed];
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      // media_uploads as it was before migration 344 replaced it with the catalog (media_files + media_claims)
      await client.query(`CREATE TEMP TABLE media_uploads ON COMMIT DROP AS
        SELECT f.filename, f.workspace_id, f.uploader_actor_id, f.created_at, c.node_id
          FROM public.media_files f LEFT JOIN public.media_claims c ON c.workspace_id = f.workspace_id AND c.filename = f.filename
         WHERE f.filename = ANY('{${files.join(",")}}'::text[])`);
      await client.query(`CREATE TEMP TABLE content_nodes ON COMMIT DROP AS
        SELECT * FROM public.content_nodes WHERE id = ANY('{${nodes.join(",")}}'::uuid[])`);
      await client.query(`CREATE TEMP TABLE node_attributes ON COMMIT DROP AS
        SELECT * FROM public.node_attributes WHERE node_id = ANY('{${nodes.join(",")}}'::uuid[])`);
      await client.query(migration);
      await client.query(migration); // idempotent
      const tempOwner = async (file: string) => (await client.query<{ node_id: string | null }>(
        `SELECT node_id::text FROM pg_temp.media_uploads WHERE filename = $1`, [file])).rows[0]?.node_id ?? null;
      expect(await tempOwner(viaAttribute)).toBe(oldest);
      expect(await tempOwner(viaPresentation)).toBe(designed);
      expect(await tempOwner(alreadyClaimed)).toBe(newer);
      expect(await tempOwner(nowhere)).toBeNull();
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });
});
