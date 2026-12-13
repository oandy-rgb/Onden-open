// A label that exists ONLY in the tests of a label carried later (own-node transport N3; services/labelRealign.ts): a table this version carries in a bundle that no
// migration makes, so a test can stand where a later version will, which adds a table to UNIT_SOURCES after devices joined. Off unless the variable below says
// so, exactly; then stampedMerge/dbUnits.ts adds its RowSource and snapshotTables.ts its snapshot entry when they load, and `takeUpLateTestLabel` (server.ts,
// after the migrations; the in-process test calls it itself) makes the table and does what the later version's migration would: the rows written before the
// label was carried (ONDEN_TEST_LATE_ROWS, a JSON list) go in with no stamp, then the stamp triggers and the genesis pass give them genesis stamps.
// Never set it on a server or a device: the table is in no migration, and nothing outside these tests reads it.
//
//   ONDEN_TEST_LATE_LABEL=two-node-realign-test ONDEN_TEST_LATE_ROWS='[{"id":"…","name":"貓","n":1}]' npx tsx src/server.ts
import { sql } from "kysely";
import { config } from "../config.js";
import { db } from "../dbKysely.js";

/** The variable and its one value that switch the label on. */
const LATE_TEST_LABEL_GATE = { name: "ONDEN_TEST_LATE_LABEL", value: "two-node-realign-test" } as const;
/** The rows written before the label is carried, as JSON: [{ id, name, n }]. Read once, when the label is taken up. */
const LATE_TEST_ROWS_VAR = "ONDEN_TEST_LATE_ROWS";
/** The label, and its table. */
export const LATE_TEST_LABEL = "sync_test_late_rows";
/** Whether this process carries the test label (read when the registries load). */
export const lateTestLabelOn = (): boolean => config.is(LATE_TEST_LABEL_GATE.name, LATE_TEST_LABEL_GATE.value);

/** The table's snapshot entry (spine/snapshotTables.json's form): every row of the workspace, its one stamp label keyed by id. */
export const LATE_TEST_SNAPSHOT_ENTRY = { pk: ["id"], order: ["t.id::text"], where: "t.workspace_id = $1", stamps: [{ label: LATE_TEST_LABEL, rowKey: "t.id::text" }] };

const TRIGGER_ARGS = `'${LATE_TEST_LABEL}', 'id', 'workspace_id', 'name=name,n=n', ''`;

/**
 * Make the table if it is not there; if its stamp triggers are not there yet (the label is being taken up now): put in `rows` (the rows written before the label
 * was carried) with no stamp, then the triggers, then the genesis pass, which gives every one of them its genesis stamp. Taken up once: run again it changes nothing.
 * Runs on `db` (the ambient transaction's, if any).
 */
export async function takeUpLateTestLabel(workspaceId: string, rows: readonly { id: string; name: string; n?: number }[] = lateRowsOfEnv()): Promise<void> {
  const table = sql.raw(LATE_TEST_LABEL);
  await sql`CREATE TABLE IF NOT EXISTS ${table} (id uuid PRIMARY KEY, workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE, name text NOT NULL, n int NOT NULL DEFAULT 0)`.execute(db);
  const wired = await sql`SELECT 1 FROM pg_trigger WHERE tgname = ${`${LATE_TEST_LABEL}_sync_stamp_insert`}`.execute(db);
  if (wired.rows.length > 0) return;
  for (const r of rows) await sql`INSERT INTO ${table} (id, workspace_id, name, n) VALUES (${r.id}::uuid, ${workspaceId}::uuid, ${r.name}, ${r.n ?? 0})`.execute(db);
  const args = sql.raw(TRIGGER_ARGS);
  await sql`CREATE TRIGGER ${sql.raw(`${LATE_TEST_LABEL}_sync_stamp_insert`)} AFTER INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION sync_stamp_trigger(${args})`.execute(db);
  await sql`CREATE TRIGGER ${sql.raw(`${LATE_TEST_LABEL}_sync_stamp_update`)} AFTER UPDATE ON ${table} FOR EACH ROW WHEN (OLD.name IS DISTINCT FROM NEW.name OR OLD.n IS DISTINCT FROM NEW.n) EXECUTE FUNCTION sync_stamp_trigger(${args})`.execute(db);
  await sql`CREATE TRIGGER ${sql.raw(`${LATE_TEST_LABEL}_sync_stamp_delete`)} AFTER DELETE ON ${table} FOR EACH ROW EXECUTE FUNCTION sync_stamp_trigger(${args})`.execute(db);
  await sql`SELECT * FROM sync_genesis_pass()`.execute(db);
}

function lateRowsOfEnv(): { id: string; name: string; n?: number }[] {
  const text = config.str(LATE_TEST_ROWS_VAR);
  return text ? (JSON.parse(text) as { id: string; name: string; n?: number }[]) : [];
}
