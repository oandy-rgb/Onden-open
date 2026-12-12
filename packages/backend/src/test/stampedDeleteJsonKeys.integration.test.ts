// A row deleted on this node takes the stamps of its JSON columns' keys with it, as it takes its other fields' (sync_stamp_row_deleted, migration 291). The delete's
// `seen` names those keys (sync_row_held reads every label of the row, `<label>:<key>`), so every node that takes the delete ends them (dbRescue.ts unendedOfRow) and
// drops them. The deleting node kept them: its stamps differed from the receiver's until the next bundle that named the row, which then dropped them on both
// without reporting a store (the ending: "one more round and a full resend reported nothing stored, but …'s sync_stamps changed"; the write-route sweep's
// rescue world, whose views are removed by earlier routes).
// Rows of each kind: a function reference (a saved view: a row that hangs on a note, `function_refs.config`), a note, a row of its own (`content_nodes.tag_schema`).
// The negative control puts the two functions of before back on the deleting node, and the ending turns red the way the sweep did.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { q, withTransaction } from "../db.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { admit, exchange, peerOf, type Peer } from "./helpers/stampedBundleWorld.js";
import { endExchange, endedByTheTest } from "./helpers/stampedEnding.js";
import { buildSourceWorld, capture, fillFrom, openNode } from "./helpers/stampedWorld.js";

/** The two functions as they were before migration 291, from their migrations' text: the negative control puts them back on one node. */
const BEFORE = [["274_rescue_set_asides.sql", "sync_stamp_row_deleted"], ["199_stamps_s3.sql", "sync_stamp_json_trigger"]].map(([file, fn]) => {
  const text = readFileSync(join(import.meta.dirname, "../../db/migrations", file!), "utf8");
  const start = text.indexOf(`CREATE OR REPLACE FUNCTION ${fn}(`);
  return text.slice(start, text.indexOf("$$ LANGUAGE plpgsql;", start) + "$$ LANGUAGE plpgsql;".length);
});

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

/** A and B (B joined from A's snapshot, each admits the other). `before`: what A writes before B joins. */
async function twoPeers(before: (a: Peer) => Promise<void> = async () => undefined): Promise<[Peer, Peer]> {
  const [na, nb] = [await openNode("a"), await openNode("b")];
  open.push(na, nb);
  const world = await buildSourceWorld(na);
  await before(peerOf("A", na, world));
  await fillFrom(nb, world, await capture(na, world, 1_000_000));
  const a = peerOf("A", na, world), b = peerOf("B", nb, world);
  await admit(a, b);
  await admit(b, a);
  return [a, b];
}

/** The stamps and heads `p` holds of the keys of `label` on `row`, as text. */
const keyStamps = (p: Peer, label: string, row: string) => onNode(p.node, async () => (await q<{ r: string }>(
  `SELECT table_name || ' ' || field || ' ' || origin || ':' || seq || CASE WHEN deleted THEN ' deleted' ELSE '' END AS r FROM sync_stamps
    WHERE workspace_id = $1 AND table_name = $2 AND row_key = $3
   UNION ALL SELECT 'head ' || table_name || ' ' || field || ' ' || origin || ':' || seq FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = $2 AND row_key = $3
   ORDER BY 1`, [p.ws, label, row])).rows.map((x) => x.r));

/** Whether `p` holds the deletion of `note` (its `*` stamp, deleted). */
const tombstoneOf = (p: Peer, note: string) => onNode(p.node, async () =>
  (await q(`SELECT 1 FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = '*' AND deleted`, [p.ws, note])).rows.length > 0);

/** On A: a note with a saved view whose config keys were written after it was made, the view then removed. `ref`: the view's row (function_refs). */
async function removedView(a: Peer): Promise<{ note: string; ref: string }> {
  const note = randomUUID();
  return onNode(a.node, async () => {
    await a.call("POST", "/api/nodes", { id: note, title: "Views", markdown: "", space_id: a.space });
    const { id: view } = await a.call("POST", `/api/nodes/${note}/views`, { name: "list", layout: "list", group_by: "status" }) as { id: string };
    await a.call("PATCH", `/api/nodes/${note}/views/${view}`, { name: "renamed", group_by: null, filters: [{ field: "title", op: "contains", value: "x" }] });
    const ref = (await q<{ id: string }>(`SELECT id::text FROM function_refs WHERE instance = $1`, [view])).rows[0]!.id;
    expect((await q(`SELECT 1 FROM sync_stamps WHERE table_name = 'function_refs.config' AND row_key = $1`, [ref])).rows.length, "A wrote keys of the view's config").toBeGreaterThan(0);
    await a.call("DELETE", `/api/nodes/${note}/views/${view}`);
    return { note, ref };
  });
}

describe.skipIf(!isTestDb)("a row deleted here takes its JSON keys' stamps with it, as a node that takes the delete does", () => {
  it("a removed saved view (a row hanging on a note): A holds of its config keys what B holds after taking the removal, and the ending stores and changes nothing", async () => {
    const [a, b] = await twoPeers();
    const { ref } = await removedView(a);
    expect(await keyStamps(a, "function_refs.config", ref), "A: what its own removal left of the view's config keys").toEqual([]);
    await exchange(a, b);
    expect(await keyStamps(b, "function_refs.config", ref), "B: what it keeps of them after taking the removal").toEqual([]);
    await endExchange([a, b]);
    endedByTheTest();
  }, 600_000);

  it("a note (a row of its own) deleted for good: A holds of its tag schema keys what B holds after taking the delete, and the ending stores and changes nothing", async () => {
    const [a, b] = await twoPeers();
    const note = randomUUID();
    await onNode(a.node, async () => {
      await a.call("POST", "/api/nodes", { id: note, title: "Schema", markdown: "", space_id: a.space });
      // keys of the note's tag schema, written as a write path does (in a transaction: the stamp triggers stamp each key); a tag's schema is the same column, but a
      // tag is never deleted for good
      await withTransaction(async () => { await q(`UPDATE content_nodes SET tag_schema = '{"fields": [], "behaviour": {"pinned": true}}'::jsonb WHERE id = $1`, [note]); });
      await withTransaction(async () => { await q(`UPDATE content_nodes SET tag_schema = '{"fields": []}'::jsonb WHERE id = $1`, [note]); });
    });
    expect((await keyStamps(a, "content_nodes.tag_schema", note)).length, "A wrote keys of the note's tag schema").toBeGreaterThan(0);
    await exchange(a, b);
    await onNode(a.node, async () => {
      await a.call("DELETE", `/api/nodes/${note}`);
      const plan = await a.call("GET", `/api/nodes/${note}/purge-preview`) as { ids: string[] };
      await a.call("POST", `/api/nodes/${note}/purge`, { expected_ids: plan.ids });
    });
    expect(await keyStamps(a, "content_nodes.tag_schema", note), "A: what its own delete left of the note's tag schema keys").toEqual([]);
    await exchange(a, b);
    expect(await keyStamps(b, "content_nodes.tag_schema", note), "B: what it keeps of them after taking the delete").toEqual([]);
    await endExchange([a, b]);
    endedByTheTest();
  }, 600_000);

  it("a note with saved views in the frozen column (content_nodes.collection_views, carried by snapshots only) deleted for good: no node keeps their stamps", async () => {
    const note = randomUUID();
    const [a, b] = await twoPeers(async (a) => onNode(a.node, async () => {
      await a.call("POST", "/api/nodes", { id: note, title: "Old views", markdown: "", space_id: a.space });
      await withTransaction(async () => { await q(`UPDATE content_nodes SET collection_views = '[{"id": "v1", "name": "One", "layout": "table"}]'::jsonb WHERE id = $1`, [note]); });
    }));
    // B joined from A's snapshot after the views were written: both hold their stamps
    for (const p of [a, b]) expect(await keyStamps(p, "content_nodes.collection_views", note), `${p.name} holds the view's stamp`).toEqual([expect.stringMatching(/^content_nodes\.collection_views view:v1 /)]);
    await onNode(a.node, async () => {
      await a.call("DELETE", `/api/nodes/${note}`);
      const plan = await a.call("GET", `/api/nodes/${note}/purge-preview`) as { ids: string[] };
      await a.call("POST", `/api/nodes/${note}/purge`, { expected_ids: plan.ids });
    });
    expect(await keyStamps(a, "content_nodes.collection_views", note), "A: what its own delete left of the note's views").toEqual([]);
    await exchange(a, b);
    expect(await tombstoneOf(b, note), "B took the delete").toBe(true);
    expect(await keyStamps(b, "content_nodes.collection_views", note), "B: what it keeps of them after taking the delete").toEqual([]);
    await endExchange([a, b]);
    endedByTheTest();
  }, 600_000);

  it("negative control: on A the delete of before (migration 274's sync_stamp_row_deleted, migration 199's JSON trigger), the ending turns red as the write-route sweep did", async () => {
    const [a, b] = await twoPeers();
    await onNode(a.node, async () => { for (const sql of BEFORE) await q(sql); });
    const { ref } = await removedView(a);
    expect((await keyStamps(a, "function_refs.config", ref)).length, "A: the delete of before left the view's config keys").toBeGreaterThan(0);
    await exchange(a, b);
    await expect(endExchange([a, b])).rejects.toThrow(/reported nothing stored, but A.s sync_stamps \(before only .*function_refs\.config/);
    endedByTheTest();
  }, 600_000);
});
