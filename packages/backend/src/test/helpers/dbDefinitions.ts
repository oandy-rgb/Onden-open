// What the schema's code looks like right now: every function, trigger and view in `public`, each with a hash of its
// definition. The suite takes this once after the database is migrated (globalSetup) and again when a test file ends
// (src/test/dbDefinitionsGuard.ts); any difference fails the run. It checks the database's behaviour, not the test text:
// a test that re-ran an old migration and put an old function back (mistakes.md, 2026-11-16) leaves a different hash
// whatever way it did it. A test that changes a definition on purpose has to undo it (`rerunMigration`, or a transaction
// it rolls back); there is no list of exceptions.
//
// One more line is read with them: whether this database is a device that joined a centre (it holds a `sync_peers` row of role
// `hub`). That is not a workspace's: the checks that ask it look at the whole database (services/dutyNode.ts takeDutyBack,
// services/peerJoin.ts), so a file that leaves such a row turns every later file's server into a device. It is the same
// kind of leftover as a changed function, and is caught the same way.
//
// So are the `default` workspace (by id) and the presence of its System account: schema.sql seeds them, requests without a
// sign-in act as that account (app.ts getNativeActor), and a later file of the same worker answers 401 when it is gone. The
// account's id is not compared: a file may remove it and put it back (systemActorRemoval.integration.test.ts).

/** One row per object: `kind name` and the md5 of its definition (the `default` workspace's id, and `present` for its System account). Extension-owned functions (pgroonga…) are left out:
 *  they are not ours and a server's extension version may differ. */
export const DEFINITIONS_SQL = `
  SELECT 'function ' || p.oid::regprocedure::text AS object, md5(pg_get_functiondef(p.oid)) AS hash
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.prokind IN ('f', 'p')
     AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
  UNION ALL
  SELECT 'trigger ' || c.relname || '.' || t.tgname, md5(pg_get_triggerdef(t.oid))
    FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public' AND NOT t.tgisinternal
  UNION ALL
  SELECT 'view ' || viewname, md5(definition) FROM pg_views WHERE schemaname = 'public'
  UNION ALL
  SELECT 'materialized view ' || matviewname, md5(definition) FROM pg_matviews WHERE schemaname = 'public'
  UNION ALL
  SELECT 'node role: a device that joined a centre (a sync_peers hub row)', 'joined' WHERE EXISTS (SELECT 1 FROM sync_peers WHERE peer_role = 'hub')
  UNION ALL
  SELECT 'default workspace', id::text FROM workspaces WHERE slug = 'default'
  UNION ALL
  SELECT 'default workspace: System account', 'present'
    FROM actors a JOIN workspaces w ON w.id = a.workspace_id WHERE w.slug = 'default' AND a.external_id = 'system'
  ORDER BY 1`;

/** `object` → definition hash. */
export type Definitions = Record<string, string>;

export interface Querier { query(sql: string): Promise<{ rows: Array<{ object: string; hash: string }> }> }

export async function readDefinitions(db: Querier): Promise<Definitions> {
  const { rows } = await db.query(DEFINITIONS_SQL);
  return Object.fromEntries(rows.map((r) => [r.object, r.hash]));
}

/** One line per object that is different, new or gone; empty when nothing changed. */
export function definitionChanges(before: Definitions, after: Definitions): string[] {
  const lines: string[] = [];
  for (const object of Object.keys({ ...before, ...after }).sort()) {
    if (before[object] === after[object]) continue;
    lines.push(`${object}: ${before[object] === undefined ? "was added" : after[object] === undefined ? "is gone" : "has a different definition"}`);
  }
  return lines;
}
