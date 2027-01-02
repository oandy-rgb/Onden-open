// The orphan-blob GC can't take a blob a write is about to reference.
// putBlob runs before the referencing event commits; the GC only takes
// orphans older than BLOB_GC_GRACE, and putting an existing orphan again
// refreshes it (services/blobs.ts).
// SAFETY: only runs against a *_test database; skips otherwise.

import { describe, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { dbDriver, q, queryOnSeparateConnection, withSavepoint, withTransaction } from "../db.js";
import { sha256Hex } from "../utils.js";
import { textWriter } from "../spine/deletedTexts.js";
import { storeBases } from "../spine/historyLayer.js";
import { putBlob } from "../services/blobs.js";
import { deleteUnreferencedBlobs } from "../services/purgedContent.js";
import { collectOrphanBlobs } from "../services/maintenance/prune.js";
import { pruneEvents } from "../db.js";
import { BLOB_UNREFERENCED_SQL, referencedBlobs, INK_MANIFEST_UNREFERENCED_SQL } from "../services/contentReferences.js";
import { needsSecondConnection } from "./helpers/pgliteSkips.js";

const DB = process.env.DATABASE_URL ?? "";
const isTestDb = /onden_test(\?|$)/.test(DB) || /_test\b/.test(DB);
const exists = async (hash: string) => (await q(`SELECT 1 FROM blobs WHERE hash = $1`, [hash])).rows.length === 1;
const age = (hash: string, interval: string) => q(`UPDATE blobs SET created_at = now() - $2::interval WHERE hash = $1`, [hash, interval]);
describe.skipIf(!isTestDb)("blob GC grace (DB)", () => {
  it("keeps a fresh orphan (a write that hasn't committed yet) and takes an old one", async () => {
    const fresh = await putBlob(`fresh ${randomUUID()}`);
    const old = await putBlob(`old ${randomUUID()}`);
    await age(old, "2 days");
    await collectOrphanBlobs();
    expect(await exists(fresh)).toBe(true);
    expect(await exists(old)).toBe(false);
  });

  // (as a subplan the events are read once per blob: with a few thousand of each, the clean-up ran into the statement's time limit)
  it.each([["blobs", "blobs b", BLOB_UNREFERENCED_SQL], ["big drawings", "ink_manifests m", INK_MANIFEST_UNREFERENCED_SQL]])(
    "reads every place that can name one of the %s once, not once for each", async (_kind, from, unreferenced) => {
      const plan = (await q<{ "QUERY PLAN": string }>(`EXPLAIN SELECT 1 FROM ${from} WHERE ${unreferenced}`)).rows.map((row) => row["QUERY PLAN"]).join("\n");
      expect(plan).toContain("domain_events");
      expect(plan).not.toContain("SubPlan");
    });

  // (the same for a permanent delete, which asks about every saved version of a note: a note saved a few hundred times could not be deleted)
  it("asking which of many blobs are still named reads each place once", async () => {
    const hashes = [await putBlob(`kept ${randomUUID()}`), ...Array.from({ length: 300 }, () => sha256Hex(randomUUID()))];
    const ws = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('Named blobs', $1) RETURNING id`, [randomUUID()])).rows[0]!.id;
    await q(`INSERT INTO domain_events (workspace_id, actor_type, actor_id, event_type, target_type, target_id, payload)
             VALUES ($1, 'user', 'u', 'NODE_UPDATED', 'node', $2, $3)`, [ws, randomUUID(), JSON.stringify({ overridden_value_ref: hashes[0] })]);
    // (over a handful of events the planner reads them once either way)
    await q(`INSERT INTO domain_events (workspace_id, actor_type, actor_id, event_type, target_type, target_id, payload)
             SELECT $1, 'user', 'u', 'NODE_UPDATED', 'node', gen_random_uuid(), jsonb_build_object('body_hash', i::text) FROM generate_series(1, 5000) i`, [ws]);
    await withTransaction(async () => {
      const reads = async () => Number((await q<{ n: string }>(
        `SELECT coalesce(seq_scan, 0) + coalesce(idx_scan, 0) AS n FROM pg_stat_xact_user_tables WHERE relname = 'domain_events'`)).rows[0]!.n);
      const before = await reads();
      expect([...await referencedBlobs([...hashes, hashes[0]!])]).toEqual([hashes[0]]);
      const read = await reads() - before;
      expect(read, "the events were read").toBeGreaterThan(0);
      expect(read, "not once for each blob").toBeLessThan(hashes.length / 10);
    });
  });

  it("putting an old orphan again (a new write with the same body) refreshes it, so the GC spares it", async () => {
    const body = `reused ${randomUUID()}`;
    const hash = await putBlob(body);
    await age(hash, "2 days");
    expect(await putBlob(body)).toBe(hash); // the racing write puts the same content
    await collectOrphanBlobs();
    expect(await exists(hash)).toBe(true);
  });

  it("duplicate bases are visible during a bundle and an unreferenced base after rollback expires", async () => {
    const content = `base ${randomUUID()}`;
    const hash = sha256Hex(content);
    const item = { kind: "blob", hash, content, base: true } as const;
    await expect(withTransaction(async () => {
      await storeBases([item, item]);
      expect(await exists(hash)).toBe(true);
      throw new Error("refuse the bundle");
    })).rejects.toThrow("refuse the bundle");
    // On PostgreSQL the independent put survives rollback. PGlite uses a single connection.
    expect(await exists(hash)).toBe(dbDriver === "postgres");
    await age(hash, "2 days");
    await collectOrphanBlobs();
    expect(await exists(hash)).toBe(false);
  });

  it("event pruning keeps what a restore needs: NODE_DELETED roots and blob-backed values", async () => {
    const ws = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('Prune events', $1) RETURNING id`, [randomUUID()])).rows[0]!.id;
    const target = randomUUID();
    const add = async (type: string, payload: object, txMeta: object = {}) => (await q<{ id: string }>(
      `INSERT INTO domain_events (id, workspace_id, actor_type, actor_id, event_type, target_type, target_id, payload, tx_meta, created_at)
       VALUES (nextval(pg_get_serial_sequence('domain_events','id')), $1, 'user', 'u', $2, 'node', $3, $4, $5, now() - interval '30 days')
       RETURNING id::text`, [ws, type, target, JSON.stringify(payload), JSON.stringify(txMeta)])).rows[0]!.id;
    const deleted = await add("NODE_DELETED", {});
    const inkSet = await add("ATTRIBUTE_SET", { key: "ink_data", value_ref: "abc" });
    const inkUndo = await add("ATTRIBUTE_SET", { key: "ink_data" }, { prev_field_values: { value_ref: "def" } });
    const plain = await add("NODE_MOVED", { parent_id: null });
    const latest = await add("NODE_MOVED", { parent_id: null }); // the workspace's head: answers are read there
    await pruneEvents({ graceDays: 7 });
    const left = new Set((await q<{ id: string }>(`SELECT id::text FROM domain_events WHERE workspace_id = $1`, [ws])).rows.map((r) => r.id));
    expect([...left].sort()).toEqual([deleted, inkSet, inkUndo, latest].sort());
    expect(left.has(plain)).toBe(false);
  });

  it.skipIf(needsSecondConnection)("putting a blob inside a long transaction doesn't block or deadlock another write of the same content", async () => {
    const a = `shared-a ${randomUUID()}`;
    const b = `shared-b ${randomUUID()}`;
    await putBlob(a); await putBlob(b);
    await age(await putBlob(a), "2 hours"); await age(await putBlob(b), "2 hours"); // the refresh path takes the row lock
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    // Transaction 1 puts a then b and stays open; transaction 2 puts b then a.
    const t1 = withTransaction(async () => { await putBlob(a); await putBlob(b); await gate; });
    const t2 = withTransaction(async () => { await putBlob(b); await putBlob(a); });
    const winner = await Promise.race([t2.then(() => "t2 done"), new Promise((r) => setTimeout(() => r("t2 blocked"), 3000))]);
    release();
    await t1; await t2;
    expect(winner).toBe("t2 done");
  });

  // A bundle that deletes one note for good and brings a version of another with the same words (stampedBundleTwoProcess, PROPS_SEED=414686241): put from another
  // connection, the text waited for the transaction that had deleted it, and that transaction for the text (57014 after 15 s, every time it was offered).
  it.each([
    ["a text", (content: string) => putBlob(content)],
    ["a text a bundle brings", (content: string) => storeBases([content, `beside ${content}`].map((t) => ({ kind: "blob", hash: sha256Hex(t), content: t, base: true }) as const))],
  ])("%s this transaction deleted is put back in it, and stays", async (_, put) => {
    const body = `the same words ${randomUUID()}`;
    const hash = await putBlob(body);
    await withTransaction(async () => {
      expect(await deleteUnreferencedBlobs([hash])).toEqual([hash]);
      await put(body);
      expect(await exists(hash)).toBe(true);
    });
    expect(await exists(hash)).toBe(true);
  });

  it("a delete that was rolled back is forgotten: the text is put on its own connection again", async () => {
    const hash = await putBlob(`kept words ${randomUUID()}`);
    await withTransaction(async () => {
      await expect(withSavepoint(async () => {
        await deleteUnreferencedBlobs([hash]);
        expect(textWriter(hash)).toBe(q);
        throw new Error("not this one");
      })).rejects.toThrow("not this one");
      expect(textWriter(hash)).toBe(queryOnSeparateConnection);
    });
    expect(await exists(hash)).toBe(true);
  });

  it("a body is stored under the SHA-256 of its bytes, with its size in bytes", async () => {
    const body = `筆記 ${randomUUID()}`;
    const hash = await putBlob(body);
    expect(hash).toBe(sha256Hex(body));
    expect((await q<{ content: string; size_bytes: number }>(`SELECT content, size_bytes::int AS size_bytes FROM blobs WHERE hash = $1`, [hash])).rows)
      .toEqual([{ content: body, size_bytes: Buffer.byteLength(body, "utf8") }]);
  });

  it("putting a body again within the hour leaves its row alone; after that it is refreshed", async () => {
    const body = `hot ${randomUUID()}`;
    const hash = await putBlob(body);
    const putAt = async () => (await q<{ at: string }>(`SELECT created_at::text AS at FROM blobs WHERE hash = $1`, [hash])).rows[0]!.at;
    await age(hash, "30 minutes");
    const recent = await putAt();
    await putBlob(body);
    expect(await putAt()).toBe(recent);
    await age(hash, "90 minutes");
    const older = await putAt();
    await putBlob(body);
    expect(await putAt()).not.toBe(older);
  });
});
