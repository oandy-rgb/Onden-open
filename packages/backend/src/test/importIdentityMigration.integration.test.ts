// Migration 251 (an import's identity travels): what it does to the rows a node held before it, and the read-only preview the owner runs on the production
// database first. The rows before are made as the importer made them then (source `derived`, the source named only on the creation event); the migration
// is run again on them (it is written to be run again: a fresh database runs it once, an upgraded one too) and a single server must see no difference:
// the same re-import finds the same notes, a value that was not an identity (no import made that note) stays none.
// Its own database (openNode): the source world's people are unique per database.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Hono } from "hono";
import { q, withTransaction } from "../db.js";
import { apiOnError } from "../httpError.js";
import importRouter from "../modules/importers/routes.js";
import { findImportedNotes, listImportSources } from "../modules/importers/shared/identity.js";
import type { ActorCtx } from "../types.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { buildSourceWorld, openNode } from "./helpers/stampedWorld.js";
import { setModulesOn } from "./helpers/setModulesOn.js";
import { seedQ } from "./helpers/seedQ.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

const MIGRATION = join(import.meta.dirname, "../../db/migrations/251_import_identity_travels.sql");

/** The preview query in the header: the comment lines after `-- Read-only preview` up to the line that is only `--   ;`. */
function preview(): string {
  const lines = readFileSync(MIGRATION, "utf8").split("\n");
  const from = lines.findIndex((l) => l.startsWith("-- Read-only preview"));
  const body: string[] = [];
  for (const l of lines.slice(from + 1)) { if (l.trim() === "--   ;") break; if (l.startsWith("--  ")) body.push(l.slice(4)); }
  return body.join("\n");
}

type Line = { part: string; n: string };
let node: RealNode;
let ws!: string;
let owner!: ActorCtx;
const PARTS = ["values that become source import", "notes and folders that get _import_source_id", "notes and folders that get _import_source_name",
  "_import_ values left derived (not on an import's creation)"];
/** The preview in a read-only transaction that is rolled back. */
const runPreview = (): Promise<Record<string, number>> => onNode(node, () => withTransaction(async () => {
  await q("SET TRANSACTION READ ONLY");
  const rows = (await q<Line>(preview())).rows;
  throw Object.assign(new Error("roll back"), { rows });
}).then(() => { throw new Error("the preview's transaction was not rolled back"); }, (e: { rows?: Line[] }) => {
  if (!e.rows) throw e;
  expect(e.rows.map((r) => r.part)).toEqual(PARTS);
  return Object.fromEntries(e.rows.map((r) => [r.part, Number(r.n)]));
}));

async function importVault(source: { id: string; name: string }, files: Array<{ path: string; content: string }>): Promise<{ imported: number }> {
  const server = new Hono<{ Variables: { actor: ActorCtx | null } }>();
  server.onError(apiOnError);
  server.use("*", async (c, next) => { c.set("actor", owner); await next(); });
  server.route("/api/import", importRouter);
  return onNode(node, async () => {
    const res = await server.request("/api/import/obsidian", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ source, files, upsert: true }) });
    if (res.status >= 300) throw new Error(`import → ${res.status}: ${await res.text()}`);
    return res.json() as Promise<{ imported: number }>;
  });
}

describe.skipIf(!isTestDatabase())("migration 251: an import's identity becomes values that travel", () => {
  beforeAll(async () => {
    node = await openNode("import-251");
    const world = await buildSourceWorld(node);
    ws = world.ws; owner = world.owner;
    await onNode(node, () => setModulesOn(ws, null));
  }, 300_000);
  afterAll(async () => { await node?.close().catch(() => undefined); });

  it("turns the rows an import made back then into values of source import, takes the source from the creation event, leaves a copy's value as it was; a re-import finds the same notes", async () => {
    const source = { id: randomUUID(), name: "Vault before 251" };
    const root = `pre251-${randomUUID().slice(0, 8)}`;
    const files = [{ path: `${root}/one.md`, content: "# one\n\ntext" }, { path: `${root}/two.md`, content: "# two\n\ntext" }];
    expect(await importVault(source, files)).toMatchObject({ imported: 2 });
    // the rows as the importer wrote them before 251: source `derived`, no name value; one note from before sources had ids keeps none at all
    const [one, two] = [(await onNode(node, () => findImportedNotes(ws, source, files[0]!.path)))[0]!, (await onNode(node, () => findImportedNotes(ws, source, files[1]!.path)))[0]!];
    await onNode(node, async () => {
      await seedQ(`UPDATE node_attributes SET source = 'derived' WHERE workspace_id = $1 AND left(key, 8) = '_import_'`, [ws]);
      await seedQ(`DELETE FROM node_attributes WHERE workspace_id = $1 AND key = '_import_source_name'`, [ws]);
      await seedQ(`DELETE FROM node_attributes WHERE node_id = $1 AND key = '_import_source_id'`, [two.id]);
      // a note no import made, holding a copied path (a restore writes such values back; it was never an identity)
      const copy = randomUUID();
      await seedQ(`INSERT INTO content_nodes (id, workspace_id, source_type, node_type, title, slug, markdown) VALUES ($1, $2, 'manual', 'content', 'copy', $3, 'x')`, [copy, ws, `copy-${copy.slice(0, 8)}`]);
      await seedQ(`INSERT INTO node_attributes (workspace_id, node_id, key, value, source) VALUES ($1, $2, '_import_path', $3, 'derived')`, [ws, copy, `${root}/three.md`]);
    });
    const before = await runPreview();
    expect(before["notes and folders that get _import_source_id"], "the note whose source was named only by its event").toBeGreaterThanOrEqual(1);
    expect(before["values that become source import"]).toBeGreaterThanOrEqual(1);
    expect(before["_import_ values left derived (not on an import's creation)"], "the copy").toBeGreaterThanOrEqual(1);

    // run as migrate() runs a file: its own transaction, no stamp of anyone (a migration writes outside every root)
    await onNode(node, () => seedQ(readFileSync(MIGRATION, "utf8")));

    const after = await runPreview();
    expect(after["values that become source import"], "a second run converts nothing more").toBe(0);
    expect(after["notes and folders that get _import_source_id"]).toBe(0);
    expect(after["notes and folders that get _import_source_name"]).toBe(0);
    expect(after["_import_ values left derived (not on an import's creation)"], "the copy stays as it was").toBe(before["_import_ values left derived (not on an import's creation)"]);
    const valuesOf = (id: string) => onNode(node, async () => Object.fromEntries((await q<{ key: string; value: string; source: string }>(
      `SELECT key, value, source FROM node_attributes WHERE node_id = $1 AND left(key, 8) = '_import_' ORDER BY key`, [id])).rows.map((r) => [r.key, `${r.source}:${r.value}`])));
    expect(await valuesOf(two.id)).toMatchObject({ _import_source_id: `import:${source.id}`, _import_source_name: `import:${source.name}`, _import_path: `import:${files[1]!.path}` });
    expect((await valuesOf(one.id))._import_baseline, "the baseline").toMatch(/^import:[0-9a-f]{64}$/);
    // every converted row is a unit (a genesis stamp), as every stamped row is
    const unstamped = await onNode(node, async () => (await q<{ n: number }>(`SELECT count(*)::int AS n FROM node_attributes a WHERE a.workspace_id = $1 AND a.source = 'import'
      AND NOT EXISTS (SELECT 1 FROM sync_stamps s WHERE s.workspace_id = a.workspace_id AND s.table_name = 'node_attributes' AND s.row_key = a.node_id || '/' || a.key AND s.field = '*')`, [ws])).rows[0]!.n);
    expect(unstamped).toBe(0);
    // what a single server sees: the same re-import finds the same notes, the list names the source, the copy is adopted by nothing
    expect(await importVault(source, files)).toMatchObject({ imported: 0 });
    expect(await onNode(node, () => listImportSources(owner, ws))).toContainEqual(source);
    expect(await onNode(node, () => findImportedNotes(ws, source, `${root}/three.md`))).toEqual([]);
  }, 300_000);
});
