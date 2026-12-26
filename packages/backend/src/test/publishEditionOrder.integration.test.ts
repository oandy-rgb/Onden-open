// The owner may retry after losing a response. Deletion, publication, their
// events and the two pending outputs must agree on the same live edition.
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { q, withTransaction } from "../db.js";
import { IdempotentReplay, withIdempotencyKey } from "../spine/mutate.js";
import { buildAndEnqueueSnapshot, removeEdition } from "../modules/website/publishing/snapshot.js";
import { persistActor } from "./helpers/persistActor.js";
import { setWorkspaceOwner } from "./helpers/setOwner.js";

async function garden() {
  const ws = (await q<{ id: string }>("INSERT INTO workspaces (name,slug) VALUES ('Garden',$1) RETURNING id", [randomUUID()])).rows[0]!.id;
  const owner = await persistActor(ws, { id: "author", name: "Author", role: "admin", type: "human" });
  const publish = () => buildAndEnqueueSnapshot(ws, owner, { title: "Garden", expectedHash: undefined });
  const first = await publish(), live = await publish();
  const remove = () => removeEdition(owner, ws, first.id);
  const state = async () => ({
    editions: (await q<{ id: string }>("SELECT id FROM publish_snapshots WHERE workspace_id=$1 ORDER BY created_at", [ws])).rows.map(r => r.id),
    removals: (await q("SELECT id FROM domain_events WHERE workspace_id=$1 AND event_type='PUBLISH_SNAPSHOT_REMOVED'", [ws])).rows.length,
    outputs: (await q<{ kind: string; edition: string }>("SELECT effect_kind AS kind, payload->>'snapshotId' AS edition FROM outbox WHERE workspace_id=$1 AND status='pending' AND effect_kind IN ('pages_push','site_bundle') ORDER BY kind", [ws])).rows,
  });
  return { ws, publish, first, live, owner, remove, state };
}

describe.skipIf(!/_test\b/.test(process.env.DATABASE_URL ?? ""))("site edition transactions", () => {
  it("refuses a former owner even if the route had already checked the account", async () => {
    const { ws, state, publish, remove } = await garden();
    const before = await state();
    const next = await persistActor(ws, { id: "reader", name: "New owner", role: "editor", type: "human" });
    await setWorkspaceOwner(ws, next.id);
    await expect(remove()).rejects.toMatchObject({ name: "AuthorityError" });
    await expect(publish()).rejects.toMatchObject({ name: "AuthorityError" });
    expect(await state()).toEqual(before);
  });

  it("orders two publications even when the transaction start time is identical", async () => {
    const { publish, remove, state } = await garden();
    const newest = await withTransaction(async () => { await publish(); return publish(); });
    await remove();
    expect((await state()).editions.at(-1)).toBe(newest.id);
    expect((await state()).outputs.map(row => row.edition)).toEqual([newest.id, newest.id]);
  });

  it("claims a publish retry only once, including when two requests arrive together", async () => {
    const { publish, state } = await garden();
    const key = randomUUID();
    const send = () => withIdempotencyKey(key, publish);
    const results = await Promise.allSettled([send(), send()]);
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(results.find(r => r.status === "rejected")?.reason).toBeInstanceOf(IdempotentReplay);
    expect((await state()).editions).toHaveLength(3);
  });

  it("rolls the edition, event, outputs and retry key back together", async () => {
    const { state, remove, live } = await garden();
    const before = await state();
    const key = randomUUID();
    const retry = () => withIdempotencyKey(key, remove);
    await expect(withTransaction(async () => { await retry(); throw Error("abort publication"); })).rejects.toThrow("abort publication");
    expect(await state()).toEqual(before);
    await retry();
    await expect(retry()).rejects.toBeInstanceOf(IdempotentReplay);
    expect(await state()).toMatchObject({ editions: [live.id], removals: 1 });
  });

  it("a concurrent publish and removal of a past edition leave only the newest output queued", async () => {
    const { state, publish, remove, live } = await garden();
    const [newest] = await Promise.all([publish(), remove()]);
    expect(await state()).toEqual({ editions: [live.id, newest.id], removals: 1, outputs: [
      { kind: "pages_push", edition: newest.id }, { kind: "site_bundle", edition: newest.id },
    ] });
  });
});
