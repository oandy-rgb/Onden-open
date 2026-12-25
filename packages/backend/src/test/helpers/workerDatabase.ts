// Running several test files at once on one real Postgres: each vitest worker slot gets a database and a working directory of
// its own, and no test file knows about it. The files of one slot still run one after another on that slot's database, with the
// leftovers of the ones before, exactly as the whole suite did on the one shared database.
//
//   vitest.config.ts   testWorkers()            how many files run at once (1: PGlite, no database, ONDEN_TEST_WORKERS=1)
//   globalSetup.ts     createWorkerDatabases()  after the shared `…_test` database is built: one copy of it per slot
//                      dropWorkerDatabases()    when the run is over
//   workerSetup.ts     useWorkerSlot()          first setup file: points this process at its slot's database and directory
//
// What one database does not separate, and where it is handled: the backend's files under `<cwd>/content` (media, backup
// uploads, the site's git repository, the generated auth secret) — the slot's working directory below, which a test that
// starts a server process hands on as that process's `cwd`; pg_locks and
// pg_stat_activity list every database of the server — a query on them names current_database() itself.
import { mkdirSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { buildDatabase } from "./databaseBuild.js";
import { databaseName, isTestDatabase } from "./testDatabase.js";

/** A hosted runner for a public repository has 4 cores; more files at once than that only makes each of them slower. */
const MOST_WORKERS = 4;
/** The run's database before a worker rewrote DATABASE_URL. */
const SHARED_URL_ENV = "ONDEN_TEST_SHARED_DATABASE_URL";
const backendDir = resolve(fileURLToPath(import.meta.url), "../../../..");
/** Under node_modules so that no scan of the sources meets it, and so that packages still resolve from inside it. */
const slotsDir = join(backendDir, "node_modules/.onden-test-workers");

/** How many test files run at once: ONDEN_TEST_WORKERS, else one per core up to four, on a real `…_test` database only. */
export function testWorkers(): number {
  if (process.env.ONDEN_DB_DRIVER === "pglite" || !isTestDatabase()) return 1;
  const asked = process.env.ONDEN_TEST_WORKERS;
  if (asked !== undefined && !/^[1-9]\d*$/.test(asked)) throw new Error(`ONDEN_TEST_WORKERS=${asked}: a whole number from 1`);
  return asked ? Number(asked) : Math.min(MOST_WORKERS, availableParallelism());
}

/** The database of slot `slot`: `onden_test` → `onden_w2_test` (the name still ends in `_test`, which many files look for). */
export function workerDatabaseUrl(sharedUrl: string, slot: number): string {
  const url = new URL(sharedUrl);
  const stem = databaseName(sharedUrl).slice(0, -"_test".length); // testWorkers() > 1 only for a …_test name
  url.pathname = `/${encodeURIComponent(`${stem}_w${slot}_test`)}`;
  return url.toString();
}

async function onServer(sharedUrl: string, fn: (admin: pg.Client) => Promise<void>): Promise<void> {
  const url = new URL(sharedUrl);
  url.pathname = "/postgres";
  const admin = new pg.Client({ connectionString: url.toString() });
  await admin.connect();
  try { await fn(admin); } finally { await admin.end(); }
}

const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** One copy of the built shared database for every slot, and an empty `content` for each. `keep` (ONDEN_TEST_DB_KEEP=1) reuses what is
 *  there, leftovers included, and applies to each kept copy the migrations the shared database has just been given. */
export async function createWorkerDatabases(workers: number, keep: boolean): Promise<void> {
  if (workers < 2) return;
  const shared = process.env.DATABASE_URL!;
  process.env[SHARED_URL_ENV] = shared;
  if (!keep) rmSync(slotsDir, { recursive: true, force: true });
  await onServer(shared, async (admin) => {
    for (let slot = 1; slot <= workers; slot++) {
      const name = databaseName(workerDatabaseUrl(shared, slot));
      if (keep && (await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [name])).rowCount) {
        const copy = new pg.Client({ connectionString: workerDatabaseUrl(shared, slot) });
        await copy.connect();
        try { await buildDatabase(copy, false); } finally { await copy.end(); }
        continue;
      }
      await admin.query(`DROP DATABASE IF EXISTS ${quoted(name)} WITH (FORCE)`);
      // FILE_COPY for PGroonga's sake: the default strategy leaves its index files behind (helpers/distSim/postgresNodes.ts).
      await admin.query(`CREATE DATABASE ${quoted(name)} TEMPLATE ${quoted(databaseName(shared))} STRATEGY = FILE_COPY`);
    }
  });
  console.log(`[db] ${workers} test files at once, each worker on its own copy of ${databaseName(shared)}`);
}

export async function dropWorkerDatabases(workers: number, keep: boolean): Promise<void> {
  if (workers < 2 || keep) return;
  const shared = process.env[SHARED_URL_ENV]!;
  await onServer(shared, async (admin) => {
    for (let slot = 1; slot <= workers; slot++) await admin.query(`DROP DATABASE IF EXISTS ${quoted(databaseName(workerDatabaseUrl(shared, slot)))} WITH (FORCE)`);
  });
  rmSync(slotsDir, { recursive: true, force: true });
}

/** A directory that looks like packages/backend (every entry a link) except that `content` is its own. */
function slotDirectory(slot: number): string {
  const dir = join(slotsDir, String(slot));
  mkdirSync(join(dir, "content"), { recursive: true });
  for (const entry of readdirSync(backendDir)) {
    if (entry === "content" || entry === "node_modules") continue;
    try { symlinkSync(join(backendDir, entry), join(dir, entry)); } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; // an earlier file of this slot made it
    }
  }
  return dir;
}

/** In a worker, before anything reads DATABASE_URL or the working directory: take the slot's. A no-op in a run of one file at a time. */
export function useWorkerSlot(): void {
  const shared = process.env[SHARED_URL_ENV];
  if (!shared) return;
  const slot = Number(process.env.VITEST_POOL_ID);
  if (!Number.isInteger(slot) || slot < 1) throw new Error(`VITEST_POOL_ID=${process.env.VITEST_POOL_ID}: not a worker slot of this run`);
  process.env.DATABASE_URL = workerDatabaseUrl(shared, slot);
  // A child process started with this directory as its cwd (the multi-process tests): tsx reads the path aliases of the
  // tsconfig it finds there, and a link's relative paths would lead nowhere. Name the real one.
  process.env.TSX_TSCONFIG_PATH = join(backendDir, "tsconfig.json");
  process.chdir(slotDirectory(slot));
}
