// D111 + the trash's removal: History is the one way back for a deleted note,
// and it keeps the tree whole. A live note never has a deleted parent — before
// this, an event restore of NODE_DELETED revived the root alone (its subtree
// stayed deleted unless "cascade" was ticked, and the preview defaulted it
// off), and could revive a child under a still-deleted parent.
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { describe, it, expect, beforeAll } from "vitest";
import { Hono } from "hono";
import { apiOnError } from "../httpError.js";
import { q, getWorkspaceId } from "../db.js";
import nodesRouter from "../routes/nodes.js";
import eventsRouter from "../routes/events.js";
import { seedClassTag } from "./helpers/seedClassTag.js";
import { withTransaction } from "../db.js";
import { trashNode } from "../services/nodeTrash.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";

const DB = process.env.DATABASE_URL ?? "";
const isTestDb = /onden_test(\?|$)/.test(DB) || /_test\b/.test(DB);

let currentActor: ActorCtx | null = null;
const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
app.onError(apiOnError);
app.use("*", async (c, next) => { c.set("actor", currentActor); await next(); });
app.route("/api/nodes", nodesRouter);
app.route("/api/events", eventsRouter);

const json = (method: string, body: unknown = {}) =>
  ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const stamp = Date.now();
const create = async (label: string, parentId: string | null = null): Promise<string> => {
  const res = await app.request("/api/nodes", json("POST", { title: `hr ${label} ${stamp}`, parent_id: parentId }));
  expect(res.status, label).toBe(201);
  return ((await res.json()) as { id: string }).id;
};
const del = async (id: string) => expect((await app.request(`/api/nodes/${id}`, { method: "DELETE" })).status).toBe(200);
const restore = (eventId: string, body: Record<string, unknown> = {}) =>
  app.request(`/api/events/${eventId}/restore`, json("POST", body));
const preview = async (eventId: string) =>
  (await (await app.request(`/api/events/${eventId}/preview`)).json()) as { preview: Record<string, unknown> };
const deletedAt = async (id: string): Promise<string | null> =>
  (await q<{ d: string | null }>(`SELECT deleted_at AS d FROM content_nodes WHERE id = $1`, [id])).rows[0]!.d;
const isLive = async (id: string) => (await deletedAt(id)) === null;
/** The event currently holding a deleted note deleted. */
const deleteEventOf = async (id: string): Promise<string> =>
  (await q<{ e: string }>(`SELECT deleted_by_event_id::text AS e FROM content_nodes WHERE id = $1`, [id])).rows[0]!.e;
const createEventOf = async (id: string): Promise<string> =>
  (await q<{ id: string }>(
    `SELECT id::text FROM domain_events WHERE target_id = $1 AND event_type = 'NODE_CREATED' ORDER BY domain_events.id LIMIT 1`, [id],
  )).rows[0]!.id;
const deletedView = async (): Promise<Array<{ id: number | string; target_id: string; restorable: boolean }>> => {
  const res = await app.request("/api/events?deleted=1&limit=500");
  expect(res.status).toBe(200);
  return ((await res.json()) as { events: Array<{ id: number | string; target_id: string; restorable: boolean }> }).events;
};

describe.skipIf(!isTestDb)("History restore keeps the tree whole (D111)", () => {
  beforeAll(async () => {
    await q(`INSERT INTO workspaces (name, slug) VALUES ('Test','default') ON CONFLICT (slug) DO UPDATE SET name=EXCLUDED.name`);
    const ws = await getWorkspaceId();
    currentActor = await persistActor(ws, { id: "hr-owner", name: "Owner", role: "admin", type: "human" });
  });

  it("restoring a deleted parent brings back its children, without ticking cascade", async () => {
    const p = await create("parent");
    const c = await create("child", p);
    const g = await create("grand", c);
    await del(p);
    expect(await isLive(c)).toBe(false);
    const deleteEvent = await deleteEventOf(p);

    const shown = await preview(deleteEvent);
    expect(shown.preview).toMatchObject({ kind: "node_undelete", currently_deleted: true, ancestor_count: 0, subtree_count: 2 });

    const res = await restore(deleteEvent, { cascade: false });
    expect(res.status).toBe(200);
    const restored = (await res.json()) as { restore_event_id: string };
    expect([await isLive(p), await isLive(c), await isLive(g)]).toEqual([true, true, true]);
    // Each child's way back is its own event, chained to the restore.
    const chained = await q<{ target_id: string }>(
      `SELECT target_id FROM domain_events WHERE event_type = 'NODE_UNDELETED' AND triggered_by_event_id = $1`,
      [restored.restore_event_id],
    );
    expect(chained.rows.map((r) => r.target_id).sort()).toEqual([c, g].sort());
  });

  it("restoring a child whose parent is deleted brings the parent back first", async () => {
    const p = await create("p2");
    const c = await create("c2", p);
    const sibling = await create("s2", p);
    await del(c);              // the child, on its own
    const childDelete = await deleteEventOf(c);
    await del(p);              // then its parent (with the sibling)
    expect(await isLive(sibling)).toBe(false);

    const shown = await preview(childDelete);
    expect(shown.preview).toMatchObject({ ancestor_count: 1, subtree_count: 0 });
    expect((shown.preview.ancestors as Array<{ id: string }>).map((a) => a.id)).toEqual([p]);

    expect((await restore(childDelete)).status).toBe(200);
    expect(await isLive(c)).toBe(true);
    expect(await isLive(p)).toBe(true);
    // Only the path comes back: the sibling was not part of this restore.
    expect(await isLive(sibling)).toBe(false);
    const parent = await q<{ parent_id: string }>(`SELECT parent_id FROM content_nodes WHERE id = $1`, [c]);
    expect(parent.rows[0]!.parent_id).toBe(p);
  });

  it("undoing 'created P' deletes P with its live child; undoing that brings both back", async () => {
    const p = await create("p3");
    const c = await create("c3", p);

    const shown = await preview(await createEventOf(p));
    expect(shown.preview).toMatchObject({ kind: "node_delete", currently_deleted: false, subtree_count: 1 });

    const res = await restore(await createEventOf(p));
    expect(res.status).toBe(200);
    const undo = (await res.json()) as { restore_event_id: string };
    expect(await isLive(p)).toBe(false);
    expect(await isLive(c), "the child is not left under a deleted parent").toBe(false);
    // The child's delete is chained to the undo, so it comes back with P.
    expect(await deleteEventOf(p)).toBe(undo.restore_event_id);
    const childCause = await q<{ t: string }>(
      `SELECT triggered_by_event_id::text AS t FROM domain_events WHERE id = $1`, [await deleteEventOf(c)]);
    expect(childCause.rows[0]!.t).toBe(undo.restore_event_id);

    expect((await restore(undo.restore_event_id)).status).toBe(200);
    expect([await isLive(p), await isLive(c)]).toEqual([true, true]);
  });

  // Random restore test, seed 1030443853: a note's own delete, restored after a later delete above it took the note along,
  // brought the note back without the child that both deletes took.
  const move = async (id: string, parentId: string) =>
    expect((await app.request(`/api/nodes/${id}`, json("PATCH", { parent_id: parentId }))).status).toBe(200);
  const undoDelete = async (id: string) =>
    expect((await app.request(`/api/nodes/${id}/undelete`, json("POST"))).status).toBe(200);
  const lives = async (...ids: string[]) => Promise.all(ids.map(isLive));
  const restored = async (eventId: string): Promise<string> => {
    const res = await restore(eventId);
    expect(res.status).toBe(200);
    return ((await res.json()) as { restore_event_id: string }).restore_event_id;
  };
  const previewed = async (eventId: string) => {
    const shown = (await preview(eventId)).preview as { ancestors: Array<{ id: string }>; subtree: Array<{ id: string }> };
    return { ancestors: shown.ancestors.map((a) => a.id), subtree: shown.subtree.map((d) => d.id).sort() };
  };

  it("seed 1030443853: restoring a note's delete after a delete above it took it along brings its child back too", async () => {
    const a = await create("1030-a");
    const b = await create("1030-b", a);
    const c = await create("1030-c");
    await del(a);
    const first = await deleteEventOf(a);
    await undoDelete(a);
    await move(a, c);
    await del(c);

    expect(await previewed(first)).toEqual({ ancestors: [c], subtree: [b] });
    await restored(first);
    expect(await lives(c, a, b)).toEqual([true, true, true]);
  });

  it("in a deeper tree it brings back the note, what is under it and the path to it, nothing beside them; redo and undo again agree", async () => {
    const top = await create("deep-top");
    const beside = await create("deep-beside", top);
    const mid = await create("deep-mid", top);
    const a = await create("deep-a");
    const b = await create("deep-b", a);
    const g = await create("deep-g", b);
    const gone = await create("deep-gone", b);
    await del(a);
    const first = await deleteEventOf(a);
    await undoDelete(a);
    await move(a, mid);
    await del(gone); // on its own: no restore of another delete brings it back
    await del(top);

    expect(await previewed(first)).toEqual({ ancestors: [top, mid], subtree: [b, g].sort() });
    const undo = await restored(first);
    expect(await lives(top, mid, a, b, g, beside, gone)).toEqual([true, true, true, true, true, false, false]);
    const redo = await restored(undo);
    expect(await lives(top, mid, a, b, g)).toEqual([true, true, false, false, false]);
    await restored(redo);
    expect(await lives(a, b, g, beside, gone)).toEqual([true, true, true, false, false]);
  });

  it("a chain of deletes up a tree: each earlier delete, restored, brings its own note back whole", async () => {
    const a = await create("chain-a");
    const b = await create("chain-b", a);
    const c = await create("chain-c", b);
    const d = await create("chain-d", c);
    const sibling = await create("chain-s", a);
    await del(c);
    const deletedC = await deleteEventOf(c);
    await undoDelete(c);
    await del(b);
    const deletedB = await deleteEventOf(b);
    await undoDelete(b);
    await del(a);

    await restored(deletedC);
    expect(await lives(a, b, c, d, sibling)).toEqual([true, true, true, true, false]);
    await del(a);
    await restored(deletedB);
    expect(await lives(a, b, c, d, sibling)).toEqual([true, true, true, true, false]);
  });

  it("a note left in the trash when the note above it came back still returns with its child from its own delete", async () => {
    const top = await create("left-top");
    const other = await create("left-other", top);
    const a = await create("left-a");
    const b = await create("left-b", a);
    await del(a);
    const first = await deleteEventOf(a);
    await undoDelete(a);
    await del(other);
    const otherDelete = await deleteEventOf(other);
    await move(a, top);
    await del(top);
    await restored(otherDelete); // brings `top` back bare, leaving `a` and `b` in the trash
    expect(await lives(top, other, a, b)).toEqual([true, true, false, false]);

    await restored(first);
    expect(await lives(a, b)).toEqual([true, true]);
  });

  it("a child deleted on its own stays deleted, even when one transaction deleted it and the note above", async () => {
    const top = await create("tx-top");
    const a = await create("tx-a");
    const b = await create("tx-b", a);
    const own = await create("tx-own", a);
    await del(a);
    const first = await deleteEventOf(a);
    await undoDelete(a);
    await move(a, top);
    await withTransaction(async () => {
      const ws = await getWorkspaceId();
      await trashNode(currentActor!, ws, own);
      await trashNode(currentActor!, ws, top);
    });

    await restored(first);
    expect(await lives(top, a, b, own)).toEqual([true, true, true, false]);
  });

  it("restoring the delete that only took a note along brings back that note alone", async () => {
    const top = await create("along-top");
    const a = await create("along-a", top);
    const b = await create("along-b", a);
    await del(top);
    await restored(await deleteEventOf(a));
    expect(await lives(top, a, b)).toEqual([true, true, false]);
  });

  it("History's Deleted view lists each delete to restore once, and drops it once restored", async () => {
    const p = await create("p4");
    const c = await create("c4", p);
    await del(p);
    const rows = await deletedView();
    const pRow = rows.find((r) => r.target_id === p);
    expect(pRow?.restorable).toBe(true);
    // The child comes back with its parent: not listed on its own.
    expect(rows.some((r) => r.target_id === c)).toBe(false);
    // A live note's old delete is not listed either.
    expect((await restore(String(pRow!.id))).status).toBe(200);
    const after = await deletedView();
    expect(after.some((r) => r.target_id === p || r.target_id === c)).toBe(false);
  });

  it("a deleted tag is listed in the Deleted view and comes back from it", async () => {
    const ws = await getWorkspaceId();
    const tagId = (await seedClassTag(ws, { name: `HR coll ${stamp}`, slug: `hr-coll-${stamp}`, nodeSlug: `tag-hr-coll-${stamp}` })).tagId;
    expect((await app.request(`/api/nodes/${tagId}`, { method: "DELETE" })).status).toBe(200);
    const row = (await deletedView()).find((r) => r.target_id === tagId);
    expect(row?.restorable).toBe(true);
    expect((await restore(String(row!.id))).status).toBe(200);
    expect(await isLive(tagId)).toBe(true);
  });

  it("the trash routes are gone", async () => {
    expect((await app.request("/api/nodes/trash")).status).toBe(404);
    expect((await app.request("/api/nodes/trash/empty", json("POST", { node_ids: [] }))).status).toBe(404);
  });
});
