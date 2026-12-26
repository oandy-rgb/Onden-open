// The units of a note whose stamps do not count as an edit for its `updated_at` are ONE list, spine/stampedMerge/dbUnits.ts NOT_AN_EDIT_FIELDS, and the database
// spells it in two functions: sync_updated_at_wall (which stamps count, migration 232) and sync_stamp_put_over (which stamps do not even call sync_touch_updated_at,
// migration 206). A migration that redefines either from an older text puts an older list back for every later reader (migration 240 did, over 235's 'slug').
// What the database ends with is the LAST definition of each in migration order, and the snapshot a fresh install loads is schema.sql: both must spell the
// constant. Read from the files, no database (stampedBundle.integration.test.ts compares the functions of a running database too). A negative control each.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { NOT_AN_EDIT_FIELDS } from "../../spine/stampedMerge/dbUnits.js";

const BACKEND = join(import.meta.dirname, "..", "..", "..");
const MIGRATIONS = join(BACKEND, "db", "migrations");
const migrations = (): [string, string][] =>
  readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort().map((f) => [f, readFileSync(join(MIGRATIONS, f), "utf8")]);

/** The function, by name, and the quoted list of fields after `field NOT IN` / `p_field NOT IN` in its body (every one in the body: the same list each time). */
const READERS: Readonly<Record<string, RegExp>> = { sync_updated_at_wall: /\bfield NOT IN \(([^)]*)\)/g, sync_stamp_put_over: /\bp_field NOT IN \(([^)]*)\) THEN PERFORM sync_touch_updated_at/g };

/** The bodies of `name` a text defines, in order (a statement that starts at the beginning of a line, as rerunMigration reads them). */
function definitionsOf(name: string, text: string): string[] {
  return [...text.matchAll(new RegExp(`^CREATE OR REPLACE FUNCTION ${name}\\b[\\s\\S]*?\\n\\$\\$ LANGUAGE [^;]*;`, "gm"))].map((m) => m[0]);
}
const listsIn = (body: string, reader: RegExp): string[][] => [...body.matchAll(reader)].map((m) => m[1]!.split(",").map((f) => f.trim().replace(/^'|'$/g, "")));

/** For each function, where its last definition is (the file it is in) and the lists it spells, over texts in the order they run. */
function lastDefinitions(texts: readonly [string, string][]): Record<string, { where: string; lists: string[][] }> {
  const out: Record<string, { where: string; lists: string[][] }> = {};
  for (const [where, text] of texts) for (const [name, reader] of Object.entries(READERS)) {
    const defs = definitionsOf(name, text);
    if (defs.length) out[name] = { where, lists: listsIn(defs[defs.length - 1]!, reader) };
  }
  return out;
}
/** The functions whose last definition spells a list other than `fields` (or none), with where that definition is. */
const offList = (texts: readonly [string, string][], fields: readonly string[]): string[] =>
  Object.entries(lastDefinitions(texts)).filter(([, d]) => d.lists.length === 0 || d.lists.some((l) => l.join(",") !== fields.join(","))).map(([name, d]) => `${name} (${d.where})`);

describe("the fields that are no edit of a note: one list, as the database ends with it", () => {
  it("the last definition of each function in migration order spells NOT_AN_EDIT_FIELDS", () => {
    const last = lastDefinitions(migrations());
    expect(Object.keys(last).sort()).toEqual(Object.keys(READERS).sort());
    expect(offList(migrations(), NOT_AN_EDIT_FIELDS)).toEqual([]);
  });

  it("schema.sql (what a fresh install loads) ends with the same", () => {
    expect(offList([["db/schema.sql", readFileSync(join(BACKEND, "db", "schema.sql"), "utf8")]], NOT_AN_EDIT_FIELDS)).toEqual([]);
  });

  it("negative control: without the migration that wrote the list last, migration 240's sync_stamp_put_over is named (it left 'slug' out); a list in another order too", () => {
    const upTo240 = migrations().filter(([f]) => f < "241");
    expect(offList(upTo240, NOT_AN_EDIT_FIELDS)).toEqual(["sync_stamp_put_over (240_note_delete_sees_what_hangs_on_it.sql)"]);
    expect(offList(migrations(), [...NOT_AN_EDIT_FIELDS].reverse()).sort()).toEqual(["sync_stamp_put_over (335_stamp_row_of_an_unseen_write_is_kept.sql)", "sync_updated_at_wall (336_updated_at_of_its_generation.sql)"]);
  });
});
