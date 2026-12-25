// Postgres drops a connection that is CHECKED OUT of the pool (a server restart or pg_terminate_backend
// while a transaction runs). pg-pool takes its own 'error' listener off a client while it is out, so before
// db.ts gave every client one of its own the client's 'error' event went unheard and the backend process
// exited (test centre, 2026-12-14). Here: the work on that connection fails, the process does not, the pool
// serves the next query, and the leader lock is free again for the next tick.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pool, q, queryOnSeparateConnection, withLeaderLock, withTransaction } from "../db.js";
import { needsPostgresServer } from "./helpers/pgliteSkips.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

const LOCK_KEY = 4_242_099_777;

async function terminate(pid: number): Promise<void> {
  const killed = await queryOnSeparateConnection<{ ok: boolean }>("SELECT pg_terminate_backend($1) AS ok", [pid]);
  expect(killed.rows[0]?.ok).toBe(true);
}

describe.skipIf(!isTestDatabase())("a pooled connection lost while it is in use", () => {
  let uncaught: unknown[] = [];
  const record = (error: unknown) => { uncaught.push(error); };
  beforeEach(() => { uncaught = []; process.prependListener("uncaughtException", record); });
  afterEach(() => { process.removeListener("uncaughtException", record); });

  it.skipIf(needsPostgresServer)("a checked-out client: its query rejects, the process stays up, the pool serves the next query", async () => {
    const client = await pool.connect();
    const pid = (await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid;
    // Not events.once: it rejects on the "error" that comes first.
    const ended = new Promise((resolve) => client.once("end", resolve));
    await terminate(pid);
    await ended;
    await expect(client.query("SELECT 1")).rejects.toThrow();
    client.release();
    expect(uncaught).toEqual([]);
    expect((await pool.query<{ n: number }>("SELECT 2 AS n")).rows[0]!.n).toBe(2);
  });

  it.skipIf(needsPostgresServer)("a transaction: withTransaction rejects, the process stays up, the next transaction commits", async () => {
    const attempt = withTransaction(async () => {
      const pid = (await q<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid;
      await terminate(pid);
      // Wait until the server has closed it, so the drop arrives while the transaction's client is still checked out.
      for (let i = 0; i < 100; i++) {
        const alive = await queryOnSeparateConnection("SELECT 1 FROM pg_stat_activity WHERE pid = $1", [pid]);
        if (alive.rowCount === 0) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
      await q("SELECT 1");
    });
    await expect(attempt).rejects.toThrow();
    expect(uncaught).toEqual([]);
    expect(await withTransaction(async () => (await q<{ n: number }>("SELECT 3 AS n")).rows[0]!.n)).toBe(3);
  });

  it.skipIf(needsPostgresServer)("the leader lock's connection: the work finishes, and the lock is free for the next tick", async () => {
    const result = await withLeaderLock({ key: LOCK_KEY }, async () => {
      const holder = await pool.query<{ pid: number }>(
        "SELECT pid FROM pg_locks WHERE locktype = 'advisory' AND classid = 0 AND objid = $1 AND granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database())",
        [LOCK_KEY],
      );
      const pid = holder.rows[0]!.pid;
      await terminate(pid);
      for (let i = 0; i < 100; i++) {
        if ((await pool.query("SELECT 1 FROM pg_stat_activity WHERE pid = $1", [pid])).rowCount === 0) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
      return "done";
    });
    expect(result).toEqual({ held: true, value: "done" });
    expect(uncaught).toEqual([]);
    expect(await withLeaderLock({ key: LOCK_KEY }, async () => "next tick")).toEqual({ held: true, value: "next tick" });
    const left = await pool.query("SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND classid = 0 AND objid = $1 AND database = (SELECT oid FROM pg_database WHERE datname = current_database())", [LOCK_KEY]);
    expect(left.rowCount).toBe(0);
  });
});
