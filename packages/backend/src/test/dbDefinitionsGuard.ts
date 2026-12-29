// Vitest setupFile: when a test file ends, the database's functions, triggers and views must be what they were after
// migration, the database must still be no device that joined a centre, and it must still hold the same `default` workspace and
// System account (helpers/dbDefinitions.ts). Behaviour guard,
// not a text scan: it does not matter how a test changed them.
// A file that leaves a difference fails here, named in the error with the objects that changed.
//   PGlite:   every file has its own database cut from the migrated template, so each is compared with the template's.
//   Postgres: the files of one database (the shared one, or a worker's copy of it) run one at a time, so each file is
//             compared with the state the file before it left there (a difference is reported once, at the file that made it).
// Importing db.js here would cache the real module before a test file's vi.mock(); PGlite databases are reached through the
// pool class and PGlite's own close() instead, and a Postgres file gets a connection of its own.
import { readFileSync, writeFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, expect } from "vitest";
import pg from "pg";
import { definitionChanges, readDefinitions, type Definitions } from "./helpers/dbDefinitions.js";

const baselineFile = process.env.ONDEN_DB_DEFINITIONS_FILE;
const opened = new Set<PGlite>();
const closedPrints: Definitions[] = [];

if (baselineFile && process.env.ONDEN_DB_DRIVER === "pglite") {
  const { PglitePool } = await import("../dbPglite.js");
  const open = PglitePool.prototype.database;
  const close = PGlite.prototype.close;
  // Only the file's own database: one the pool opens itself from the migrated template. A database a test hands the pool (onNode)
  // or builds by itself (a node, an empty or an old copy) is the test's own world and may be changed as it likes.
  PglitePool.prototype.database = async function (this: InstanceType<typeof PglitePool>) {
    const pool = this as unknown as { opened: unknown; settings: { loadDataDir?: unknown } };
    const ownsIt = pool.opened == null && pool.settings.loadDataDir !== undefined;
    const db = await open.call(this);
    if (ownsIt) opened.add(db);
    return db;
  };
  // A test file closes its database itself (pool.end() in its own afterAll, which runs before this one, or db.close()): read it first.
  PGlite.prototype.close = async function (this: PGlite) {
    if (opened.delete(this) && !this.closed) closedPrints.push(await readDefinitions(this));
    return close.call(this);
  };
  afterAll(async () => {
    const prints = [...closedPrints];
    for (const db of opened) if (!db.closed) prints.push(await readDefinitions(db));
    const baseline = JSON.parse(readFileSync(baselineFile, "utf-8")) as Definitions;
    const changes = prints.flatMap((now) => definitionChanges(baseline, now));
    if (changes.length > 0) fail(changes);
  });
} else if (baselineFile && /_test\b/.test(process.env.DATABASE_URL ?? "")) {
  afterAll(async () => {
    const lastFile = `${baselineFile}.last-${new URL(process.env.DATABASE_URL!).pathname.slice(1)}`;
    const before = JSON.parse(readFileSync(readLast(lastFile) ? lastFile : baselineFile, "utf-8")) as Definitions;
    const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();
    let now: Definitions;
    try { now = await readDefinitions(client); } finally { await client.end(); }
    writeFileSync(lastFile, JSON.stringify(now));
    const changes = definitionChanges(before, now);
    if (changes.length > 0) fail(changes);
  });
}

function readLast(file: string): boolean {
  try { readFileSync(file); return true; } catch { return false; }
}

function fail(changes: string[]): never {
  throw new Error(`${expect.getState().testPath} left the database's code, what kind of node it is, or the default workspace and its System account different from after migration (undo it with rerunMigration, remove the rows it added, use a workspace of your own, or run it in a transaction you roll back):\n  ${changes.join("\n  ")}`);
}
