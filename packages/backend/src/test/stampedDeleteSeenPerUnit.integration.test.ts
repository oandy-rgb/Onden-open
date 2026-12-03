// A permanent delete says what it held of EACH unit of the note (migration 246, spine/stampedMerge/deleteSeen.ts; issue #2212), on the database path: the
// tombstone the stamp trigger writes (sync_row_seen), the creation made over it (sync_stamp_put_over) and the merge of a node that held the note alive
// (applyChangeBundle → rows.ts / dbRows.ts).
//   1. A makes N; B takes it.   2. A edits N's body, then its title.   3. B holds A's title edit but NOT the body edit: what a node that got the title by another
//      road holds (its stamp row of the body is the creation's, and it holds A's writes only up to just below the body edit, in every label).
//   4. B deletes N for good and makes it again under its id.   5. A, which held N alive and had not seen the delete, takes B's new creation.
// The body edit is a write the deleter never held: it stays on A, beside B's new body (README 「刪除之後再建立」: 刪的人沒看過的寫入留下). Until migration 246 the
// tombstone's `seen` was the row's largest number per origin (A's title edit), and A dropped its own body edit, with no conflict and no copy handed back.
// The negative control is the same story where B DID take the body edit: then the delete ended it, and A shows B's new body only.
// SAFETY: node databases (a PGlite each, or a database of the test server on a real Postgres), dropped after each test.

import { afterEach, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { buildSourceWorld, capture, fillFrom, openNode } from "./helpers/stampedWorld.js";
import { admit, exchange, nodeIdOf, peerOf, type Peer } from "./helpers/stampedBundleWorld.js";

const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

const NOTE = "f9b1f9b1-f9b1-4f9b-8f9b-f9b1f9b1f911";

type Stamp = { origin: string; seq: number };
const stampOf = (p: Peer, field: string) => onNode(p.node, async () => (await q<Stamp & { seq: string }>(
  `SELECT origin, seq::text AS seq FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = $3`, [p.ws, NOTE, field])).rows
  .map((r) => ({ origin: r.origin, seq: Number(r.seq) }))[0]);
/** Every head of one of N's units on `p` (the stamp row and the other heads), as `origin:seq`. */
const headsOf = (p: Peer, field: string) => onNode(p.node, async () => (await q<{ h: string }>(
  `SELECT origin || ':' || seq AS h FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = $3
   UNION ALL SELECT origin || ':' || seq FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = $3 ORDER BY 1`,
  [p.ws, NOTE, field])).rows.map((r) => r.h));
const bodyHeads = (p: Peer) => headsOf(p, "body");

async function story(deleterHoldsTheBodyEdit: boolean) {
  const [na, nb] = [await openNode("a"), await openNode("b")];
  open.push(na, nb);
  const world = await buildSourceWorld(na);
  await fillFrom(nb, world, await capture(na, world, 1_000_000));
  const a = peerOf("A", na, world), b = peerOf("B", nb, world);
  await admit(a, b); await admit(b, a);
  await onNode(a.node, () => a.call("POST", "/api/nodes", { id: NOTE, title: "Made on A", markdown: "made", space_id: a.space }));
  await exchange(a, b);
  await onNode(a.node, () => a.call("PATCH", `/api/nodes/${NOTE}`, { markdown: "A's body edit" }));
  await onNode(a.node, () => a.call("PATCH", `/api/nodes/${NOTE}`, { title: "A's title edit" }));
  const [body, title, star] = [await stampOf(a, "body"), await stampOf(a, "title"), await stampOf(a, "*")];
  expect(body!.origin).toBe(title!.origin);
  expect(body!.seq, "the body edit is the earlier write of A").toBeLessThan(title!.seq);
  await exchange(a, b);
  if (!deleterHoldsTheBodyEdit) {
    // B holds A's title edit and not its body edit: the body's stamp is the creation's again, and B holds A's writes up to just below the body edit
    await onNode(b.node, async () => {
      await q(`UPDATE sync_stamps SET origin = $3, seq = $4, saw = '{}'::jsonb WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = 'body'`, [b.ws, NOTE, star!.origin, star!.seq]);
      await q(`UPDATE sync_origins SET have = (SELECT jsonb_object_agg(l, $3::bigint) FROM unnest(sync_carried_labels()) l) WHERE workspace_id = $1 AND origin = $2`, [b.ws, body!.origin, body!.seq - 1]);
    });
  }
  await onNode(b.node, async () => {
    await b.call("DELETE", `/api/nodes/${NOTE}`);
    const plan = (await b.call("GET", `/api/nodes/${NOTE}/purge-preview`)) as { ids: string[] };
    await b.call("POST", `/api/nodes/${NOTE}/purge`, { expected_ids: plan.ids });
  });
  const tombstone = await onNode(b.node, async () => (await q<{ meta: { seen: Record<string, number>; seenByUnit: Record<string, Record<string, number>> } }>(
    `SELECT meta FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = '*' AND deleted`, [b.ws, NOTE])).rows[0]!.meta);
  await onNode(b.node, () => b.call("POST", "/api/nodes", { id: NOTE, title: "Made again on B", markdown: "made again", space_id: b.space }));
  await exchange(b, a);
  return { a, b, body: body!, title: title!, tombstone, aId: await nodeIdOf(a) };
}

describe.skipIf(!isTestDatabase())("a note's permanent delete says what it held of each unit (the database path)", () => {
  it("the deleter held A's title edit and not its earlier body edit: the tombstone says so, and A keeps its body edit beside the new body", async () => {
    const { a, body, title, tombstone, aId } = await story(false);
    expect(tombstone.seen[aId], "row-wide: only what B held of A without a gap").toBe(body.seq - 1);
    expect(tombstone.seenByUnit.title?.[aId], "the title: up to A's title edit").toBe(title.seq);
    expect(tombstone.seenByUnit.body?.[aId] ?? -1, "the body: nothing as late as A's body edit").toBeLessThan(body.seq);
    expect(await bodyHeads(a), "A's body edit is still a head on A").toContain(`${body.origin}:${body.seq}`);
    // the title edit B held ended: only `seenByUnit` says so (B's progress stops below the body edit), so the creation over the delete carried it to A
    expect(await headsOf(a, "title"), "A's title edit ended with the delete").not.toContain(`${title.origin}:${title.seq}`);
    const remade = await onNode(a.node, async () => (await q<{ meta: { seenByUnit?: Record<string, Record<string, number>> } }>(
      `SELECT meta FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = '*'`, [a.ws, NOTE])).rows[0]!.meta);
    expect(remade.seenByUnit, "the creation over the delete carries what it held of each unit").toEqual(tombstone.seenByUnit);
  }, 300_000);
  it("negative control: the deleter held the body edit too, so the delete ended it on A", async () => {
    const { a, body, tombstone, aId } = await story(true);
    expect(tombstone.seenByUnit.body?.[aId]).toBe(body.seq);
    expect(await bodyHeads(a), "A's body edit ended with the delete").not.toContain(`${body.origin}:${body.seq}`);
  }, 300_000);
});
