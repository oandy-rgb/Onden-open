// A tag an approved tag pack installed says so itself (`_pack_via_approval`, migration 252; own-node transport §2.12.5, batch 4b): a retry of the install
// converges on it on any node that holds the tag, not only on the node whose events recorded the approval. A tag a person made under the name is still a
// clash. Then the migration: a tag installed before it (its approval named only by a TAG_IMPORTED event) gets the value, and the preview counts it.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { q, withTransaction } from "../db.js";
import { installTagPackApproved } from "../services/tagPacks.js";

/** The value the install writes (services/tagWrites.ts markApprovedPack). */
const APPROVED_PACK_KEY = "_pack_via_approval";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { buildSourceWorld, capture, fillFrom, openNode } from "./helpers/stampedWorld.js";
import { admit, exchange, markWorld, peerOf, type Peer } from "./helpers/stampedBundleWorld.js";
import { setModulesOn } from "./helpers/setModulesOn.js";
import { seedQ } from "./helpers/seedQ.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

const MIGRATION = join(import.meta.dirname, "../../db/migrations/252_approved_pack_value.sql");
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

async function pair(): Promise<{ a: Peer; b: Peer }> {
  const [na, nb] = [await openNode("a"), await openNode("b")];
  open.push(na, nb);
  const world = await buildSourceWorld(na);
  const a = peerOf("A", na, world);
  await markWorld(a);
  const cap = await capture(na, world, 12_000);
  await fillFrom(nb, world, cap);
  const b = peerOf("B", nb, world);
  await admit(a, b);
  for (const p of [a, b]) await onNode(p.node, () => setModulesOn(p.ws, null));
  return { a, b };
}

const agentOf = async (p: Peer) => onNode(p.node, async () =>
  ({ actorId: (await q<{ id: string }>(`SELECT id FROM actors WHERE workspace_id = $1 AND type = 'agent' ORDER BY id LIMIT 1`, [p.ws])).rows[0]?.id ?? "approved-agent", actorType: "ai_agent" as const }));
const tagsNamed = (p: Peer, name: string) => onNode(p.node, async () =>
  (await q<{ id: string }>(`SELECT id FROM content_nodes WHERE workspace_id = $1 AND title = $2 AND node_type = 'class_tag' AND deleted_at IS NULL`, [p.ws, name])).rows.map((r) => r.id));

/** The preview query in the migration's header (the comment lines after `-- Read-only preview` up to `--   ;`), in a read-only transaction rolled back. */
function preview(): string {
  const lines = readFileSync(MIGRATION, "utf8").split("\n");
  const from = lines.findIndex((l) => l.startsWith("-- Read-only preview"));
  const body: string[] = [];
  for (const l of lines.slice(from + 1)) { if (l.trim() === "--   ;") break; if (l.startsWith("--  ")) body.push(l.slice(4)); }
  return body.join("\n");
}
const runPreview = (node: RealNode): Promise<number> => onNode(node, () => withTransaction(async () => {
  await q("SET TRANSACTION READ ONLY");
  throw Object.assign(new Error("roll back"), { rows: (await q<{ part: string; n: string }>(preview())).rows });
}).then(() => { throw new Error("not rolled back"); }, (e: { rows?: Array<{ part: string; n: string }> }) => {
  if (!e.rows) throw e;
  expect(e.rows.map((r) => r.part)).toEqual(["tags that get _pack_via_approval"]);
  return Number(e.rows[0]!.n);
}));

describe.skipIf(!isTestDatabase())("an approved tag pack's install travels with its tag (migration 252)", () => {
  it("installed on A, taken by B: the same approved install retried on B converges on the tag; a person's tag of a pack's name on B is still a clash", async () => {
    const { a, b } = await pair();
    const pack = { name: `approved-${randomUUID().slice(0, 8)}`, fields: [{ name: "topic", type: "text" as const }] };
    const installed = await onNode(a.node, async () => installTagPackApproved(a.ws, await agentOf(a), pack));
    await exchange(a, b);
    expect(await tagsNamed(b, pack.name), "B took the tag").toEqual([installed.id]);
    expect(await onNode(b.node, async () => (await q<{ value: string; source: string }>(`SELECT value, source FROM node_attributes WHERE node_id = $1 AND key = $2`,
      [installed.id, APPROVED_PACK_KEY])).rows), "the tag says an approval installed it, on B too").toEqual([{ value: "true", source: "dispatcher" }]);
    const again = await onNode(b.node, async () => installTagPackApproved(b.ws, await agentOf(b), pack));
    expect(again.id, "converges on the tag A installed").toBe(installed.id);
    expect(await tagsNamed(b, pack.name)).toEqual([installed.id]);
    // a tag a person made under another pack's name, on B: no approval made it
    const manual = `manual-${randomUUID().slice(0, 8)}`;
    await onNode(b.node, () => b.call("POST", "/api/tags", { name: manual }));
    await expect(onNode(b.node, async () => installTagPackApproved(b.ws, await agentOf(b), { name: manual, fields: [] }))).rejects.toThrow(/already exists/);
  }, 600_000);

  it("the migration gives a tag installed before it (approval named only by its event) the value; the preview counts it, and none after", async () => {
    const node = await openNode("pack-252");
    open.push(node);
    const world = await buildSourceWorld(node);
    const p = peerOf("P", node, world);
    const pack = { name: `before-252-${randomUUID().slice(0, 8)}`, fields: [] };
    const installed = await onNode(node, async () => installTagPackApproved(p.ws, await agentOf(p), pack));
    // as a tag installed before 252: the event, no value, and no stamp of one (nobody wrote that key before it)
    await onNode(node, async () => {
      await seedQ(`DELETE FROM node_attributes WHERE node_id = $1 AND key = $2`, [installed.id, APPROVED_PACK_KEY]);
      for (const t of ["sync_stamps", "sync_stamp_heads"]) await seedQ(`DELETE FROM ${t} WHERE workspace_id = $1 AND table_name = 'node_attributes' AND row_key = $2`, [p.ws, `${installed.id}/${APPROVED_PACK_KEY}`]);
    });
    await expect(onNode(node, async () => installTagPackApproved(p.ws, await agentOf(p), pack)), "without the value a retry is a clash").rejects.toThrow(/already exists/);
    expect(await runPreview(node)).toBeGreaterThanOrEqual(1);
    await onNode(node, () => seedQ(readFileSync(MIGRATION, "utf8")));
    expect(await runPreview(node), "a second run adds nothing").toBe(0);
    expect((await onNode(node, async () => installTagPackApproved(p.ws, await agentOf(p), pack))).id, "the retry converges again").toBe(installed.id);
    const stamped = await onNode(node, async () => (await q<{ origin: string }>(`SELECT origin FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'node_attributes' AND row_key = $2 AND field = '*'`,
      [p.ws, `${installed.id}/${APPROVED_PACK_KEY}`])).rows);
    expect(stamped, "the row the migration wrote has its genesis stamp, the same on every node").toEqual([{ origin: "genesis" }]);
  }, 600_000);
});
