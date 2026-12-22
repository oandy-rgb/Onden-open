// Is the database the browser app is using damaged? Postgres's own checker (the `amcheck` extension, shipped with PGlite)
// reads every btree index (`bt_index_check`, with `heapallindexed`: every row has its index entry) and every table,
// TOAST included (`verify_heapam`). Damage is what those report, or an error Postgres itself files under "data corrupted",
// "index corrupted", "internal" or "I/O" (SQLSTATE classes XX and 58). Any other failure means the check could not be
// finished — it is never reported as damage, and never as sound.
//
// PGlite runs one thing at a time, so the check is cut into SLICES: each slice holds the database for one job of the
// worker's queue and stops taking more work once SLICE_BUDGET_MS have gone by, so requests wait at most one slice
// (measured: docs/architecture/browser-app.md §22). A slice is a transaction that loads the extension and is
// rolled back: the saved copy never gains the extension's functions.
//
// When this runs (and what happens on damage): integrityWatch.ts.

import { sql } from "kysely";
import { onHeldConnection, openPgliteCopy, type HeldDatabase } from "../db.js";
import { openDatabaseFiles } from "./databaseFiles.js";
import type { SavedDatabase } from "./snapshotStore.js";

type CheckedDatabase = HeldDatabase;

/** Gives `work` the database for one slice, while nothing else uses it (the worker: a queue job holding the pool's connection). */
export type RunSlice = <T>(work: (database: CheckedDatabase) => Promise<T>) => Promise<T>;

export type IntegrityVerdict =
  | { kind: "sound"; relations: number; slices: number; totalMs: number; longestSliceMs: number }
  | { kind: "damaged"; relation: string }
  /** The check stopped for another reason (the extension missing, an unexpected error): try again another time. */
  | { kind: "unchecked"; reason: string };

/** A slice stops taking more work after this long; the work item running then still finishes (each is one index or a block range). */
export const SLICE_BUDGET_MS = 50;
/** A table is checked this many blocks (8 KiB each) at a time, so one big table does not hold the database in one go. */
export const HEAP_BLOCKS_PER_STEP = 256;

type Step = { kind: "index"; oid: number } | { kind: "heap"; oid: number; from: number; to: number };

const DAMAGE_CLASSES = ["XX", "58"];
function damageCode(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && DAMAGE_CLASSES.some((prefix) => code.startsWith(prefix));
}
const describe = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Every valid btree index and every table (TOAST tables too), as small steps. Temporary relations are skipped. */
async function listSteps(database: CheckedDatabase): Promise<Step[]> {
  const indexes = await sql<{ oid: number }>`
    SELECT c.oid::int AS oid FROM pg_class c JOIN pg_am a ON a.oid = c.relam JOIN pg_index i ON i.indexrelid = c.oid
    WHERE a.amname = 'btree' AND c.relpersistence <> 't' AND i.indisvalid AND i.indisready ORDER BY c.oid`.execute(database);
  const heaps = await sql<{ oid: number; blocks: number }>`
    SELECT c.oid::int AS oid, (pg_relation_size(c.oid) / current_setting('block_size')::int)::int AS blocks
    FROM pg_class c WHERE c.relkind IN ('r', 'm', 't') AND c.relpersistence <> 't' ORDER BY c.oid`.execute(database);
  const steps: Step[] = indexes.rows.map((row) => ({ kind: "index", oid: row.oid }));
  for (const heap of heaps.rows) {
    // An empty table is still looked at once (verify_heapam checks it can open it).
    for (let from = 0; from === 0 || from < heap.blocks; from += HEAP_BLOCKS_PER_STEP) {
      steps.push({ kind: "heap", oid: heap.oid, from, to: Math.max(0, Math.min(heap.blocks, from + HEAP_BLOCKS_PER_STEP) - 1) });
    }
  }
  return steps;
}

/** Runs one step; a problem found comes back as the relation's name. A relation dropped since the list was made is skipped. */
async function runStep(database: CheckedDatabase, step: Step): Promise<string | null> {
  if (step.kind === "index") {
    await sql`SELECT bt_index_check(c.oid::regclass, true) FROM pg_class c WHERE c.oid = ${step.oid}::oid`.execute(database);
    return null;
  }
  const size = await sql<{ name: string; blocks: number }>`
    SELECT c.relname AS name, (pg_relation_size(c.oid) / current_setting('block_size')::int)::int AS blocks
    FROM pg_class c WHERE c.oid = ${step.oid}::oid`.execute(database);
  const relation = size.rows[0];
  if (!relation) return null;
  const empty = relation.blocks === 0;
  // The table may have shrunk since the list was made (a vacuum): the range is cut to what is there now.
  const to = Math.min(step.to, relation.blocks - 1);
  if (!empty && step.from > to) return null;
  const problems = empty
    ? await sql<{ n: number }>`SELECT count(*)::int AS n FROM verify_heapam(${step.oid}::oid::regclass)`.execute(database)
    : await sql<{ n: number }>`
        SELECT count(*)::int AS n FROM verify_heapam(${step.oid}::oid::regclass, startblock => ${step.from}::bigint, endblock => ${to}::bigint)`.execute(database);
  return (problems.rows[0]?.n ?? 0) > 0 ? relation.name : null;
}

async function nameOf(database: CheckedDatabase, oid: number): Promise<string> {
  try {
    return (await sql<{ name: string }>`SELECT relname AS name FROM pg_class WHERE oid = ${oid}::oid`.execute(database)).rows[0]?.name ?? String(oid);
  } catch {
    return String(oid);
  }
}

/** One slice: from `steps[start]` on, until the budget is spent. Returns where the next slice starts, or the damage found. */
async function runSlice(database: CheckedDatabase, steps: Step[], start: number, budgetMs: number): Promise<{ next: number } | { damaged: string } | { unchecked: string }> {
  const began = performance.now();
  let at = start;
  let outcome: { next: number } | { damaged: string } | { unchecked: string } | undefined;
  await sql`BEGIN`.execute(database);
  try {
    await sql`CREATE EXTENSION IF NOT EXISTS amcheck`.execute(database);
    while (at < steps.length && (at === start || performance.now() - began < budgetMs)) {
      const step = steps[at]!;
      try {
        const found = await runStep(database, step);
        if (found !== null) { outcome = { damaged: found }; break; }
      } catch (error) {
        if (!damageCode(error)) { outcome = { unchecked: describe(error) }; break; }
        await sql`ROLLBACK`.execute(database); // the failed statement aborted the transaction: the name is read outside it
        await sql`BEGIN`.execute(database);
        outcome = { damaged: await nameOf(database, step.oid) };
        break;
      }
      at++;
    }
  } catch (error) {
    outcome = damageCode(error) ? { damaged: "(database)" } : { unchecked: describe(error) };
  } finally {
    await sql`ROLLBACK`.execute(database).catch(() => {});
  }
  return outcome ?? { next: at };
}

/** Checks the whole database a slice at a time through `runSliceJob`; requests run between two slices.
 *  `nextTurn` must give the event loop a turn (integrityWatch.ts `nextTurn`): PGlite in memory answers without one, so slice after
 *  slice would otherwise run as one unbroken chain of promises and a request's message would not even reach the queue until the
 *  whole check ended (measured in Chromium: the first request waited the full ~0.5 s check). Required, so no caller forgets it. */
export async function checkDatabase(runSliceJob: RunSlice, nextTurn: () => Promise<void>, budgetMs = SLICE_BUDGET_MS): Promise<IntegrityVerdict> {
  const began = performance.now();
  let steps: Step[];
  const listBegan = performance.now();
  try {
    steps = await runSliceJob((database) => listSteps(database));
  } catch (error) {
    return damageCode(error) ? { kind: "damaged", relation: "(catalog)" } : { kind: "unchecked", reason: describe(error) };
  }
  let at = 0;
  let slices = 1;
  let longestSliceMs = performance.now() - listBegan;
  while (at < steps.length) {
    await nextTurn();
    const sliceBegan = performance.now();
    let result: Awaited<ReturnType<typeof runSlice>>;
    try {
      result = await runSliceJob((database) => runSlice(database, steps, at, budgetMs));
    } catch (error) {
      return damageCode(error) ? { kind: "damaged", relation: "(database)" } : { kind: "unchecked", reason: describe(error) };
    }
    slices++;
    longestSliceMs = Math.max(longestSliceMs, performance.now() - sliceBegan);
    if ("damaged" in result) return { kind: "damaged", relation: result.damaged };
    if ("unchecked" in result) return { kind: "unchecked", reason: result.unchecked };
    at = result.next;
  }
  return { kind: "sound", relations: steps.length, slices, totalMs: Math.round(performance.now() - began), longestSliceMs: Math.round(longestSliceMs) };
}

/** The saved database (its image and the changes after it), opened apart from the app's own as the next start opens it, and checked
 *  the same way. Between two slices the worker answers requests. Rejects when it cannot be opened at all. */
export async function checkSavedDatabase(saved: SavedDatabase, nextTurn: () => Promise<void>): Promise<"sound" | "damaged"> {
  const files = await openDatabaseFiles(saved, { track: false });
  const copy = await openPgliteCopy(() => files.filesystem);
  try {
    const verdict = await checkDatabase((work) => work(onHeldConnection(copy)), nextTurn);
    return verdict.kind === "sound" ? "sound" : "damaged";
  } finally {
    await copy.close().catch(() => {});
  }
}
