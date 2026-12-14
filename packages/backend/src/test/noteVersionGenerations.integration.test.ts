// Every version of a note says which generation of the note it was made in (migration 266, `note_versions.gen`; docs/architecture/proposals/
// permanent-delete-redesign-2026-12-03.md §5 「#1988 合進去之後要改什麼」 point 2, §7 batch 6), each case with its control:
//   - a version this node mints carries the generation its note is in: 1 for a note made once, 2 for a note deleted for good and made again under its id;
//   - a version another node made (it names its generation, as the history layer that receives versions will write it) is stored only in that generation: one of
//     the earlier generation is refused (OD266) and nothing is stored; one of the note's generation now is stored (control);
//   - the migration's conversion gives every stored version the generation its note is in now.
// SAFETY: a node database of its own (a PGlite, or a database of the test server on a real Postgres), dropped after each test.
import { afterEach, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { buildSourceWorld, openNode } from "./helpers/stampedWorld.js";
import { rerunMigration } from "./helpers/rerunMigration.js";
import { seedQ } from "./helpers/seedQ.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

const X = "d5d5d5d5-0000-4d5d-8d5d-d5d5d5d5d5d5";
const gensOf = async (note: string) => (await q<{ gen: number }>(`SELECT gen FROM note_versions WHERE note_id = $1 ORDER BY clock_wall, clock_counter, ordinal`, [note])).rows.map((r) => r.gen);
/** A version as another node made it: the history layer writes the row with the generation its maker names (here the content of a version this node holds). */
const received = (ws: string, gen: number, key: string) => seedQ(
  `INSERT INTO note_versions (workspace_id, note_id, unit, version_key, kind, title, content_hash, at, ordinal, recorded_by, author_kind, gen)
   SELECT $1, $2, 'body', $3, 'updated', 'from another node', content_hash, at, 1, 'other-node', 'person', $4 FROM note_versions WHERE note_id = $2 LIMIT 1`,
  [ws, X, key, gen]);

describe.skipIf(!isTestDatabase())("a note's versions and its generations", () => {
  it("local versions carry the note's generation; one of an earlier generation, received, is not stored in the new one; control: one of the same generation is", async () => {
    const n = await openNode("versions-gen"); open.push(n);
    const world = await buildSourceWorld(n);
    await onNode(n, async () => {
      await world.call("POST", "/api/nodes", { id: X, title: "X", markdown: "first", space_id: world.spaceA });
      await world.call("PATCH", `/api/nodes/${X}`, { markdown: "first, edited" });
      expect(await gensOf(X), "generation 1").toEqual([1, 1]);
      await world.call("DELETE", `/api/nodes/${X}`);
      const plan = (await world.call("GET", `/api/nodes/${X}/purge-preview`)) as { ids: string[] };
      await world.call("POST", `/api/nodes/${X}/purge`, { expected_ids: plan.ids });
      expect(await gensOf(X), "the purge took them").toEqual([]);
      await world.call("POST", "/api/nodes", { id: X, title: "X again", markdown: "second", space_id: world.spaceA });
      await world.call("PATCH", `/api/nodes/${X}`, { markdown: "second, edited" });
      expect(await gensOf(X), "made again under its id: generation 2").toEqual([2, 2]);

      const refused = await received(world.ws, 1, "s:other-node:7:1").then(() => null, (error: { code?: string }) => error.code);
      expect(refused, "a version of the earlier generation is refused").toBe("OD266");
      expect((await q(`SELECT 1 FROM note_versions WHERE version_key = 's:other-node:7:1'`)).rows, "and nothing is stored").toEqual([]);
      await received(world.ws, 2, "s:other-node:8:1");
      expect((await q<{ gen: number }>(`SELECT gen FROM note_versions WHERE version_key = 's:other-node:8:1'`)).rows, "control: the same generation is stored").toEqual([{ gen: 2 }]);
    });
  }, 300_000);

  it("the conversion gives every stored version the generation its note is in now", async () => {
    const n = await openNode("versions-gen-convert"); open.push(n);
    const world = await buildSourceWorld(n);
    await onNode(n, async () => {
      const once = (await world.call("POST", "/api/nodes", { title: "made once", markdown: "one", space_id: world.spaceA })).id as string;
      await world.call("POST", "/api/nodes", { id: X, title: "X", markdown: "first", space_id: world.spaceA });
      await world.call("DELETE", `/api/nodes/${X}`);
      const plan = (await world.call("GET", `/api/nodes/${X}/purge-preview`)) as { ids: string[] };
      await world.call("POST", `/api/nodes/${X}/purge`, { expected_ids: plan.ids });
      await world.call("POST", "/api/nodes", { id: X, title: "X again", markdown: "second", space_id: world.spaceA });
      // the database before the migration: no column, no trigger
      await seedQ(`DROP TRIGGER note_versions_gen_fill ON note_versions; ALTER TABLE note_versions DROP COLUMN gen`);
      await rerunMigration("266_note_version_generations");
      expect([await gensOf(once), await gensOf(X)]).toEqual([[1], [2]]);
    });
  }, 300_000);
});
