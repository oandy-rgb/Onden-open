// PGlite (Postgres compiled to WASM) behind the same few methods db.ts uses from
// `pg.Pool`: query, connect, on, end. db.ts is the only importer.
//
// PGlite has ONE connection, and the backend assumes it can hold a client in a
// transaction while other code runs queries through the pool. On real Postgres
// those are two connections; here the second would wait for the first forever.
// Two rules keep that from deadlocking:
//   1. connect() is a FIFO mutex: whoever holds the client owns the database
//      until release(), so two requests' transactions never interleave.
//   2. pool.query() made from inside an open transaction (`ambientClient()`
//      answers with it) runs ON that transaction's client. A write the code
//      meant to commit separately (blobs.putBlob) therefore commits or rolls
//      back with the transaction; those writes are idempotent by content hash.
// Session-level advisory locks never block here (one session), and db.ts
// withLeaderLock() skips them. Design notes: docs/architecture/portable-backend.md.
//
// Durability: a folder on disk flushes every commit (pgliteDiskFs.ts); memory:// and a host's own `fs` do not.
//
// Memory and WAL (PGLITE_SETTINGS, recycleWal below): PGlite is Postgres in single-user mode, which has no checkpointer,
// so WAL is recycled only by an explicit CHECKPOINT, and a wasm heap never shrinks. Measurements and the reasons for
// each value: docs/architecture/browser-app.md §4.1.

import type { PGlite, PGliteOptions, Results } from "@electric-sql/pglite";
import type pg from "pg";
import { Kysely, PostgresAdapter, PostgresIntrospector, PostgresQueryCompiler, type CompiledQuery, type DatabaseConnection, type QueryResult } from "kysely";
import { log } from "./logger.js";

/** The Postgres settings every PGlite node starts with, on its command line (`-c name=value`): they hold for a new
 *  database and for a saved copy alike, whatever that copy's postgresql.conf says (copies made before these settings
 *  carry the server defaults: 128MB of buffers, 1GB of WAL). Values and measurements: browser-app.md §4.1.
 *  - shared_buffers: the database files are already in memory (the browser's MEMFS) or in the OS page cache (the
 *    desktop), so a big buffer pool is a second copy; 16MB keeps the wasm heap at the module's own 128MB minimum.
 *  - min/max_wal_size: the smallest allowed (two 16MB segments). In single-user mode they do not start a checkpoint by
 *    themselves; recycleWal() uses max_wal_size as its budget.
 *  - wal_recycle off: a CHECKPOINT deletes the segments it no longer needs instead of keeping them renamed for later, so
 *    one 16MB segment is left instead of two (a new one is made when needed: in memory that is cheap).
 *  - work_mem, maintenance_work_mem, temp_buffers: what one query or one index build may take from a heap that never
 *    gives memory back; a bigger sort spills to temporary files, which are freed when the query ends. */
const PGLITE_SETTINGS: Readonly<Record<string, string>> = {
  shared_buffers: "16MB",
  min_wal_size: "32MB",
  max_wal_size: "32MB",
  wal_recycle: "off",
  work_mem: "4MB",
  maintenance_work_mem: "16MB",
  temp_buffers: "2MB",
};

/** PGlite's own start parameters (single-user mode, no fsync, ...) with PGLITE_SETTINGS after them. A folder on disk
 *  turns fsync back on (pgliteDiskFs.ts durableStartParams). */
function pgliteStartParams(defaults: readonly string[]): string[] {
  return [...defaults, ...Object.entries(PGLITE_SETTINGS).flatMap(([name, value]) => ["-c", `${name}=${value}`])];
}

/** The checkpointer single-user Postgres lacks: CHECKPOINT once more than max_wal_size of WAL was written since the
 *  last one, so the WAL segments are recycled instead of piling up (in memory in the browser, then in every whole copy
 *  it saves). Call it while holding the connection (no transaction open). Answers whether it checkpointed. */
async function recycleWal(db: Pick<PGlite, "query" | "exec">): Promise<boolean> {
  const { rows } = await db.query<{ due: boolean }>(
    "SELECT pg_wal_lsn_diff(pg_current_wal_insert_lsn(), redo_lsn) > pg_size_bytes(current_setting('max_wal_size')) AS due FROM pg_control_checkpoint()",
  );
  if (!rows[0]?.due) return false;
  await db.exec("CHECKPOINT");
  return true;
}

/** How often the pool looks at the WAL (one small query), at most: often enough that a restore's batches cannot pile up
 *  much more than max_wal_size, rarely enough that ordinary requests do not pay for it. */
const WAL_CHECK_EVERY_MS = 1_000;

export type PgliteSettings = {
  /** `memory://`, a directory (Node), `idb://name` or `opfs-ahp://name` (browser). */
  dataDir: string;
  /** A tar from dumpDataDir(): the first open starts from it instead of an empty database. */
  loadDataDir?: () => Promise<Blob | undefined>;
  /** A file system of the host's own for the database directory (the browser worker's, browser/databaseFiles.ts); `dataDir` is then unused. */
  fs?: () => PGliteOptions["fs"];
  /** How long connect() may wait for the connection before failing (a stuck holder, not a busy one). */
  connectTimeoutMs: number;
  /** The client of the transaction the caller is inside, if any (db.ts passes its context slot). */
  ambientClient: () => PoolClientLike | undefined;
  /** Called when pool.query() runs inside an open transaction (see query()); throwing refuses it (tests). */
  onPoolQueryInTransaction?: (text: string) => void;
};

type QueryConfig = { text: string; values?: unknown[] };
export type PoolClientLike = {
  query: (text: string | QueryConfig, params?: unknown[]) => Promise<Pick<Results, "rows" | "fields"> & { rowCount: number | null; command: string }>;
  release: (err?: Error) => void;
};

/** The folder a data directory names, when it is one (PGlite reads an address without a scheme, or file://, as a folder). */
function diskFolder(dataDir: string): string | undefined {
  if (dataDir.startsWith("file://")) return dataDir.slice("file://".length);
  return dataDir === "" || dataDir.includes("://") ? undefined : dataDir;
}

export async function openPglite(settings: Pick<PgliteSettings, "dataDir" | "loadDataDir" | "fs">): Promise<PGlite> {
  const [{ PGlite, types }, { vector }, { pgcrypto }, { pg_trgm }, { amcheck }] = await Promise.all([
    import("@electric-sql/pglite"),
    import("@electric-sql/pglite-pgvector"),
    import("@electric-sql/pglite/contrib/pgcrypto"),
    import("@electric-sql/pglite/contrib/pg_trgm"),
    // Postgres's own damage checker, for the browser app's background check (browser/integrityCheck.ts). Only its files are
    // unpacked at start (≈ 22 KB gzip); nothing runs and the database gains nothing until a check loads it in a rolled-back transaction.
    import("@electric-sql/pglite/contrib/amcheck"),
  ]);
  const start = await settings.loadDataDir?.();
  const own = settings.fs?.(); // db.ts always passes the function; only the browser's host answers it
  const folder = own ? undefined : diskFolder(settings.dataDir);
  const disk = folder === undefined ? undefined : await import("./pgliteDiskFs.js");
  const fs = disk ? await disk.durableNodeFs(folder!) : own;
  const created = disk !== undefined && !disk.holdsDatabase(folder!);
  const startParams = pgliteStartParams(PGlite.defaultStartParams);
  const db = new PGlite(settings.dataDir, {
    extensions: { vector, pgcrypto, pg_trgm, amcheck },
    ...(fs ? { fs } : {}),
    startParams: disk ? disk.durableStartParams(startParams) : startParams,
    ...(start ? { loadDataDir: start } : {}),
    // Same as `pg`: bigint and numeric come back as strings (event cursors, parseBigintId).
    parsers: { [types.INT8]: (v: string) => v, [types.NUMERIC]: (v: string) => v },
  });
  await db.waitReady;
  if (created) disk!.flushTree(folder!);
  // db.ts sets TimeZone=UTC for every pooled session; there is one session here.
  await db.exec("SET TimeZone = 'UTC'");
  return db;
}

/** One connection that is already held: a client from PglitePool.connect(), or a PGlite of its own. */
type HeldConnection = { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }> };

/** Untyped Kysely (only its `sql` template is meant) over one held connection, for work on the database itself that runs
 *  outside the app's transactions and owns its own BEGIN/ROLLBACK: the browser app's damage check (browser/integrityCheck.ts). */
export type HeldDatabase = Kysely<Record<string, never>>;

export function onHeldConnection(connection: HeldConnection): HeldDatabase {
  const held: DatabaseConnection = {
    async executeQuery<R>(query: CompiledQuery): Promise<QueryResult<R>> {
      return { rows: (await connection.query(query.sql, [...query.parameters])).rows as R[] };
    },
    // eslint-disable-next-line require-yield
    async *streamQuery(): AsyncIterableIterator<never> { throw new Error("not supported on a held connection"); },
  };
  return new Kysely({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => ({
        init: async () => {}, acquireConnection: async () => held, releaseConnection: async () => {}, destroy: async () => {},
        beginTransaction: async () => { throw new Error("BEGIN and ROLLBACK are written out on a held connection"); },
        commitTransaction: async () => {}, rollbackTransaction: async () => {},
      }),
      createIntrospector: (kysely) => new PostgresIntrospector(kysely),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
}

/** FIFO lock whose waiters can give up, so a stuck holder surfaces as an error instead of a hang. */
class Mutex {
  private held = false;
  private readonly waiters: Array<(release: () => void) => void> = [];
  acquire(timeoutMs: number): Promise<() => void> {
    const release = () => {
      const next = this.waiters.shift();
      if (next) next(release);
      else this.held = false;
    };
    if (!this.held) {
      this.held = true;
      return Promise.resolve(release);
    }
    return new Promise((resolve, reject) => {
      const grant = (r: () => void) => { clearTimeout(timer); resolve(r); };
      const timer = setTimeout(() => {
        this.waiters.splice(this.waiters.indexOf(grant), 1);
        reject(new Error("timeout exceeded when trying to connect"));
      }, timeoutMs);
      this.waiters.push(grant);
    });
  }
}

export class PglitePool {
  private opened: Promise<PGlite> | null = null;
  /** Set by end(): who ended the pool. Once set nothing opens the database again (see refuseAfterEnd). */
  private endedBy: Error | null = null;
  private readonly mutex = new Mutex();
  private readonly listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  private walCheckedAt = 0;
  private walCheck: Promise<void> | null = null;
  // pg.Pool counters some diagnostics read.
  totalCount = 1;
  idleCount = 0;
  waitingCount = 0;

  constructor(private readonly settings: PgliteSettings) {}

  /** pg.Pool throws on use after end(); without this a late query would open a second, unclosed PGlite (an EMPTY database
   *  for memory://) and a job that outlived the pool would write into it with no trace. Starting again means a new
   *  PglitePool (no product path does: see dbClose.ts). The stack is the late caller's; `cause` is who ended the pool. */
  private refuseAfterEnd(use: string): void {
    if (this.endedBy) throw new Error(`the database pool was ended; ${use} was called after pool.end()`, { cause: this.endedBy });
  }

  /** The database handle, opened on first use; refused after end(). */
  async database(): Promise<PGlite> {
    this.refuseAfterEnd("database()");
    this.opened ??= openPglite(this.settings);
    return this.opened;
  }

  on(event: string, listener: (...args: unknown[]) => void): this {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
    return this;
  }
  listenerCount(event: string): number { return this.listeners.get(event)?.length ?? 0; }
  emit(event: string, ...args: unknown[]): boolean {
    for (const listener of this.listeners.get(event) ?? []) listener(...args);
    return this.listenerCount(event) > 0;
  }

  async connect(): Promise<PoolClientLike> {
    this.refuseAfterEnd("connect()");
    this.waitingCount++;
    let release: () => void;
    try { release = await this.mutex.acquire(this.settings.connectTimeoutMs); } finally { this.waitingCount--; }
    let released = false;
    return {
      query: (text, params) => {
        if (released) return Promise.reject(new Error("Client has already been released"));
        return this.run(text, params);
      },
      release: () => { if (!released) { released = true; release(); this.checkWalSoon(); } },
    };
  }

  /** After the connection is handed back: at most once per WAL_CHECK_EVERY_MS, queue a recycleWal() behind whoever waits
   *  (it takes the connection like any client, so it never runs inside someone's transaction). */
  private checkWalSoon(): void {
    if (this.walCheck || this.endedBy || !this.opened || Date.now() - this.walCheckedAt < WAL_CHECK_EVERY_MS) return;
    this.walCheckedAt = Date.now();
    this.walCheck = (async () => {
      const client = await this.connect();
      try { await recycleWal(await this.database()); } finally { client.release(); }
    })()
      .catch((error: unknown) => { if (!this.endedBy) log.warn("pglite", `recycling the WAL failed: ${error instanceof Error ? error.message : String(error)}`); })
      .finally(() => { this.walCheck = null; });
  }

  async query(text: string | QueryConfig, params?: unknown[]): ReturnType<PoolClientLike["query"]> {
    this.refuseAfterEnd("query()");
    const ambient = this.settings.ambientClient();
    if (ambient) {
      this.settings.onPoolQueryInTransaction?.(typeof text === "string" ? text : text.text);
      return ambient.query(text, params);
    }
    const client = await this.connect();
    try { return await client.query(text, params); } finally { client.release(); }
  }

  async end(): Promise<void> {
    this.endedBy ??= new Error("pool.end() was called here");
    await this.walCheck;
    if (!this.opened) return;
    const db = await this.opened;
    this.opened = null;
    if (!db.closed) await db.close();
  }

  private async run(text: string | QueryConfig, params?: unknown[]): ReturnType<PoolClientLike["query"]> {
    const db = await this.database(); // refuses after end(): a client that outlives it cannot reopen the database
    const sql = typeof text === "string" ? text : text.text;
    const values = params ?? (typeof text === "string" ? undefined : text.values);
    // pg runs a parameterless string on the simple protocol, which allows several statements
    // (migration files); PGlite's query() is always the extended protocol, which does not.
    const result = values === undefined ? (await db.exec(sql)).at(-1) ?? { rows: [], fields: [], command: "", rowCount: 0, affectedRows: 0 }
      : await db.query(sql, values);
    return { rows: result.rows as never[], fields: result.fields, command: result.command ?? "", rowCount: result.rowCount ?? result.affectedRows ?? null };
  }
}

/** PglitePool answers the part of pg.Pool that db.ts and better-auth's Kysely dialect call. */
export function asPgPool(pool: PglitePool): pg.Pool {
  return pool as unknown as pg.Pool;
}
