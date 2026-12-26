// A field whose heads are all of generations its row is not in (each an earlier generation's rescue) keeps the same stamp row on every node, whether the row
// moved to its new generation here (a note made again on this node, which stores no field) or in a merge (which stores every field again). The digest
// compares the stamp row (sync_stamps), so a node that ordered those heads by the generation it showed when it stored them, and one that ordered them under the
// new generation, held the same heads under different stamp rows and never converged (found by stampedBundleTwoProcess on seeds 100-601). The order is
// dbUnits.ts latestGenerationFirst. Real databases: a PGlite each, or a database of the test server on a real Postgres; dropped after each test.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { keyBetween } from "@onden/markdown/contract";
import { q, withTransaction } from "../db.js";
import { portableMigrationSql } from "../dbMigrations.js";
import { loadLocal } from "../spine/stampedMerge/dbRows.js";
import { sourceOf, storeUnit } from "../spine/stampedMerge/dbUnits.js";
import { inWinnerOrder } from "../spine/stampedMerge/unit.js";
import { standAsideForImport } from "../spine/stamps.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { assertCanonicalStore, assertCanonicalStores, expectSameStoredForm, storedFormOf } from "./helpers/canonicalStore.js";
import { admit, exchange, expectSame, peerOf, threePeers, withClockAhead, type Peer } from "./helpers/stampedBundleWorld.js";
import { capture, fillFrom, openNode } from "./helpers/stampedWorld.js";

const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

const purge = (p: Peer, id: string) => onNode(p.node, async () => {
  const plan = (await p.call("GET", `/api/nodes/${id}/purge-preview`)) as { ids: string[] };
  await p.call("POST", `/api/nodes/${id}/purge`, { expected_ids: plan.ids });
});
const make = (p: Peer, id: string, title: string) => onNode(p.node, () => p.call("POST", "/api/nodes", { id, title, markdown: title, space_id: p.space }));
const trash = (p: Peer, id: string) => onNode(p.node, () => p.call("DELETE", `/api/nodes/${id}`));
/** The generations of the heads of the note's `deleted` unit on a node, its stamp row first. */
const deletedHeads = (p: Peer, id: string) => onNode(p.node, async () => {
  const row = (await q<{ gen: number }>(`SELECT gen FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = 'deleted'`, [p.ws, id])).rows;
  const others = (await q<{ gen: number }>(`SELECT gen FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = 'deleted' ORDER BY gen`, [p.ws, id])).rows;
  const life = (await q<{ l: number }>(`SELECT sync_row_life($1::uuid, 'content_nodes', $2) AS l`, [p.ws, id])).rows[0]!.l;
  return { life, stampRow: row.map((r) => r.gen), others: others.map((r) => r.gen) };
});

describe.skipIf(!isTestDatabase())("the heads of generations a row is not in", () => {
  it("a note made again here and one made again by a merge keep the same stamp row for a field written only in earlier generations", async () => {
    const [a, b, c] = await threePeers(open);
    const id = crypto.randomUUID();
    await make(a!, id, "first");
    await trash(a!, id);
    await exchange(a!, b!); await exchange(a!, c!);
    // without exchanging: A ends generation 1 and makes and ends generation 2; B ends generation 1 and makes generation 2 (its creation gives `deleted` its own
    // write, which A's end of generation 2 had not seen); C, its clock ahead, takes the note out of the trash in generation 1
    await purge(a!, id); await make(a!, id, "A again"); await trash(a!, id); await purge(a!, id);
    await purge(b!, id); await make(b!, id, "B again");
    await withClockAhead(5 * 60_000, () => onNode(c!.node, () => c!.call("POST", `/api/nodes/${id}/undelete`)));
    await exchange(b!, a!); await exchange(c!, a!);
    const before = await deletedHeads(a!, id);
    expect(before.life, "control: on A the note is in generation 2, ended").toBe(4);
    expect([...before.stampRow, ...before.others].sort(), "control: on A `deleted` holds a head of generation 2 and one of generation 1").toEqual([1, 2]);
    // A makes the note again (generation 3) on its own: no field of it is stored, so `deleted` keeps the heads it had, of generations 1 and 2 only
    await make(a!, id, "A again, twice");
    expect((await deletedHeads(a!, id)).life, "A made generation 3").toBe(5);
    // the stored form is a function of what A holds, before any exchange compares it with another node (#2767): `deleted` was stored under generation 2 and
    // reads now under generation 3; ordering the other generations by the one shown stored a stamp row that no read would write again
    await assertCanonicalStore(a!, { label: "A after making the note again" });
    for (let round = 0; round < 2; round++) for (const [x, y] of [[a, b], [a, c], [b, a], [c, a]] as const) await exchange(x!, y!);
    const after = await Promise.all([a, b, c].map((p) => deletedHeads(p!, id)));
    expect(after.map((h) => h.stampRow), "the stamp row of `deleted` is the latest generation's head on every node").toEqual([[2], [2], [2]]);
    await expectSame(a!, b!, "A and B"); await expectSame(a!, c!, "A and C");
    await assertCanonicalStores([a!, b!, c!]);
    await expectSameStoredForm(a!, b!, "A and B"); await expectSameStoredForm(a!, c!, "A and C");
    // negative control of the check itself: A's `deleted` stored the other way round (its generation-1 head as the stamp row), as the rule before #2766 left it
    // on a node that made the note again, reads as the same unit and is caught on A alone, without another node or a digest. Planted in a transaction that is
    // rolled back, so the ending sees A as it was
    const planted = await onNode(a!.node, () => withTransaction(async () => {
      const key = [a!.ws, id];
      const row = (await q<Record<string, unknown>>(`SELECT * FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = 'deleted'`, key)).rows[0]!;
      const head = (await q<Record<string, unknown>>(`SELECT * FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = 'deleted' AND gen = 1`, key)).rows[0]!;
      const cols = ["origin", "seq", "hlc_wall", "hlc_counter", "author", "device", "deleted", "saw", "meta", "parts", "gen", "gen_other"];
      const json = (r: Record<string, unknown>, c: string) => (c === "saw" || c === "meta" ? JSON.stringify(r[c]) : r[c]);
      await q(`SAVEPOINT planted`);
      await standAsideForImport(a!.ws, "merge");
      await q(`DELETE FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = 'deleted'`, key);
      await q(`UPDATE sync_stamps SET ${cols.map((c, i) => `${c} = $${i + 3}`).join(", ")}, kept_value = $${cols.length + 3}::jsonb
        WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = 'deleted'`, [...key, ...cols.map((c) => json(head, c)), JSON.stringify({ text: head.value })]);
      await q(`INSERT INTO sync_stamp_heads (workspace_id, table_name, row_key, field, content_hash, value, valueless, ${cols.join(", ")})
        VALUES ($1, 'content_nodes', $2, 'deleted', '', $3, false, ${cols.map((_, i) => `$${i + 4}`).join(", ")})`,
        [...key, (row.kept_value as { text: string } | null)?.text ?? "false", ...cols.map((c) => json(row, c))]);
      const caught = await assertCanonicalStore(a!, { label: "planted" }).then(() => null, (e: unknown) => (e as Error).message);
      await q(`ROLLBACK TO SAVEPOINT planted`);
      return caught;
    }));
    expect(planted, "the planted stored form is caught").toMatch(/changed the database[\s\S]*"field": "deleted"/);
  }, 600_000);
});

describe.skipIf(!isTestDatabase())("the order key of a note deleted for good", () => {
  /** The note's `sort` heads on a node, its stamp row first. */
  const sortHeads = (p: Peer, id: string) => onNode(p.node, async () => {
    const of = async (table: string) => (await q<{ k: string }>(`SELECT origin || ':' || seq AS k FROM ${table} WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = 'sort'`, [p.ws, id])).rows.map((r) => r.k);
    return { stampRow: await of("sync_stamps"), others: await of("sync_stamp_heads") };
  });

  // issue #2781. A note that is here shows the key written with its parent, whatever its time (rules/place.ts placedSort). One deleted for good shows none: the
  // two writes its delete had not held are kept in winner order, on the node that held the note and on the one that takes them when it is gone already
  it("a move and a later reorder made apart are kept in one order on every node, however each came to hold them", async () => {
    const [a, b, c] = await threePeers(open);
    const parent = crypto.randomUUID(), id = crypto.randomUUID();
    await make(a!, parent, "parent"); await make(a!, id, "moved");
    await exchange(a!, b!); await exchange(a!, c!);
    await onNode(b!.node, () => b!.call("PATCH", `/api/nodes/${id}`, { parent_id: parent }));
    await withClockAhead(5 * 60_000, () => onNode(c!.node, async () => {
      const key = (await q<{ order_key: string }>(`SELECT order_key FROM content_nodes WHERE id = $1`, [id])).rows[0]!.order_key;
      await c!.call("PATCH", `/api/nodes/${id}`, { order_key: keyBetween(key, null) });
    }));
    await exchange(c!, b!);
    const here = await sortHeads(b!, id);
    expect([here.stampRow.length, here.others.length], "control: B, where the note is, holds both keys").toEqual([1, 1]);
    const move = here.stampRow[0]!, reorder = here.others[0]!;
    await assertCanonicalStore(b!, { label: "B while the note is here" });
    // A deletes the note for good having seen neither write, then takes both
    await trash(a!, id); await purge(a!, id);
    await exchange(b!, a!); await exchange(c!, a!);
    for (let round = 0; round < 2; round++) for (const [x, y] of [[a, b], [a, c], [b, a], [c, a]] as const) await exchange(x!, y!);
    for (const p of [a!, b!, c!]) expect(await sortHeads(p, id), `${p.name}: the later write is the stamp row`).toEqual({ stampRow: [reorder], others: [move] });
    await assertCanonicalStores([a!, b!, c!]);
    await expectSameStoredForm(a!, b!, "A and B"); await expectSameStoredForm(a!, c!, "A and C");
    // negative control of the check: the same heads stored the other way round on A are caught on A alone (in a transaction that is rolled back)
    const planted = await onNode(a!.node, () => withTransaction(async () => {
      await q(`SAVEPOINT planted`);
      await standAsideForImport(a!.ws, "merge");
      const unit = (await loadLocal(a!.ws, sourceOf("content_nodes"), [id])).get(id)!.state!.own.get("sort")!;
      await storeUnit(a!.ws, { table: "content_nodes", row: id, field: "sort" }, inWinnerOrder(unit).reverse(), undefined, false, true);
      const caught = await assertCanonicalStore(a!, { label: "planted" }).then(() => null, (e: unknown) => (e as Error).message);
      await q(`ROLLBACK TO SAVEPOINT planted`);
      return caught;
    }));
    expect(planted, "the planted order is caught").toMatch(/changed the database[\s\S]*"field": "sort"/);
  }, 600_000);
});

describe.skipIf(!isTestDatabase())("the order key of a note that holds keys of two generations", () => {
  // issue #2777. The key shown is the one written with the parent shown (rules/place.ts placedSort), also when the unit still holds a key of an earlier
  // generation: a later reorder made under the parent the move left is a conflict beside it, never the key under the new parent
  it("shows the key chosen with the new parent, not a later one chosen under the old parent", async () => {
    const [a, b, c] = await threePeers(open);
    const p1 = crypto.randomUUID(), p2 = crypto.randomUUID(), id = crypto.randomUUID();
    const patch = (p: Peer, body: Record<string, unknown>) => onNode(p.node, () => p.call("PATCH", `/api/nodes/${id}`, body));
    const all = async () => { for (let round = 0; round < 2; round++) for (const [x, y] of [[a, b], [a, c], [b, a], [c, a]] as const) await exchange(x!, y!); };
    await make(a!, p1, "P1"); await make(a!, p2, "P2"); await make(a!, id, "moved"); await patch(a!, { parent_id: p1 });
    await all();
    await patch(c!, { order_key: "a5" }); // generation 1
    await trash(a!, id); await purge(a!, id); await make(a!, id, "moved"); await patch(a!, { parent_id: p1 }); // generation 2
    await exchange(a!, b!);
    await patch(a!, { parent_id: p2, order_key: "a0" });
    await withClockAhead(60_000, () => patch(b!, { order_key: "a9" })); // under P1: B has not seen the move
    await all();
    for (const p of [a!, b!, c!]) {
      const shown = await onNode(p.node, async () => (await q<{ parent_id: string; order_key: string }>(`SELECT parent_id, order_key FROM content_nodes WHERE id = $1`, [id])).rows[0]);
      expect(shown, p.name).toEqual({ parent_id: p2, order_key: "a0" });
    }
    const gens = await onNode(a!.node, async () => (await q<{ gen: number }>(`SELECT gen FROM sync_stamps WHERE workspace_id = $1 AND row_key = $2 AND field = 'sort'
      UNION ALL SELECT gen FROM sync_stamp_heads WHERE workspace_id = $1 AND row_key = $2 AND field = 'sort'`, [a!.ws, id])).rows.map((r) => r.gen));
    expect(new Set(gens).size, "control: `sort` holds heads of two generations").toBe(2);
    await expectSame(a!, b!, "A and B"); await expectSame(a!, c!, "A and C");
    await assertCanonicalStores([a!, b!, c!]);
    await expectSameStoredForm(a!, b!, "A and B"); await expectSameStoredForm(a!, c!, "A and C");

    // migration 349: the rows a node stored in winner order before (the key chosen under P1 first) are put to what a merge stores now, without a write of its own
    const row = () => q(`SELECT order_key, order_stamp, updated_at FROM content_nodes WHERE id = $1`, [id]).then((r) => r.rows[0]);
    const seq = () => q(`SELECT * FROM sync_clock WHERE workspace_id = $1`, [a!.ws]).then((r) => r.rows[0]);
    const fixed = await storedFormOf(a!);
    const migration = readFileSync(new URL("../../db/migrations/349_order_key_of_the_shown_parent.sql", import.meta.url), "utf8");
    const was = await onNode(a!.node, row);
    await onNode(a!.node, () => withTransaction(async () => {
      await standAsideForImport(a!.ws, "merge");
      const unit = (await loadLocal(a!.ws, sourceOf("content_nodes"), [id])).get(id)!.state!.own.get("sort")!;
      await storeUnit(a!.ws, { table: "content_nodes", row: id, field: "sort" }, inWinnerOrder(unit), undefined, false, false);
    }));
    expect(await onNode(a!.node, row), "control: the form stored before shows the key chosen under P1").toMatchObject({ order_key: "a9" });

    // a new device that joins from A before A is upgraded: its own migration has run already and nothing after the join stores the row again, so it
    // would keep the old order for good. A node of the release before stores this way and says data shape 42: its snapshot is refused
    const d = await openNode("d");
    open.push(d);
    const unupgraded = await capture(a!.node, a!);
    await expect(fillFrom(d, a!, { ...unupgraded, pages: unupgraded.pages.map((page) => ({ ...page, dataShape: 42 })) }), "a snapshot of an A not yet upgraded")
      .rejects.toMatchObject({ code: "join_data_shape" });

    // what a browser that was up to date before the upgrade is sent after it, and who it says last edited the note
    const since = Number(await onNode(a!.node, async () => (await q<{ m: string }>(`SELECT COALESCE(MAX(id), 0)::text AS m FROM domain_events WHERE workspace_id = $1`, [a!.ws])).rows[0]!.m));
    const edited = () => onNode(a!.node, () => q(`SELECT actor_id, last_event_at FROM node_event_meta WHERE node_id = $1 ORDER BY actor_id`, [id]).then((r) => r.rows));
    const editedBefore = await edited();
    const clock = await onNode(a!.node, seq);
    await onNode(a!.node, () => withTransaction(async () => {
      await q(portableMigrationSql(migration));
      await q(`SET CONSTRAINTS ALL IMMEDIATE`);
    }));
    expect(await onNode(a!.node, row), "the key, its time and updated_at").toEqual(was);
    expect(await onNode(a!.node, seq), "no sequence number of this node is taken").toEqual(clock);
    expect(await edited(), "the upgrade is nobody's edit").toEqual(editedBefore);
    const delta = await onNode(a!.node, () => a!.call("POST", "/api/sync", { since })) as { nodes: { upsert: Array<Record<string, unknown>> } };
    expect(delta.nodes.upsert.find((n) => n.id === id), "the note is sent to a browser that was up to date").toMatchObject({ order_key: "a0" });
    expect(await storedFormOf(a!), "the stamp rows and heads").toEqual(fixed);

    // and once A is upgraded, the new device joins and shows the same place
    await fillFrom(d, a!, await capture(a!.node, a!));
    const joined = peerOf("D", d, { ws: a!.ws, owner: a!.owner, spaceA: a!.space });
    await admit(a!, joined); await admit(joined, a!);
    for (let round = 0; round < 2; round++) for (const [x, y] of [[a, joined], [joined, a]] as const) await exchange(x!, y!);
    const onD = await onNode(d, async () => (await q<{ parent_id: string; order_key: string }>(`SELECT parent_id, order_key FROM content_nodes WHERE id = $1`, [id])).rows[0]);
    expect(onD, "D").toEqual({ parent_id: p2, order_key: "a0" });
    await expectSame(a!, joined, "A and D");
  }, 600_000);
});
