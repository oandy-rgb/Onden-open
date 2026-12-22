// Every note's `[[links]]` have their edges, whichever way the note was written (services/wikilinkEdges.ts): the edges a workspace holds after an import,
// a node made without text (a task, a tag) or a start-up pass over old data must be exactly the edges it holds after every note is saved once more
// (syncWikilinkEdges is a save's own derivation of a note's links). The reference is worked out on the same rows, so the comparison is "what a save
// would change": nothing.
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { q, withTransaction } from "../db.js";
import { apiOnError } from "../httpError.js";
import importRouter from "../modules/importers/routes.js";
import { importNotionDatabases } from "../modules/importers/notion/database.js";
import { createNote } from "../services/noteCreate.js";
import { createTaskNode } from "../services/tasksStore.js";
import { createTag } from "../services/tagHierarchy.js";
import { namingNotesFollow } from "../services/spaces.js";
import { trashNode } from "../services/nodeTrash.js";
import { awaitAllDispatchers } from "../services/dispatcherQueue.js";
import { deriveStaleNoteLinks, syncWikilinkEdges } from "../services/wikilinkEdges.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { seedQ } from "./helpers/seedQ.js";
import { makeRng } from "./helpers/distSim/rng.js";

registerShippedModules();

const enabled = isTestDatabase();
let ws = "";
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => ws }));
const owner: ActorCtx = { id: "every-write-owner", name: "Owner", type: "human", role: "admin" };
const MIGRATION_318 = readFileSync(join(import.meta.dirname, "..", "..", "db", "migrations", "318_note_links_derived_again.sql"), "utf8");

/** A workspace of its own for one case (the owner persisted in it), made the current one. */
async function freshWorkspace(name: string): Promise<string> {
  ws = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ($1, $2) RETURNING id::text`, [name, `every-write-${randomUUID()}`])).rows[0]!.id;
  Object.assign(owner, await persistActor(ws, { ...owner, id: "every-write-owner" }));
  return ws;
}

/** The wikilink edges of the workspace as `source title → target title`, sorted. */
async function edges(): Promise<string[]> {
  return (await q<{ s: string; t: string }>(
    `SELECT s.title AS s, t.title AS t FROM node_edges e JOIN content_nodes s ON s.id = e.source_node_id JOIN content_nodes t ON t.id = e.target_node_id
      WHERE e.workspace_id = $1 AND e.origin = 'wikilink' AND e.status = 'active'`, [ws])).rows.map((r) => `${r.s} → ${r.t}`).sort();
}

/** Every live note saved once more (its links derived by the save's own function), then the edges: what the workspace should already hold. */
async function edgesAfterResave(): Promise<string[]> {
  const notes = (await q<{ id: string; markdown: string | null }>(`SELECT id::text, markdown FROM content_nodes WHERE workspace_id = $1 AND deleted_at IS NULL ORDER BY id`, [ws])).rows;
  for (const note of notes) await withTransaction(() => syncWikilinkEdges(ws, note.id, note.markdown ?? ""));
  return edges();
}

async function postObsidian(files: Array<{ path: string; content: string }>) {
  const app = new Hono<{ Variables: { actor: ActorCtx } }>();
  app.onError(apiOnError);
  app.use("*", async (c, next) => { c.set("actor", owner); await next(); });
  app.route("/api/import", importRouter);
  const res = await app.request("/api/import/obsidian", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ upsert: true, source: { id: randomUUID(), name: "vault" }, files }) });
  expect(res.status, await res.clone().text()).toBe(200);
  await awaitAllDispatchers();
}

/** A vault whose notes link each other, each link written before the note it names is imported (in file order): a title, a slug, a heading
 *  and display text, an alias the later note declares in its frontmatter, a link back, and a name nothing has. */
const vault = (s: string) => [
  { path: `notes/Alpha ${s}.md`, content: `First, see [[Beta ${s}]] and [[gamma-${s}]].\n` },
  { path: `notes/Beta ${s}.md`, content: `Back to [[Alpha ${s}#Top|the start]], on to [[Nick ${s}]].\n` },
  { path: `other/Gamma ${s}.md`, content: `No links here.\n` },
  { path: `other/Delta ${s}.md`, content: `---\naliases: [Nick ${s}]\n---\nDelta links [[Alpha ${s}]] and [[Nobody ${s}]].\n` },
];

describe.skipIf(!enabled)("every note's [[links]] have their edges, whichever way it was written", () => {
  beforeAll(async () => { await freshWorkspace("Every write"); });
  afterAll(async () => { await awaitAllDispatchers(); });

  it("an Obsidian import, each link written before the note it names: the edges are those of every note saved again", async () => {
    await freshWorkspace("Obsidian import");
    const s = randomUUID().slice(0, 6);
    await postObsidian(vault(s));
    const imported = await edges();
    expect(imported).toEqual(await edgesAfterResave());
    expect(imported).toEqual([
      `Alpha ${s} → Beta ${s}`, `Alpha ${s} → Gamma ${s}`, `Beta ${s} → Alpha ${s}`, `Beta ${s} → Delta ${s}`, `Delta ${s} → Alpha ${s}`,
    ].sort());
  });

  it("the same vault imported in any order, in any number of batches, gives the same edges (seeded shuffle)", async () => {
    const seed = Number(process.env.PROPS_SEED ?? Math.floor(Math.random() * 2 ** 31));
    const rng = makeRng(seed);
    const s = randomUUID().slice(0, 6);
    const results: string[][] = [];
    for (let round = 0; round < 3; round++) {
      await freshWorkspace(`Shuffled ${round}`);
      const files = vault(s);
      for (let i = files.length - 1; i > 0; i--) { const j = rng.int(i + 1); [files[i], files[j]] = [files[j]!, files[i]!]; }
      for (let i = 0; i < files.length;) { const n = 1 + rng.int(files.length - i); await postObsidian(files.slice(i, i + n)); i += n; }
      const got = await edges();
      expect(got, `seed ${seed} (replay: PROPS_SEED=${seed})`).toEqual(await edgesAfterResave());
      results.push(got);
    }
    expect(results[1], `seed ${seed}`).toEqual(results[0]);
    expect(results[2], `seed ${seed}`).toEqual(results[0]);
  });

  it("a Notion database: a row's page links a row made after it", async () => {
    await freshWorkspace("Notion import");
    const s = randomUUID().slice(0, 6);
    const db = `Tasks ${s}`;
    await importNotionDatabases(ws, [{ path: `${db}.csv`, content: `Name,Status\nFirst ${s},Open\nSecond ${s},Open\n` }],
      [{ path: `${db}/First ${s}.md`, content: `# First ${s}\n\nafter this: [[Second ${s}]]\n` }], owner);
    await awaitAllDispatchers();
    const imported = await edges();
    expect(imported).toEqual(await edgesAfterResave());
    expect(imported).toEqual([`First ${s} → Second ${s}`]);
  });

  it("a task made after a note linked to its id (minted offline) is linked to at once", async () => {
    await freshWorkspace("Task by id");
    const id = randomUUID();
    const host = await createNote({ actor: owner, workspaceId: ws, title: "Plan", markdown: `do [[onden://node/${id}|this]]`, event: { uiContext: "test.everyWrite" } });
    await createTaskNode({ followNamingNotes: namingNotesFollow, workspaceId: ws, actor: owner, hostId: String(host.node.id), id, title: "This task" });
    expect(await edges()).toEqual(["Plan → This task"]);
    expect(await edges()).toEqual(await edgesAfterResave());
  });

  it("a tag made after a note wrote [[its name]] is linked to at once", async () => {
    await freshWorkspace("Tag by name");
    const s = randomUUID().slice(0, 6);
    await createNote({ actor: owner, workspaceId: ws, title: "Reading", markdown: `about [[Topic ${s}]]`, event: { uiContext: "test.everyWrite" } });
    await createTag({ actor: owner, workspaceId: ws, name: `Topic ${s}` });
    expect(await edges()).toEqual([`Reading → Topic ${s}`]);
    expect(await edges()).toEqual(await edgesAfterResave());
  });
});

describe.skipIf(!enabled)("the start-up pass gives old notes the links a save gives them", () => {
  afterAll(async () => { await awaitAllDispatchers(); });

  /** Notes linking each other, then their wikilink edges taken away with the link index left up to date: a note stored before every write derived
   *  its links (the start-up pass of migration 146 indexed it without its edges). Also an edge the text no longer gives, and a note in the trash. */
  async function oldWorkspace() {
    await freshWorkspace("Old notes");
    const s = randomUUID().slice(0, 6);
    const note = async (title: string, markdown: string) =>
      String((await createNote({ actor: owner, workspaceId: ws, title, markdown, event: { uiContext: "test.everyWrite" } })).node.id);
    await note(`A ${s}`, `[[B ${s}]] and [[c-${s}]]`);
    const b = await note(`B ${s}`, `back to [[A ${s}]]`);
    const c = await note(`C ${s}`, "plain");
    const trashed = await note(`T ${s}`, `[[A ${s}]] from the trash`);
    await trashNode(owner, ws, trashed);
    await awaitAllDispatchers();
    const expected = await edges();
    expect(expected).toEqual([`A ${s} → B ${s}`, `A ${s} → C ${s}`, `B ${s} → A ${s}`, `T ${s} → A ${s}`].sort());
    // the live notes lose their edges (the trashed one keeps its own: a note in the trash is not touched); B gets one its text does not give
    await seedQ(`DELETE FROM node_edges WHERE workspace_id = $1 AND origin = 'wikilink' AND source_node_id <> $2`, [ws, trashed]);
    await seedQ(`INSERT INTO node_edges (workspace_id, source_node_id, target_node_id, edge_type, status, origin) VALUES ($1, $2, $3, 'knowledge_link', 'active', 'wikilink')`, [ws, b, c]);
    expect(await q(`SELECT 1 FROM note_link_index WHERE workspace_id = $1 AND stale`, [ws])).toMatchObject({ rowCount: 0 });
    return { s, expected };
  }

  it("migration 318 marks them and the pass derives them: the edges a save gives, the trash untouched; a second run changes nothing", async () => {
    const { s, expected } = await oldWorkspace();
    expect(await edges()).toEqual([`B ${s} → C ${s}`, `T ${s} → A ${s}`]);
    await seedQ(MIGRATION_318);
    expect(await deriveStaleNoteLinks({ workspaceId: ws })).toBe(2); // A (its links) and B (an edge its text does not give); C has neither
    expect(await edges()).toEqual(expected);
    expect(expected).toEqual(await edgesAfterResave());
    // idempotent: nothing is stale any more, and running the migration's marking and the pass again leaves the same edges
    expect(await deriveStaleNoteLinks({ workspaceId: ws })).toBe(0);
    await seedQ(MIGRATION_318);
    await deriveStaleNoteLinks({ workspaceId: ws });
    expect(await edges()).toEqual(expected);
  });

  it("a note relinkTarget cannot relink costs only its own links in: the other notes of its batch still get theirs, and the pass ends", async () => {
    await freshWorkspace("Refused relink");
    const s = randomUUID().slice(0, 6);
    const source = await createNote({ actor: owner, workspaceId: ws, title: `Reader ${s}`, markdown: `see [[Refused ${s}]] and [[Later ${s}]]`, event: { uiContext: "test.everyWrite" } });
    const space = (await q<{ space_id: string }>(`SELECT space_id::text FROM content_nodes WHERE id = $1`, [source.node.id])).rows[0]!.space_id;
    // two notes inserted past every derivation (their index rows start stale), both named by the reader
    const raw = async (title: string) => (await seedQ<{ id: string }>(
      `INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown, space_id) VALUES ($1, 'manual', 'content', $2, $3, '', $4) RETURNING id::text`,
      [ws, title, `${title.toLowerCase().replace(/\s+/g, "-")}`, space])).rows[0]!.id;
    const refused = await raw(`Refused ${s}`);
    await raw(`Later ${s}`);
    expect(await edges()).toEqual([]);
    // No stored value makes a relink fail (a malformed `aliases` once did: aliasListNeverThrows.integration.test.ts), so the database refuses the edge into one note.
    await seedQ(`CREATE FUNCTION test_refuse_edge_${s}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused by the test'; END $$`);
    try {
      await seedQ(`CREATE TRIGGER test_refuse_edge_${s} BEFORE INSERT ON node_edges FOR EACH ROW WHEN (NEW.target_node_id = '${refused}') EXECUTE FUNCTION test_refuse_edge_${s}()`);
      await expect(deriveStaleNoteLinks({ workspaceId: ws })).resolves.toBeGreaterThan(0);
      expect(await edges()).toEqual([`Reader ${s} → Later ${s}`]);
    } finally {
      await seedQ(`DROP FUNCTION test_refuse_edge_${s}() CASCADE`);
    }
  });

  it("a note whose text was written past the derivation (its row went stale by the trigger) gets its links at the next start", async () => {
    await freshWorkspace("Bypassed write");
    const s = randomUUID().slice(0, 6);
    const target = await createNote({ actor: owner, workspaceId: ws, title: `Target ${s}`, markdown: "", event: { uiContext: "test.everyWrite" } });
    const source = await createNote({ actor: owner, workspaceId: ws, title: `Source ${s}`, markdown: "nothing yet", event: { uiContext: "test.everyWrite" } });
    // a writer that forgot the derivation: the text changes, no edge follows
    await seedQ(`UPDATE content_nodes SET markdown = $2 WHERE id = $1`, [source.node.id, `now [[Target ${s}]]`]);
    expect(await edges()).toEqual([]);
    expect(await deriveStaleNoteLinks({ workspaceId: ws })).toBeGreaterThan(0);
    expect(await edges()).toEqual([`Source ${s} → Target ${s}`]);
    expect(await edges()).toEqual(await edgesAfterResave());
    expect(target.node.id).toBeTruthy();
  });
});
