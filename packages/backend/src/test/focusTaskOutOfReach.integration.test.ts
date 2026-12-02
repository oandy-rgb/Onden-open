// A focus record whose task the reader of a node cannot read (the generator writes one directly; a person who loses the task after starting the record leaves the
// same row): the task's id goes to the reader's node with the record and stays there, kept on a stamp, while the column is empty because the note is not there
// (owner's decision on issue #2157: carry the id). Two things must hold: two nodes that exchanged hold the same stamps and the same values (issue #2157, seed 947487514),
// and a node filled from a snapshot of the node that holds the task is filled (the snapshot used to carry the id into the column: focus_sessions_task_id_fkey).
// spine/stampedMerge/README.md 「外鍵會清空的欄位」. Both engines.
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { q, withTransaction } from "../db.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { buildSourceWorld, capture, fillFrom, openNode, type SourceWorld } from "./helpers/stampedWorld.js";
import { admit, exchange, peerOf, resendAll, writeAsOwner, type Peer } from "./helpers/stampedBundleWorld.js";
import { sameEverywhere } from "./helpers/stampedEnding.js";
import { setModulesOn } from "./helpers/setModulesOn.js";
import { addressOfUnit, readUnit, sourceOf } from "../spine/stampedMerge/dbUnits.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

/** A holds the world. */
async function worldOnA(): Promise<{ a: Peer; na: RealNode; world: SourceWorld }> {
  const na = await openNode("a");
  open.push(na);
  const world = await buildSourceWorld(na);
  return { a: peerOf("A", na, world), na, world };
}
/** The owner's focus record on the note only the friend reads ("Friend only"), written on A as the generator writes it. */
async function writeRecord(na: RealNode, world: SourceWorld): Promise<string> {
  const record = randomUUID();
  await onNode(na, () => q(`INSERT INTO focus_sessions (id, workspace_id, actor_id, task_id, started_at, note) VALUES ($1, $2, $3, $4, now() - interval '10 minutes', 'on a note I cannot read')`,
    [record, world.ws, world.owner.id, world.secretNote]));
  return record;
}

/** The record as `node` holds it: the column, and the task id its unit says (the stamps' value over the column, readUnit). */
const recordOn = (node: RealNode, world: SourceWorld, record: string) => onNode(node, async () => {
  const column = (await q<{ t: string | null }>(`SELECT task_id::text AS t FROM focus_sessions WHERE id = $1`, [record])).rows[0]?.t;
  const unit = await withTransaction(() => readUnit(world.ws, addressOfUnit(sourceOf("focus_sessions"), record, "session")));
  const said = unit ? (JSON.parse(unit[0]!.value as string) as { task_id: string | null }).task_id : undefined;
  return { column, said };
});

/** The record's stamps and other heads on `node` (what a write of it would change), and what its stamps keep. */
const stampsOfRecord = (node: RealNode, world: SourceWorld, record: string) => onNode(node, async () => ({
  kept: (await q<{ k: unknown }>(`SELECT kept_value AS k FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'focus_sessions' AND row_key = $2 AND kept_value IS NOT NULL`, [world.ws, record])).rows.map((r) => r.k),
  stamps: (await q(`SELECT field, origin, seq::text, saw FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'focus_sessions' AND row_key = $2 ORDER BY field`, [world.ws, record])).rows,
  heads: (await q(`SELECT field, origin, seq::text FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'focus_sessions' AND row_key = $2 ORDER BY field, origin`, [world.ws, record])).rows,
}));

describe.skipIf(!isTestDb)("a focus record on a task the reader of a node cannot read", () => {
  it("A's record goes to B, the owner's node without that note: the same stamps and values on both, and B keeps the task's id", async () => {
    const { a, na, world } = await worldOnA();
    const nb = await openNode("b");
    open.push(nb);
    await fillFrom(nb, world, await capture(na, world, 1_000_000));
    const b = peerOf("B", nb, world);
    await admit(a, b); await admit(b, a);
    for (const p of [a, b]) await onNode(p.node, () => setModulesOn(p.ws, null));
    const record = await writeRecord(na, world);
    await exchange(a, b); await exchange(b, a); await exchange(a, b);
    expect(await recordOn(nb, world, record)).toEqual({ column: null, said: world.secretNote });
    await sameEverywhere([a, b]);
  }, 300_000);

  // issue #1974 item 2, option 甲: a row that comes back under the same id gives the column its id back, with no stamp of its own (every node works it out alike)
  it("the owner may read the task again and it reaches B: B's column holds the id again, no stamp is written for it, both nodes the same", async () => {
    const { a, na, world } = await worldOnA();
    const nb = await openNode("b");
    open.push(nb);
    await fillFrom(nb, world, await capture(na, world, 1_000_000));
    const b = peerOf("B", nb, world);
    await admit(a, b); await admit(b, a);
    for (const p of [a, b]) await onNode(p.node, () => setModulesOn(p.ws, null));
    const record = await writeRecord(na, world);
    await exchange(a, b); await exchange(b, a);
    const stampsBefore = await stampsOfRecord(nb, world, record);
    // the owner is given the friend's space; a wider scope does not send the old rows again by itself (README 「擴大範圍時，讀者握有的進度以下、範圍外的舊列不會補送」),
    // so A sends everything again, as that batch will have to
    await onNode(na, async () => {
      await writeAsOwner(a, `INSERT INTO space_members (space_id, actor_id, permission) VALUES ($1, $2, 'view')`, [world.secretSpace, world.owner.id]);
      await writeAsOwner(a, `UPDATE content_nodes SET title = 'Friend only (shared now)' WHERE id = $1`, [world.secretNote]);
    });
    await resendAll(a, b); await exchange(b, a); await exchange(a, b);
    expect(stampsBefore.kept).toHaveLength(1);
    expect(await recordOn(nb, world, record)).toEqual({ column: world.secretNote, said: world.secretNote });
    expect(await stampsOfRecord(nb, world, record)).toEqual({ ...stampsBefore, kept: [] });
    await sameEverywhere([a, b]);
  }, 300_000);

  // a unit with a stamp row of its own says its value there, so the id `*` still keeps for it is no longer its value: the note coming back does not give the column
  // that id (migration 243 sync_restore_kept_ids reads `*` only as sync_kept_ref does). Which value both nodes end with is issue #2237; here only that they are the same.
  it("B edits the record while the task is out of its reach, then the task reaches B: the old id is not given back, both nodes the same", async () => {
    const { a, na, world } = await worldOnA();
    const nb = await openNode("b");
    open.push(nb);
    await fillFrom(nb, world, await capture(na, world, 1_000_000));
    const b = peerOf("B", nb, world);
    await admit(a, b); await admit(b, a);
    for (const p of [a, b]) await onNode(p.node, () => setModulesOn(p.ws, null));
    const record = await writeRecord(na, world);
    await exchange(a, b); await exchange(b, a); await exchange(a, b);
    await onNode(nb, () => writeAsOwner(b, `UPDATE focus_sessions SET note = 'edited on B' WHERE id = $1`, [record]));
    await exchange(b, a); await exchange(a, b);
    await onNode(na, async () => {
      await writeAsOwner(a, `INSERT INTO space_members (space_id, actor_id, permission) VALUES ($1, $2, 'view')`, [world.secretSpace, world.owner.id]);
      await writeAsOwner(a, `UPDATE content_nodes SET title = 'Friend only (shared now)' WHERE id = $1`, [world.secretNote]);
    });
    await resendAll(a, b); await exchange(b, a); await exchange(a, b);
    expect(await recordOn(nb, world, record)).toEqual(await recordOn(na, world, record));
    await sameEverywhere([a, b]);
  }, 300_000);

  // the same rule on the node itself, with no exchange: the trigger on the named table (migration 243 sync_restore_kept_ids) gives the id back whoever makes the row
  it("a node that keeps the id makes a note under that id itself: the column takes the id back, no stamp is written for it", async () => {
    const { a, na, world } = await worldOnA();
    const [record, note] = [randomUUID(), randomUUID()];
    // the record as a node without its task holds it: the column empty, the id kept on its `*` (what storeUnit leaves; written here as a fixture)
    await onNode(na, () => writeAsOwner(a, `INSERT INTO focus_sessions (id, workspace_id, actor_id, task_id, started_at, note) VALUES ($1, $2, $3, NULL, now() - interval '10 minutes', 'kept')`,
      [record, world.ws, world.owner.id]));
    const text = (await onNode(na, () => q<{ t: string }>(`SELECT sync_logged_value(jsonb_populate_record(f, jsonb_build_object('task_id', $2::text)), 'session', 'task_id+started_at+ended_at+note+updated_at') AS t FROM focus_sessions f WHERE id = $1`, [record, note]))).rows[0]!.t;
    await onNode(na, () => withTransaction(() => q(`SELECT sync_kept_ref_put($1::uuid, 'focus_sessions', $2, 'session', $3)`, [world.ws, record, text])));
    const stampsBefore = await stampsOfRecord(na, world, record);
    expect(await recordOn(na, world, record)).toEqual({ column: null, said: note });
    await onNode(na, () => writeAsOwner(a, `INSERT INTO content_nodes (id, workspace_id, source_type, node_type, title, slug, markdown, space_id) VALUES ($1, $2, 'manual', 'content', 'Made here', $3, '', $4)`,
      [note, world.ws, `made-${note}`, world.spaceA]));
    expect(stampsBefore.kept).toHaveLength(1);
    expect(await recordOn(na, world, record)).toEqual({ column: note, said: note });
    expect(await stampsOfRecord(na, world, record)).toEqual({ ...stampsBefore, kept: [] });
  }, 300_000);

  it("a node filled from A's snapshot is filled: the column is empty there (the note is not), the id stays on the record's stamp", async () => {
    const { na, world } = await worldOnA();
    const record = await writeRecord(na, world);
    const nc = await openNode("c");
    open.push(nc);
    await fillFrom(nc, world, await capture(na, world, 1_000_000));
    expect(await recordOn(nc, world, record)).toEqual({ column: null, said: world.secretNote });
    expect(await recordOn(na, world, record)).toEqual({ column: world.secretNote, said: world.secretNote });
  }, 300_000);
});
