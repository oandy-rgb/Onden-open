// A centre's process for the multi-process tests that stop a centre and copy its database the way a backup does (peerHubRestoreThreeProcess). server.ts has
// no SIGTERM handling of its own (in production the container's Postgres outlives it); on PGlite the folder must be closed before it is copied, so this entry
// ends the pool on SIGTERM, as the desktop's packages/desktop/src/serverEntry.mjs does for a device.
// RESTORED FROM A BACKUP: with ONDEN_TEST_RENEW_AFTER_RESTORE set to the path of scripts/lib/renewNodeId.sql, the database takes a new node id before the
// backend loads, the one rule every restore follows (scripts/restore.sh on a server, packages/desktop/src/nodeRenewal.mjs on a desktop).
//   fork("src/test/helpers/peerCentreEntry.ts", [], { cwd: process.cwd(), env, execArgv: ["--import", tsx] })
import { readFileSync } from "node:fs";

const db = await import("../../db.js");
const renewalSql = process.env.ONDEN_TEST_RENEW_AFTER_RESTORE;
if (renewalSql) {
  await db.pool.query(readFileSync(renewalSql, "utf8"));
  const row = (await db.pool.query(`SELECT * FROM pg_temp.onden_renew_after_restore(NULL, false)`)).rows[0] as { outcome?: string } | undefined;
  if (row?.outcome !== "renewed") throw new Error(`the restored centre did not take a new node id (${row?.outcome ?? "nothing"})`);
  await db.pool.query(`DROP FUNCTION IF EXISTS pg_temp.onden_renew_after_restore(text, boolean)`);
}
let closing = false;
process.on("SIGTERM", () => {
  if (closing) return;
  closing = true;
  void db.pool.end().catch(() => undefined).finally(() => process.exit(0));
});
await import("../../server.js");
