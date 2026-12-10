// Every statement that moves a note's `updated_at` without changing another unit that counts leaves a stamp of the note's `touched` unit (migration 280, issue
// #2554). The rule is ONE trigger on the table (content_nodes_written_touch), not a call in each writer, so a new writer is covered without naming it. What could
// let a writer escape it is what this guard watches, from the files (no database; noteTouchStamped.integration.test.ts proves the behaviour on nodes):
//   1. the trigger as the database ends with it (the last definition in migration order, and schema.sql): BEFORE UPDATE of every column (no `UPDATE OF` list), and
//      its list of counting units is exactly the note's units that count (dbUnits.ts UNIT_SOURCES minus NOT_AN_EDIT_FIELDS) and its counting JSON column
//      (UPDATED_AT_OF_STAMPS): a unit added to the note without it would make a write of that unit a touch too, one left out a write the rule ignores;
//   2. it runs after every other BEFORE trigger of content_nodes (they run in name order): one that sets a counting column after it would be judged without it;
//   3. nothing turns it off: no migration after 280 drops or disables it, and no product code disables triggers or sets the switches it stands aside for
//      (`onden.updated_at_touch`: only sync_touch_row_updated_at, the rule's own write of the column; the import switch: only spine/stamps.ts standAsideForImport).
// A negative control each.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { NOT_AN_EDIT_FIELDS, UNIT_SOURCES, UPDATED_AT_OF_STAMPS, jsonSourceOf } from "../../spine/stampedMerge/dbUnits.js";

const BACKEND = join(import.meta.dirname, "..", "..", "..");
const MIGRATIONS = join(BACKEND, "db", "migrations");
const TRIGGER = "content_nodes_written_touch";
const RULE_MIGRATION = "280_note_touch_is_a_unit.sql";
type Text = readonly [string, string];
const migrations = (): Text[] => readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort().map((f) => [f, readFileSync(join(MIGRATIONS, f), "utf8")]);
const schemaSql = (): Text[] => [["db/schema.sql", readFileSync(join(BACKEND, "db", "schema.sql"), "utf8")]];

/** The note's units that count, as the trigger names them ("field=column"), and its JSON column ("label=column=prefix"). */
function countingSpec(): { fields: string[]; json: string } {
  const src = UNIT_SOURCES.find((s) => s.table === "content_nodes")!;
  const fields = Object.entries(src.fields).filter(([f]) => !NOT_AN_EDIT_FIELDS.includes(f)).map(([f, c]) => `${f}=${c}`).sort();
  const j = jsonSourceOf(UPDATED_AT_OF_STAMPS.content_nodes!)!;
  return { fields, json: `${j.label}=${j.column}=${j.prefix}` };
}

/** The last `CREATE … TRIGGER content_nodes_written_touch …;` over texts in the order they run, with where it is. */
function lastTrigger(texts: readonly Text[]): { where: string; text: string } | null {
  let last: { where: string; text: string } | null = null;
  for (const [where, text] of texts) for (const m of text.matchAll(new RegExp(`^CREATE (?:OR REPLACE )?TRIGGER ${TRIGGER}\\b[^;]*;`, "gm"))) last = { where, text: m[0] };
  return last;
}
/** What is wrong with the trigger the texts end with: not there, not on every column, or a list of counting units other than the note's. */
function triggerProblems(texts: readonly Text[], spec = countingSpec()): string[] {
  const t = lastTrigger(texts);
  if (!t) return ["no trigger"];
  const out: string[] = [];
  if (!/\bBEFORE UPDATE ON content_nodes FOR EACH ROW\b/.test(t.text)) out.push(`${t.where}: not BEFORE UPDATE of every column`);
  const args = [...t.text.matchAll(/'([^']*)'/g)].map((m) => m[1]!);
  if ((args[0] ?? "").split(",").sort().join(",") !== spec.fields.join(",")) out.push(`${t.where}: counting units ${args[0]} are not ${spec.fields.join(",")}`);
  if (args[1] !== spec.json) out.push(`${t.where}: counting JSON column ${args[1]} is not ${spec.json}`);
  return out;
}
/** The BEFORE triggers of content_nodes the texts make that sort after the rule's (and so run after it). */
const runAfterIt = (texts: readonly Text[]): string[] => [...new Set(texts.flatMap(([, text]) =>
  [...text.matchAll(/^CREATE (?:OR REPLACE )?TRIGGER (\w+) BEFORE [^;]*? ON content_nodes\b/gm)].map((m) => m[1]!)))].filter((n) => n > TRIGGER).sort();
/** Statements of migrations after the rule's that drop or disable it, or disable every trigger. */
const turnedOff = (texts: readonly Text[]): string[] => texts.filter(([f]) => f > RULE_MIGRATION).flatMap(([f, text]) =>
  [...text.matchAll(new RegExp(`DROP TRIGGER (?:IF EXISTS )?${TRIGGER}\\b|DISABLE TRIGGER (?:ALL|${TRIGGER})\\b|session_replication_role`, "g"))].map((m) => `${f}: ${m[0]}`));
/** Functions whose last definition sets `onden.updated_at_touch`, other than the rule's own write of the column. */
function touchSwitchSetters(texts: readonly Text[]): string[] {
  const last = new Map<string, string>();
  for (const [, text] of texts) for (const m of text.matchAll(/^CREATE OR REPLACE FUNCTION (\w+)\b[\s\S]*?\n\$\$ LANGUAGE [^;]*;/gm)) last.set(m[1]!, m[0]);
  return [...last].filter(([name, body]) => name !== "sync_touch_row_updated_at" && /set_config\('onden\.updated_at_touch', 'on'/.test(body)).map(([name]) => name).sort();
}

const productFiles = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name);
  if (statSync(path).isDirectory()) return name === "test" ? [] : productFiles(path);
  return path.endsWith(".ts") && !path.endsWith(".test.ts") ? [path] : [];
});
/** Product code that turns the rule off: disables triggers, or sets a switch the rule stands aside for outside its owner. */
function productSwitches(files: readonly Text[]): string[] {
  return files.flatMap(([f, text]) => [
    ...(/DISABLE TRIGGER|session_replication_role|onden\.updated_at_touch/.test(text) ? [`${f}: disables the rule`] : []),
    ...(/onden\.stamp_import_/.test(text) && f !== "src/spine/stamps.ts" ? [`${f}: sets the import switch`] : []),
  ]);
}
const product = (): Text[] => productFiles(join(BACKEND, "src")).map((p) => [relative(BACKEND, p), readFileSync(p, "utf8")]);

describe("a note's touch is stamped by one rule at the table, and nothing lets a writer escape it", () => {
  it("the trigger the migrations end with, and schema.sql's, is BEFORE UPDATE of every column and names exactly the note's counting units", () => {
    expect(triggerProblems(migrations())).toEqual([]);
    expect(triggerProblems(schemaSql())).toEqual([]);
  });
  it("it runs after every other BEFORE trigger of content_nodes", () => {
    expect(runAfterIt(migrations())).toEqual([]);
    expect(runAfterIt(schemaSql())).toEqual([]);
  });
  it("nothing turns it off: no later migration, no product code; the switches it stands aside for are set by their owners only", () => {
    expect(turnedOff(migrations())).toEqual([]);
    expect(touchSwitchSetters(migrations())).toEqual([]);
    expect(touchSwitchSetters(schemaSql())).toEqual([]);
    expect(productSwitches(product())).toEqual([]);
  });

  it("negative controls: each check names what it was made for", () => {
    const withLater = (sql: string): Text[] => [...migrations(), ["999_later.sql", sql]];
    expect(triggerProblems(migrations().filter(([f]) => f < RULE_MIGRATION)), "before 280").toEqual(["no trigger"]);
    // a unit added to the note that counts, the trigger not told
    const spec = countingSpec();
    expect(triggerProblems(migrations(), { ...spec, fields: [...spec.fields, "pinned=pinned"].sort() })).toHaveLength(1);
    // the trigger made again for some columns only
    expect(triggerProblems(withLater(`CREATE OR REPLACE TRIGGER ${TRIGGER} BEFORE UPDATE OF updated_at ON content_nodes FOR EACH ROW\n  EXECUTE FUNCTION ${TRIGGER}('${spec.fields.join(",")}', '${spec.json}');`))).toHaveLength(1);
    expect(runAfterIt(withLater(`CREATE TRIGGER content_nodes_zz_title BEFORE UPDATE ON content_nodes FOR EACH ROW EXECUTE FUNCTION f();`))).toEqual(["content_nodes_zz_title"]);
    expect(turnedOff(withLater(`ALTER TABLE content_nodes DISABLE TRIGGER ${TRIGGER};`))).toEqual([`999_later.sql: DISABLE TRIGGER ${TRIGGER}`]);
    expect(touchSwitchSetters(withLater(`CREATE OR REPLACE FUNCTION f() RETURNS void AS $$\nBEGIN\n  PERFORM set_config('onden.updated_at_touch', 'on', true);\nEND;\n$$ LANGUAGE plpgsql;`))).toEqual(["f"]);
    expect(productSwitches([["src/services/x.ts", "await q(`SELECT set_config('onden.updated_at_touch', 'on', true)`)"], ["src/services/y.ts", "set_config(`onden.stamp_import_${ws}`, 'merge', true)"]]))
      .toEqual(["src/services/x.ts: disables the rule", "src/services/y.ts: sets the import switch"]);
  });
});
