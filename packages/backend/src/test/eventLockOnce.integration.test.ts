// The workspace write lock is asked for once per transaction, however many writers and events in it take it: a note created
// with thousands of attributes sends the lock's statements once, not thousands of times. What a rolled-back savepoint took is
// given back by PostgreSQL, so the next writer asks again.
// SAFETY: writes nothing.
import { describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { q, withSavepoint, withTransaction } from "../db.js";
import { acquireEventAppendLock } from "../spine/eventLock.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");

/** Take the lock and answer how many statements that sent. */
async function take(workspaceId: string): Promise<number> {
  let sent = 0;
  await acquireEventAppendLock((text, params) => { sent++; return q(text, params); }, workspaceId);
  return sent;
}
const held = async () => Number((await q<{ n: string }>(`SELECT count(*)::text AS n FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid()`)).rows[0]!.n);

describe.skipIf(!isTestDb)("the workspace write lock in one transaction", () => {
  it("sends nothing when the transaction, or a savepoint released into it, already holds it", async () => {
    const ws = randomUUID();
    await withTransaction(async () => {
      await withSavepoint(async () => { expect(await take(ws)).toBeGreaterThan(0); });
      expect(await take(ws)).toBe(0);
      await withSavepoint(async () => { expect(await take(ws)).toBe(0); });
      expect(await held()).toBe(1);
      expect(await take(randomUUID())).toBeGreaterThan(0); // another workspace's lock is its own
    });
    await withTransaction(async () => { expect(await take(ws)).toBeGreaterThan(0); });
  });

  it("asks again after the savepoint that took it was rolled back", async () => {
    const ws = randomUUID();
    await withTransaction(async () => {
      await expect(withSavepoint(async () => { await take(ws); throw new Error("refused"); })).rejects.toThrow("refused");
      expect(await held()).toBe(0);
      expect(await take(ws)).toBeGreaterThan(0);
      expect(await held()).toBe(1);
    });
  });
});
