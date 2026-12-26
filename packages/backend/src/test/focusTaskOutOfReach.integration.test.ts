// A focus record whose task the reader of a node cannot read (the generator writes one directly; a person who loses the task after starting the record leaves the
// same row): the task's id goes to the reader's node with the record and stays in its column (owner's decision on issue #2157: carry the id; migration 265: no
// foreign key empties it, a reader reads a task that is not there as none). Two things must hold: two nodes that exchanged hold the same stamps and the same values
// (issue #2157, seed 947487514), and a node filled from a snapshot of the node that holds the task is filled. spine/stampedMerge/README.md 「指向別列的欄位」. Both engines.
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { q, withTransaction } from "../db.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { buildSourceWorld, capture, fillFrom, openNode, type SourceWorld } from "./helpers/stampedWorld.js";
import { admit, exchange, peerOf, resendAll, writeAsOwner, type Peer } from "./helpers/stampedBundleWorld.js";
import { sameEverywhere } from "./helpers/stampedEnding.js";
import { setModulesOn } from "./helpers/setModulesOn.js";
import { addressOfUnit, readUnit, sourceOf } from "../spine/stampedMerge/dbUnits.js";
import { editFocus, editFocusSchema } from "../modules/tasks/focus.js";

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
    expect(await recordOn(nb, world, record)).toEqual({ column: world.secretNote, said: world.secretNote });
    await sameEverywhere([a, b]);
  }, 300_000);

  // the column held the id all along: the note reaching B changes nothing of the record, and no stamp is written for it (every node alike)
  it("the owner may read the task again and it reaches B: B's column still holds the id, no stamp is written for it, both nodes the same", async () => {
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
    expect(stampsBefore.kept).toEqual([]);
    expect(await recordOn(nb, world, record)).toEqual({ column: world.secretNote, said: world.secretNote });
    expect(await stampsOfRecord(nb, world, record)).toEqual(stampsBefore);
    await sameEverywhere([a, b]);
  }, 300_000);

  // B writes the record while the task is not there. A record is one unit (task, times, sentence), so B's write sends the task too: the id B holds, never the
  // "no task" its readers see. The note reaching B later changes nothing of it.
  it("B edits the record's sentence while the task is out of its reach: both nodes keep the task, before and after it reaches B", async () => {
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
    const kept = { column: world.secretNote, said: world.secretNote };
    expect([await recordOn(na, world, record), await recordOn(nb, world, record)]).toEqual([kept, kept]);
    // the same through the person's own edit, which reads the record on B as one on no task
    expect(await onNode(nb, () => editFocus(world.owner, record, editFocusSchema.parse({ note: "edited on B again" })))).toMatchObject({ task_id: null });
    await exchange(b, a); await exchange(a, b);
    expect([await recordOn(na, world, record), await recordOn(nb, world, record)]).toEqual([kept, kept]);
    await onNode(na, async () => {
      await writeAsOwner(a, `INSERT INTO space_members (space_id, actor_id, permission) VALUES ($1, $2, 'view')`, [world.secretSpace, world.owner.id]);
      await writeAsOwner(a, `UPDATE content_nodes SET title = 'Friend only (shared now)' WHERE id = $1`, [world.secretNote]);
    });
    await resendAll(a, b); await exchange(b, a); await exchange(a, b);
    expect([await recordOn(na, world, record), await recordOn(nb, world, record)]).toEqual([kept, kept]);
    await sameEverywhere([a, b]);
  }, 300_000);

  // the same on the node itself, with no exchange: a record that names a note this node does not hold reads it as no task, and the note made here later is read
  // through it; nothing writes the record or its stamps
  it("a node holds a record naming a note it does not hold, then makes that note itself: the record reads it, no stamp is written for it", async () => {
    const { a, na, world } = await worldOnA();
    const [record, note] = [randomUUID(), randomUUID()];
    await onNode(na, () => writeAsOwner(a, `INSERT INTO focus_sessions (id, workspace_id, actor_id, task_id, started_at, note) VALUES ($1, $2, $3, $4, now() - interval '10 minutes', 'kept')`,
      [record, world.ws, world.owner.id, note]));
    const stampsBefore = await stampsOfRecord(na, world, record);
    expect(await recordOn(na, world, record)).toEqual({ column: note, said: note });
    await onNode(na, () => writeAsOwner(a, `INSERT INTO content_nodes (id, workspace_id, source_type, node_type, title, slug, markdown, space_id) VALUES ($1, $2, 'manual', 'content', 'Made here', $3, '', $4)`,
      [note, world.ws, `made-${note}`, world.spaceA]));
    expect(await recordOn(na, world, record)).toEqual({ column: note, said: note });
    expect(await stampsOfRecord(na, world, record)).toEqual(stampsBefore);
  }, 300_000);

  it("a node filled from A's snapshot is filled: the column holds the id there too (the note is not there)", async () => {
    const { na, world } = await worldOnA();
    const record = await writeRecord(na, world);
    const nc = await openNode("c");
    open.push(nc);
    await fillFrom(nc, world, await capture(na, world, 1_000_000));
    expect(await recordOn(nc, world, record)).toEqual({ column: world.secretNote, said: world.secretNote });
    expect(await recordOn(na, world, record)).toEqual({ column: world.secretNote, said: world.secretNote });
  }, 300_000);

  // the rule of this batch on a person's own edit: a record whose task is not here reads as one on no task, and editing only its sentence leaves the id its writer
  // wrote in the column (modules/tasks/focus.ts editFocus), as every other path does (migration 265)
  it("a record whose task is not here, edited in its sentence only: the column keeps the task's id", async () => {
    const { a, na, world } = await worldOnA();
    await onNode(na, () => setModulesOn(a.ws, null));
    const [record, gone] = [randomUUID(), randomUUID()];
    await onNode(na, () => writeAsOwner(a, `INSERT INTO focus_sessions (id, workspace_id, actor_id, task_id, started_at, ended_at, note) VALUES ($1, $2, $3, $4, now() - interval '20 minutes', now() - interval '10 minutes', 'before')`,
      [record, world.ws, world.owner.id, gone]));
    const edited = await onNode(na, () => editFocus(world.owner, record, editFocusSchema.parse({ note: "after" })));
    expect(edited, "the record reads as one on no task").toMatchObject({ task_id: null, note: "after" });
    expect(await recordOn(na, world, record), "the column keeps the id").toEqual({ column: gone, said: gone });
  }, 300_000);
});
