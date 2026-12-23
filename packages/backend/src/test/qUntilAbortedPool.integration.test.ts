// db.qUntilAborted with every pooled connection busy, at several pool sizes: cancelling must not need a connection of the
// pool the abandoned statements are holding. db.ts is loaded afresh for each size, so this is a file of its own.
//
// Needs a database whose name ends in _test. Nothing here skips on PGlite, which has no second connection to cancel from.
import { afterEach, describe, expect, it, vi } from "vitest";
import { needsPostgresServer } from "./helpers/pgliteSkips.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

const load = async (poolSize: number) => {
  vi.stubEnv("PG_POOL_MAX", String(poolSize));
  vi.resetModules();
  return import("../db.js");
};
let db: Awaited<ReturnType<typeof load>>;
/** The test's own connections, outside the pool under test (psql's view of it). */
let watcher: import("pg").Client;

afterEach(async () => {
  await watcher?.end();
  await db.pool.end();
  vi.unstubAllEnvs();
});

describe.skipIf(!isTestDatabase())("statements of abandoned requests, with the pool full", () => {
  it.each([1, 3, 20])("pool of %i: they stop on a Postgres server, nothing else is held up (PGlite runs them to the end)", async (size) => {
    db = await load(size);
    if (needsPostgresServer) {
      const controller = new AbortController();
      const pending = db.qUntilAborted("SELECT pg_sleep(0.3)", undefined, controller.signal);
      setTimeout(() => controller.abort(new Error("gone")), 50);
      await expect(pending).resolves.toMatchObject({ rowCount: 1 });
      return;
    }
    const { default: pg } = await import("pg");
    watcher = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await watcher.connect();
    const running = async (): Promise<number[]> => (await watcher.query<{ pid: number }>(
      `SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND query = 'SELECT pg_sleep(20)' AND state = 'active'`)).rows.map((row) => row.pid);

    // Every connection busy, and one more request waiting for one; then all are abandoned at once.
    const controllers = Array.from({ length: size + 1 }, () => new AbortController());
    const results = controllers.map((controller) => db.qUntilAborted("SELECT pg_sleep(20)", undefined, controller.signal)
      .then(() => "finished", (error: Error) => error.message));
    await vi.waitFor(async () => expect((await running()).length).toBe(size), { timeout: 5000 });
    const abandoned = await running();
    expect(db.pool.waitingCount, "one request is queued for a connection").toBe(1);
    const unrelated = db.q("SELECT 1");
    const started = Date.now();
    for (const controller of controllers) controller.abort(new Error("gone"));
    expect(await Promise.all(results)).toEqual(controllers.map(() => "gone"));
    await expect(unrelated).resolves.toMatchObject({ rowCount: 1 });
    expect(Date.now() - started, "long before the statements' own 20 s, or the 10 s wait for a connection").toBeLessThan(3000);
    // the queued request never ran its statement, and nothing is left running
    await vi.waitFor(async () => expect(await running()).toEqual([]));

    // A cancel that arrives late has nothing to hit: an abandoned request's connection serves no later statement.
    const later = await Promise.all(Array.from({ length: size }, () => db.q<{ pid: number }>("SELECT pg_backend_pid() AS pid, pg_sleep(0.1)")));
    for (const { rows } of later) expect(abandoned).not.toContain(rows[0]!.pid);
  }, 30_000);
});
