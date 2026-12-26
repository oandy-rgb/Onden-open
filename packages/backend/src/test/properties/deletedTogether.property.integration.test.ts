// "Deleted together" on one node: the new judgement (services/nodeTrash.ts restorePlan → deletedTogether: stamps and trash_groups, migration 230)
// against the one main made (helpers/trashChain.ts: this node's event chain), over random sequences of deletes and ways back. History batch 5 of
// docs/architecture/proposals/history-replication-2026-11-22.md: on a single server the answer must not change.
//
// Commands, on a small tree of notes made through the routes: delete a note (DELETE /api/nodes/:id), undo a delete (POST …/undelete), restore a
// recorded NODE_DELETED or NODE_UNDELETED event from History (restoreEvent, alone or with its cascade), delete a note and then one above it in ONE
// transaction (what History's rewind can do), several deletes and ways back in ONE transaction (one stamp for all of them), delete for good,
// and the upgrade: trash_groups emptied and migration 230 run again (sometimes on a trash whose deletes have no stamp, as before migration
// 190), so that at any point the trash may be one that came from before this change. After every command, for every note of the run that is
// deleted, the two judgements give the same notes in the same order.
//
// Size: RUNS runs (default 150) of up to MAX_COMMANDS (24) commands on NOTES (9) notes: 2 min 12 s on PGlite in one worker (2026-11-23, the
// cloud runner, another test file running beside it), 6 min 44 s inside a run of 65 files; 30 runs took 16 s. Larger runs: PROPS_RUNS (at most 500).
//
// The seed is new every run (PROPS_SEED replays one) and printed; a failure prints fast-check's shrunk command list. A red from a new seed is a
// finding: shrink it and pin it with `it.fails` (README of spine/stampedMerge, 「接上傳輸前必須完成」), never retry or fix the seed.
// SAFETY: skips unless DATABASE_URL points at a *_test database.
import { randomInt, randomUUID } from "node:crypto";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { getWorkspaceId, q, withTransaction } from "../../db.js";
import { purgeDeleted, restorePlan, trashNode, undeleteNode } from "../../services/nodeTrash.js";
import { previewEventRestore, restoreEvent } from "../../services/eventRestore/restore.js";
import { persistActor } from "../helpers/persistActor.js";
import { makeSpace } from "../helpers/spaceFixtures.js";
import { makeCaller } from "../helpers/stampedWorld.js";
import { inSeedOrder } from "../helpers/distSim/rng.js";
import { chainedTogether } from "../helpers/trashChain.js";
import { seedQ } from "../helpers/seedQ.js";
import { rerunMigration } from "../helpers/rerunMigration.js";
import type { ActorCtx } from "../../types.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const SEED = process.env.PROPS_SEED ? Number(process.env.PROPS_SEED) : randomInt(1, 2 ** 31 - 1);
const RUNS = process.env.PROPS_RUNS ? Math.min(Number(process.env.PROPS_RUNS), 500) : 150;
const NOTES = 9;
const MAX_COMMANDS = 24;

type World = { ws: string; owner: ActorCtx; call: ReturnType<typeof makeCaller>; ids: string[] };
type Command =
  | { kind: "delete"; at: number }
  | { kind: "undo"; at: number }
  | { kind: "restore"; type: "NODE_DELETED" | "NODE_UNDELETED"; pick: number; cascade: boolean }
  | { kind: "twoInOneTransaction"; at: number }
  | { kind: "severalInOneTransaction"; steps: Array<{ trash: boolean; at: number }> }
  | { kind: "upgrade"; withoutStamps: boolean }
  | { kind: "purge"; at: number };

const command: fc.Arbitrary<Command> = fc.oneof(
  { weight: 5, arbitrary: fc.record({ kind: fc.constant("delete" as const), at: fc.nat() }) },
  { weight: 3, arbitrary: fc.record({ kind: fc.constant("undo" as const), at: fc.nat() }) },
  { weight: 3, arbitrary: fc.record({ kind: fc.constant("restore" as const), type: fc.constantFrom("NODE_DELETED" as const, "NODE_UNDELETED" as const), pick: fc.nat(), cascade: fc.boolean() }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant("twoInOneTransaction" as const), at: fc.nat() }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant("severalInOneTransaction" as const), steps: fc.array(fc.record({ trash: fc.boolean(), at: fc.nat() }), { minLength: 2, maxLength: 5 }) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("upgrade" as const), withoutStamps: fc.boolean() }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("purge" as const), at: fc.nat() }) },
);
/** Parent of note i (index into the same list, or null): drawn per run. */
const shape = fc.array(fc.option(fc.nat(), { nil: null, freq: 3 }), { minLength: NOTES, maxLength: NOTES });

async function build(parents: Array<number | null>): Promise<World> {
  const ws = await getWorkspaceId();
  const owner = await persistActor(ws, { id: "", name: "Owner", role: "admin", type: "human" });
  const space = await makeSpace(ws, `Together ${randomUUID().slice(0, 6)}`, [{ id: owner.id, permission: "edit" }]);
  const call = makeCaller(owner);
  const ids: string[] = [];
  for (let i = 0; i < parents.length; i++) {
    const p = parents[i];
    const parent = p === null || p === undefined || i === 0 ? undefined : ids[p % i];
    ids.push((await call("POST", "/api/nodes", { id: randomUUID(), title: `n${i} ${randomUUID().slice(0, 6)}`, markdown: `n${i}`, space_id: space, ...(parent ? { parent_id: parent } : {}) })).id);
  }
  return { ws, owner, call, ids };
}

/** A command picks by index among rows in the order `build` made the notes (their ids are random: helpers/distSim/rng.ts inSeedOrder). */
const madeOrder = (w: World) => (r: { id: string }) => String(w.ids.indexOf(r.id)).padStart(6, "0");
const stateOf = async (w: World) => inSeedOrder((await q<{ id: string; deleted: boolean; parent: string | null }>(
  `SELECT id::text, deleted_at IS NOT NULL AS deleted, parent_id::text AS parent FROM content_nodes WHERE id = ANY($1::uuid[])`, [w.ids])).rows, madeOrder(w));
/** Deleted notes that can be deleted for good: every note under them is deleted too (a live one makes purgeDeleted refuse, and the
 *  commands never ask for a refusal: every refusal but the pinned one below is a failure). */
const purgeable = async (w: World, gone: Array<{ id: string }>) => inSeedOrder((await q<{ id: string }>(
  `WITH RECURSIVE below AS (SELECT n.id AS root, n.id FROM content_nodes n WHERE n.id = ANY($1::uuid[])
     UNION SELECT b.root, c.id FROM content_nodes c JOIN below b ON c.parent_id = b.id)
   SELECT r.id::text FROM content_nodes r WHERE r.id = ANY($1::uuid[])
      AND NOT EXISTS (SELECT 1 FROM below b JOIN content_nodes c ON c.id = b.id WHERE b.root = r.id AND c.deleted_at IS NULL)`, [gone.map((g) => g.id)])).rows, madeOrder(w));

async function run(w: World, c: Command): Promise<void> {
  const rows = await stateOf(w);
  const live = rows.filter((r) => !r.deleted);
  const gone = rows.filter((r) => r.deleted);
  if (c.kind === "delete" && live.length) await w.call("DELETE", `/api/nodes/${live[c.at % live.length]!.id}`);
  if (c.kind === "undo" && gone.length) await w.call("POST", `/api/nodes/${gone[c.at % gone.length]!.id}/undelete`, {});
  if (c.kind === "purge") {
    const can = await purgeable(w, gone);
    if (can.length) await purgeDeleted(w.owner, w.ws, can[c.at % can.length]!.id, { expected: null });
  }
  if (c.kind === "restore") {
    const events = (await q<{ id: string }>(`SELECT id::text FROM domain_events WHERE workspace_id = $1 AND event_type = $2 AND target_id = ANY($3::text[]) ORDER BY domain_events.id`,
      [w.ws, c.type, w.ids])).rows;
    if (!events.length) return;
    const eventId = events[c.pick % events.length]!.id;
    // a refusal is an answer (the event of a note deleted for good answers that it is gone: seeds 1571509623 and 589374866); a throw is a failure
    await restoreEvent(eventId, { actor: w.owner, workspaceId: w.ws, cascade: c.cascade });
  }
  if (c.kind === "severalInOneTransaction") {
    // each step: delete a live note, or bring a deleted one back (the undo toast's undeleteNode), all under one stamp
    await withTransaction(async () => {
      for (const step of c.steps) {
        const now = await stateOf(w);
        const pool = now.filter((r) => r.deleted !== step.trash);
        if (!pool.length) continue;
        const id = pool[step.at % pool.length]!.id;
        if (step.trash) await trashNode(w.owner, w.ws, id);
        else await undeleteNode(w.owner, w.ws, id);
      }
    });
  }
  if (c.kind === "upgrade") {
    // the trash as it is before this change: no groups (and, sometimes, no stamp on the deletes: before migration 190); then the migration
    if (c.withoutStamps) {
      await seedQ(`DELETE FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'content_nodes' AND field = 'deleted'
                    AND row_key = ANY($2::text[]) AND row_key IN (SELECT id::text FROM content_nodes WHERE deleted_at IS NOT NULL)`, [w.ws, w.ids]);
    }
    await seedQ(`DELETE FROM trash_groups`);
    await rerunMigration("230_trash_groups");
  }
  if (c.kind === "twoInOneTransaction") {
    // a live note with a live ancestor: the note first, then the ancestor, in one transaction
    const byId = new Map(rows.map((r) => [r.id, r]));
    const pairs = live.flatMap((r) => {
      const above: string[] = [];
      for (let p = r.parent; p && byId.get(p) && !byId.get(p)!.deleted; p = byId.get(p)!.parent) above.push(p);
      return above.map((a) => [r.id, a] as const);
    });
    if (pairs.length) {
      const [below, above] = pairs[c.at % pairs.length]!;
      await withTransaction(async () => { await trashNode(w.owner, w.ws, below); await trashNode(w.owner, w.ws, above); });
    }
  }
}

describe.skipIf(!isTestDb)("deleted together: stamps and groups judge as the event chain did, on one node", () => {
  // Seed 1571509623 (2026-11-23): restoring the delete of a note deleted for good threw AuthorityError (403), because the authority check asked
  // about a note that has no row. History shows an event about a note only to its readers (services/eventVisibility.ts), and a note deleted for
  // good has none: restore answers as its preview does, like a missing event (404), to everyone (services/eventRestore/restore.ts unseenEvent).
  const deleteEventOf = async (w: World, id: string) =>
    (await q<{ id: string }>(`SELECT id::text FROM domain_events WHERE workspace_id = $1 AND event_type = 'NODE_DELETED' AND target_id = $2`, [w.ws, id])).rows[0]!.id;
  const eventCount = async (w: World) => (await q<{ n: string }>(`SELECT count(*)::text AS n FROM domain_events WHERE workspace_id = $1`, [w.ws])).rows[0]!.n;

  it("restoring the delete of a note deleted for good answers as its preview does (404, like a missing event), not a refusal of access, and writes nothing", async () => {
    const w = await build([null]);
    await w.call("DELETE", `/api/nodes/${w.ids[0]}`);
    await purgeDeleted(w.owner, w.ws, w.ids[0]!, { expected: null });
    const deleted = await deleteEventOf(w, w.ids[0]!);
    const preview = await previewEventRestore(deleted, { actor: w.owner, workspaceId: w.ws });
    const before = await eventCount(w);
    expect(await restoreEvent(deleted, { actor: w.owner, workspaceId: w.ws, cascade: false })).toEqual(preview);
    expect(preview).toMatchObject({ code: "not_found", status: 404 });
    expect(await eventCount(w)).toBe(before);
  });

  // Seed 589374866: with `cascade`, one chained event about a note deleted for good. The whole restore is refused the same way and writes nothing.
  it("restoring a delete with its cascade, one note of which was deleted for good since, is refused as not found and brings nothing back", async () => {
    const w = await build([null, 0]);
    await w.call("DELETE", `/api/nodes/${w.ids[0]}`);
    await purgeDeleted(w.owner, w.ws, w.ids[1]!, { expected: null });
    const before = await eventCount(w);
    expect(await restoreEvent(await deleteEventOf(w, w.ids[0]!), { actor: w.owner, workspaceId: w.ws, cascade: true })).toMatchObject({ code: "not_found", status: 404 });
    expect((await stateOf(w)).map((r) => r.deleted)).toEqual([true]);
    expect(await eventCount(w)).toBe(before);
  });

  // The refusal: a member outside the space cannot tell a note deleted for good from one that still exists. Both answer as the preview does.
  it("a member outside the space restoring the delete of a note deleted for good, and of one in the trash, gets the same answer as the preview for each and writes nothing", async () => {
    const w = await build([null, null]);
    const outsider = await persistActor(w.ws, { id: "", name: "Outsider", role: "member", type: "human" });
    await w.call("DELETE", `/api/nodes/${w.ids[0]}`);
    await w.call("DELETE", `/api/nodes/${w.ids[1]}`);
    await purgeDeleted(w.owner, w.ws, w.ids[0]!, { expected: null });
    const before = await eventCount(w);
    const answers = [];
    for (const id of w.ids) {
      const ev = await deleteEventOf(w, id);
      const answer = await restoreEvent(ev, { actor: outsider, workspaceId: w.ws, cascade: false });
      expect(answer).toEqual(await previewEventRestore(ev, { actor: outsider, workspaceId: w.ws }));
      answers.push({ ...answer, detail: undefined });
    }
    expect(answers[0]).toEqual(answers[1]);
    expect(answers[0]).toMatchObject({ code: "not_found", status: 404 });
    expect(await eventCount(w)).toBe(before);
    expect((await stateOf(w)).map((r) => r.deleted)).toEqual([true]);
  });

  it(`random deletes and ways back (seed ${SEED})`, async () => {
    console.log(`[deletedTogether props] seed ${SEED}, ${RUNS} runs (replay: PROPS_SEED=${SEED} PROPS_RUNS=${RUNS})`);
    await fc.assert(fc.asyncProperty(shape, fc.array(command, { minLength: 1, maxLength: MAX_COMMANDS }), async (parents, commands) => {
      const w = await build(parents);
      for (const [step, c] of commands.entries()) {
        await run(w, c);
        for (const r of (await stateOf(w)).filter((row) => row.deleted)) {
          const plan = (await restorePlan(w.ws, r.id, { ownDelete: false })).subtree.map((row) => row.id);
          expect(plan, `after command ${step} (${c.kind}), note ${w.ids.indexOf(r.id)}`).toEqual(await chainedTogether(w.ws, r.id));
        }
      }
    }), { seed: SEED, numRuns: RUNS });
  }, 1_800_000);
});
