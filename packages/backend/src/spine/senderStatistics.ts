// The sender's planner statistics, made current before it reads a change bundle (proposal own-node-transport-2026-11-22 §4.2 item 2; stampedMerge/README.md "成本").
//
// A bundle is read with a handful of statements per table, each looking rows up by key; the planner picks the index from the table's statistics. A server keeps
// them current with autovacuum. A desktop or browser node (PGlite) has no autovacuum and no maintenance of its own: a table that was never analyzed is planned on
// chance (stampedBundleScale.integration.test.ts: with none at all, four times the stamps read 14.4 times the rows in three runs of five).
//
// The rule is autovacuum's own (PostgreSQL's defaults, autovacuum_analyze_threshold 50 and autovacuum_analyze_scale_factor 0.1): a table the bundle reads is
// analyzed when it never was (`reltuples < 0`), or when more rows changed since its last analysis than 50 + 10 % of its rows. On a server autovacuum keeps every
// table under that line, so that rule does nothing there; a node without autovacuum gets the analysis a server would have made, at the moment it needs it, with no
// counter of its own to keep (the proposal said "every N exchanges": the change count is a better N, and the database already keeps it).
// The change count is not enough on its own: it lives in the cumulative statistics, which PostgreSQL drops after an unclean shutdown, and PGlite drops on EVERY
// reopen (measured: 5,100 changes before a clean close, 0 after; the same after a killed process). A browser tab or a desktop app is reopened all the time, so a
// table analyzed once while small would look fresh for ever. So also: the table's size on disk now against the pages its last analysis saw (`relpages`), which is
// in the catalog and survives a restart: off by more than 8 + 10 % of them is changed (review of PR #1940, round 1, point 4). That rule is not autovacuum's, so a
// server can see it too: a table whose size moved past 8 pages + 10 % without 50 + 10 % of its rows changing (rows that grew wide, a table that bloats before its
// vacuum) gets one ANALYZE more at the next bundle read, the first exchange after it and not the next (the analysis sets relpages to the size). It changes no
// result, only which plan the read takes (review of PR #1940, round 2).
//
// Inside the read snapshot (ANALYZE runs in a transaction block, read-only included: README "成本"). It writes no replicated state: statistics are this node's own,
// they are not in any bundle, snapshot or digest. A role that does not own a table gets a WARNING and no analysis (the read goes on, at the cost before this fix).
import { TABLES_A_NOTE_WRITE_FILLS, inBulkWrites, withSavepoint } from "../db.js";
import { log } from "../logger.js";
import { snapshotRows } from "./snapshotSql.js";

/** autovacuum_analyze_threshold and autovacuum_analyze_scale_factor, PostgreSQL's defaults. */
const ANALYZE_THRESHOLD = 50;
const ANALYZE_SCALE = 0.1;
/** The pages a table may grow or shrink by, past 10 % of what its last analysis saw, before it counts as changed (the change count's threshold, in pages). */
const PAGES_THRESHOLD = 8;

/** The tables of `tables` whose statistics a planner should not trust: never analyzed, or changed by more than autovacuum lets pass. */
async function staleStatistics(tables: readonly string[]): Promise<string[]> {
  const r = await snapshotRows<{ name: string }>(
    `SELECT c.relname::text AS name
       FROM pg_class c LEFT JOIN pg_stat_user_tables s ON s.relid = c.oid
      WHERE c.relname = ANY($1::text[]) AND c.relkind = 'r' AND c.relnamespace = 'public'::regnamespace
        AND (c.reltuples < 0 OR COALESCE(s.n_mod_since_analyze, 0) > $2::int + $3::float8 * c.reltuples
             OR abs(pg_relation_size(c.oid) / current_setting('block_size')::bigint - c.relpages) > $4::int + $3::float8 * c.relpages)
      ORDER BY 1`, [tables, ANALYZE_THRESHOLD, ANALYZE_SCALE, PAGES_THRESHOLD]);
  return r.rows.map((x) => x.name);
}

/** Analyze those of `tables` (every table the read will read: spine/stampedBundle.ts names them) whose statistics are stale (above). Returns the tables analyzed,
 *  none when every table's statistics are current (a table another transaction is analyzing is skipped, and still listed). Call inside the bundle's read
 *  snapshot, or inside a write (refreshStatisticsOfGrowingTables). */
export async function refreshSenderStatistics(tables: readonly string[]): Promise<string[]> {
  const stale = await staleStatistics(tables);
  // SKIP_LOCKED: a table another transaction is analyzing (a large write, db.ts) is about to have new statistics; waiting would hold this read or write
  // until that transaction commits.
  for (const t of stale) await snapshotRows(`ANALYZE (SKIP_LOCKED) "${t.replaceAll('"', '""')}"`);
  return stale;
}

/** Root writes between two checks of the tables a note write fills (refreshStatisticsOfGrowingTables): the check is one catalog query. */
const WRITES_PER_CHECK = 32;
let writesSinceCheck = 0;

/** Called by every root write (spine/mutate.ts), inside its transaction: every WRITES_PER_CHECK-th root write (one that rolls back counts too),
 *  the tables a note write fills are analyzed by the rule above when their statistics are stale. Why every write and not only a bundle read:
 *  a pooled connection keeps the generic plan it cached for a trigger's lookup or a foreign key's check while a table was small (one page, so a
 *  read of the whole table was the cheapest plan), and PostgreSQL makes it again only when the table's statistics change. A workspace that grows
 *  one write at a time on a node without autovacuum then reads every note, every version and every event at each save (issue #2001;
 *  versionCommitCost.integration.test.ts "one ordinary save reads no more rows after 2,000 more notes": 1,089 → 8,000–11,000 rows a save on
 *  Postgres 18, depending on which connection the pool gave the save). The ANALYZE invalidates those plans on every connection when this write
 *  commits; the next one is made for the table as it is. On a server autovacuum usually has analyzed the tables already (it comes round about
 *  once a minute), so the check mostly finds nothing; between two of its rounds it can find a table, and the write pays for that analysis.
 *  In the write's own transaction, not after it, so that what is analyzed when follows the order of the writes (no analysis racing the next one).
 *  A large write (db.ts withBulkWrites) brings its own statistics up to date and is left alone (and not counted); one transaction that makes
 *  many notes checks every WRITES_PER_CHECK of them, inside it (its own new rows count: ANALYZE in a transaction sees them). A failed analysis
 *  does not fail the write (its savepoint is rolled back; logged).
 *  What the write that runs it pays (spine/mutate.ts runs it after the authority check, under the workspace's event lock, so other writes of the
 *  workspace wait that long): measured on PGlite while a workspace grew to 2,000 notes one save at a time (versionCommitCost "one ordinary
 *  save"), 65 checks: 15 found nothing, 2.0 ms on average (at most 3.9); 50 analyzed one to five tables, 12.0 ms on average (at most 23); an
 *  ordinary save there takes about 29 ms. Not measured on a server.
 *  The counter is the process's: which write runs the check depends on the writes before it in the process. Within any WRITES_PER_CHECK
 *  consecutive root writes outside a large write, exactly one checks (growingTablesStatistics.integration.test.ts asserts no more than that). */
export async function refreshStatisticsOfGrowingTables(): Promise<void> {
  if (inBulkWrites() || ++writesSinceCheck < WRITES_PER_CHECK) return;
  writesSinceCheck = 0;
  try {
    await withSavepoint(() => refreshSenderStatistics(TABLES_A_NOTE_WRITE_FILLS));
  } catch (e) {
    log.warn("db", "statistics of the tables a write fills not refreshed", { reason: e instanceof Error ? e.name : "unknown" });
  }
}
