// What a real Postgres can do to the backend's connections, done on purpose to one database of the server of DATABASE_URL (dbFaults.integration.test.ts).
// Every fault names which backend session it hit, read from pg_stat_activity of that one database, so a red run says what was cut:
//   * one session, any                          pg_terminate_backend of a random session of the database
//   * a session inside a transaction            the one whose xact_start is set (a write in flight)
//   * the leader-lock session                   the one holding withLeaderLock's session lock (the outbox drain, the exclusive periodic jobs)
//   * the LISTEN session                        the one whose last statement was LISTEN (db.ts listenToChannel)
//   * the whole server going away               with `container` set (FAULT_PG_CONTAINER): the container is restarted; otherwise the database stops taking
//                                               connections (ALLOW_CONNECTIONS false), every session of it is ended, and after a pause it takes them again.
// Only the database named here is touched (except the container restart, which is the whole server: never name a container other work uses); the admin connection goes to the server's `postgres` database and never to the one under test.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import pg from "pg";
import { quotedIdentifier, urlOfDatabase, withServer } from "../distSim/nodeDatabaseNames.js";

const run = promisify(execFile);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The test's own reads of the database under test are not the backend's sessions: a fault never picks them. */
const TEST_READER = "onden-db-faults-test";

export type Session = { pid: number; state: string | null; query: string; inTransaction: boolean; holdsAdvisory: boolean };

/** The client sessions of `database` other than this process's own admin connection. */
export async function sessionsOf(database: string): Promise<Session[]> {
  return withServer((c) => sessionsOn(c, database));
}

async function sessionsOn(c: pg.Client, database: string): Promise<Session[]> {
  return (await c.query<{ pid: number; state: string | null; query: string; in_tx: boolean; advisory: boolean }>(
    `SELECT a.pid, a.state, left(coalesce(a.query, ''), 120) AS query, a.xact_start IS NOT NULL AS in_tx,
            EXISTS (SELECT 1 FROM pg_locks l WHERE l.pid = a.pid AND l.locktype = 'advisory' AND l.granted) AS advisory
       FROM pg_stat_activity a
      WHERE a.datname = $1 AND a.backend_type = 'client backend' AND a.pid <> pg_backend_pid() AND a.application_name <> '${TEST_READER}'
      ORDER BY a.pid`, [database])).rows.map((r) => ({ pid: r.pid, state: r.state, query: r.query, inTransaction: r.in_tx, holdsAdvisory: r.advisory }));
}

async function terminate(pid: number): Promise<boolean> {
  return withServer(async (c) => (await c.query<{ ok: boolean }>(`SELECT pg_terminate_backend($1) AS ok`, [pid])).rows[0]?.ok === true);
}

export type SessionKind = "any" | "inTransaction" | "leaderLock" | "listen";
const matches: Record<SessionKind, (s: Session) => boolean> = {
  any: () => true,
  inTransaction: (s) => s.inTransaction && !/^LISTEN /i.test(s.query),
  // withLeaderLock's own connection: it took a session advisory lock with pg_try_advisory_lock and sits idle while the job runs on others (the event
  // lock is a transaction advisory lock of a writing transaction: not this one)
  leaderLock: (s) => s.holdsAdvisory && /pg_try_advisory_lock/.test(s.query),
  listen: (s) => /^LISTEN /i.test(s.query),
};

/** Wait up to `withinMs` for a session of `kind` of `database` (a transaction or a drain lasts milliseconds: the database is polled every few milliseconds on one
 *  admin connection). `pick` chooses among several (the caller's seeded rng). null when none showed up in time. */
export async function findSession(database: string, kind: SessionKind, pick: (n: number) => number, withinMs: number): Promise<Session | null> {
  const end = Date.now() + withinMs;
  return withServer(async (c) => {
    for (;;) {
      const found = (await sessionsOn(c, database)).filter(matches[kind]);
      if (found.length) return found[pick(found.length)]!;
      if (Date.now() > end) return null;
      await sleep(5);
    }
  });
}

/** End one session of `kind` of `database` (findSession's wait): what it hit, or null when none showed up in time. */
export async function terminateSession(database: string, kind: SessionKind, pick: (n: number) => number, withinMs: number): Promise<Session | null> {
  const end = Date.now() + withinMs;
  for (;;) {
    const hit = await findSession(database, kind, pick, Math.max(0, end - Date.now()));
    if (!hit) return null;
    if (await terminate(hit.pid)) return hit;
  }
}

/** The whole server goes away for `pauseMs`, then comes back. Container mode needs `podman` or `docker` on the PATH (whichever runs `container`). */
export async function serverOutage(database: string, pauseMs: number, container: string | undefined): Promise<string> {
  if (container) {
    const engine = await containerEngine(container);
    await run(engine, ["restart", "--time", "1", container]);
    await waitForServer(60_000);
    return `${engine} restart ${container}`;
  }
  await withServer((c) => c.query(`ALTER DATABASE ${quotedIdentifier(database)} ALLOW_CONNECTIONS false`));
  await withServer((c) => c.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`, [database]));
  await sleep(pauseMs);
  await withServer((c) => c.query(`ALTER DATABASE ${quotedIdentifier(database)} ALLOW_CONNECTIONS true`));
  return `refused connections for ${pauseMs} ms after ending every session`;
}

async function containerEngine(container: string): Promise<string> {
  for (const engine of ["podman", "docker"]) {
    try { await run(engine, ["inspect", "--format", "{{.Name}}", container]); return engine; } catch { /* not this one */ }
  }
  throw new Error(`FAULT_PG_CONTAINER=${container}: neither podman nor docker knows that container`);
}

async function waitForServer(withinMs: number): Promise<void> {
  const end = Date.now() + withinMs;
  for (;;) {
    try { await withServer((c) => c.query("SELECT 1")); return; } catch (error) {
      if (Date.now() > end) throw error;
      await sleep(300);
    }
  }
}

/** A short-lived connection to `database` (the database under test) for the test's own reads. */
export async function onDatabase<T>(database: string, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: urlOfDatabase(database), application_name: TEST_READER });
  c.on("error", () => undefined); // a fault of this test may end it too; the read then fails, the runner stays
  await c.connect();
  try { return await fn(c); } finally { await c.end().catch(() => undefined); }
}
