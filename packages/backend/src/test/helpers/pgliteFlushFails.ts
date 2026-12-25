// Run as its own process by pgliteDiskFlush.test.ts: every flush fails after the database is open, then one save.
// argv[2] is the database folder.
import fs from "node:fs";
import { PglitePool } from "../../dbPglite.js";

const pool = new PglitePool({ dataDir: process.argv[2]!, connectTimeoutMs: 30_000, ambientClient: () => undefined });
await pool.query("CREATE TABLE saves (n int)");
fs.fsyncSync = () => { throw Object.assign(new Error("simulated disk failure"), { code: "EIO" }); };
process.stdout.write("SAVING\n");
await pool.query("INSERT INTO saves VALUES (1)");
process.stdout.write("SAVED\n");
process.exit(0);
