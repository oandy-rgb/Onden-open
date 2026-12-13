// A6 for the COLUMNS of a carried table (own-node transport §2.12.4, item N11): every column some code writes after its row was made is a unit, or is in the
// derived list below with why its value need not travel as a unit. A column nothing writes after the creation travels with the creation (its carried values).
// The writes are read from the code, not listed by hand: the product's TypeScript (SQL text and the query builder) and the functions this database holds (its
// triggers). The tables half of A6 is peerAssumptionTables.integration.test.ts (spine/carriedTables.ts).
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { q } from "../db.js";
import { db } from "../dbKysely.js";
import { DERIVED_PER_NODE_COLUMNS, SNAPSHOT_SPECS } from "../spine/snapshotTables.js";
import { UNIT_SOURCES, replicatedColumnsOf } from "../spine/stampedMerge/dbUnits.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
/* ------------------------------------------------------------------------------------------------------------------------------------------------ */
/* N11: every carried column some code writes after its row was made is a unit, or is derived (with why)                                            */
/* ------------------------------------------------------------------------------------------------------------------------------------------------ */

/** Carried columns that some code writes after the row was made and that are no unit, each with why that write need not travel as a unit: the derived list
 *  of §2.12.4. Not repeated here: the columns derived on each node that a check of "the same" compares by their own rule (snapshotTables.json `derived`)
 *  and a source's `ownColumns` (stampedMerge/dbUnits.ts), each declared, with why, where it lives. */
const DERIVED: Readonly<Record<string, string>> = {
  "node_attributes.source": "來源只用來決定同一台上誰能蓋過誰，不是內容 (which path wrote an attribute's value decides only which write may replace it on the device that writes; the owner's choice 乙, 2026-12-03; the known limit is in stampedMerge/README.md)",
  "content_nodes.updated_at": "a function of the note's counting stamps (migration 232 sync_updated_at_wall; dbUnits.ts UPDATED_AT_OF_STAMPS): every node works it out from the units it holds",
  "content_nodes.space_id": "the space the note is in: worked out from the written space (the unit `space`) and the tree, by the writer and after every write-back (dbRows.ts deriveNoteSpaces)",
  "content_nodes.trashed_with": "the 4.9 view (migration 300): worked out from the rows this node holds, on the tree after the 4.10 cut (dbRows.ts showTrashView, after every merge and every delete, restore or purge here). A snapshot carries the source's value: the receiver then holds the same rows, so it is the value it would work out itself (stampedTrashView.integration.test.ts, the node that joins later)",
  "content_nodes.created_at": "a restored note gets the time its backup recorded (services/backupRestore.ts stampTimes) in the batch transaction that makes it, so its creation carries it",
  "content_nodes.anchor_form": "this node's own progress of turning `^id` markers into anchors (services/blockIdMigration.ts): what the conversion changes is the body, a unit",
  "spaces.deleted_at": "worked out from the written deletion (written_deleted_at, the unit `deleted`, migration 218) on every node",
  "workspaces.modules": "the module list before migration 133, which modules_off / modules_confirmed (they travel) replaced: nothing reads it; a restore of an old backup writes it back",
  ...Object.fromEntries(["from_utf16", "to_utf16", "at_body_hash", "quote", "quote_prefix", "quote_suffix", "status", "candidate_from_utf16", "candidate_to_utf16",
    "recovery_pending"].map((c) => [`block_anchors.${c}`, "the expansion of the note's anchors unit (note_anchor_places): every node writes the anchor rows from the unit it holds (migration 215 note_anchor_places_expand_all)"])),
  ...Object.fromEntries(["parent_block_id", "kind", "label", "text_cache"].map((c) => [`block_nodes.${c}`, "worked out from the note's body (a unit) by every node (services/blockNodes.ts deriveBlockRows)"])),
  ...Object.fromEntries(["status", "decided_by", "decided_at"].map((c) => [`ai_edit_suggestion_items.${c}`, "the shown decision: settled from the units `decision` and `accepted` after every table is in (migration 236 ai_edit_suggestion_items_settle)"])),
};

/** Carried columns some code writes after the row was made that are neither a unit nor derived: a write of them does not reach the person's other device.
 *  Each is a known gap with why it is left for now (spine/stampedMerge/README.md 「接上傳輸前必須完成」 names them). Only shrinks. */
// ratchet:list n11-not-a-unit-yet
const NOT_A_UNIT_YET: Readonly<Record<string, string>> = {};

/** Carried columns some code writes after the row was made that are each node's own, not a unit and not derived from units: a write of them stays on the node
 *  that made it, and each names the guard that keeps two nodes that exchange from ever holding different values of it. */
// ratchet:list n11-per-node
const PER_NODE: Readonly<Record<string, string>> = {
  "workspaces.owner_actor_id": "the owner changes only through an ownership transfer (services/ownerTransfer.ts: the only writer this scan finds, refused by the database otherwise, migration 128), whose new owner must be another person who has signed in; while another person is in the workspace no device exchanges (services/peerExchange.ts A2, peer_assumption_members, test 「A2: another person」 of peerExchange.integration.test.ts); a hand-over on a centre removes every device the previous owner added, and a device that joined a centre refuses one (services/peerAdmission.ts removeDevicesOfPreviousOwner, joinedACentre; test/ownerTransferDevices.integration.test.ts): two nodes that exchange hold the owner the device joined under",
};

const SRC = join(import.meta.dirname, "..");

/** The string literals of the `const <name> = …` (an array, or an object's values) in a product file: a column list a SET is built from, read from the code. */
function columnListIn(file: string, name: string): string[] {
  const text = readFileSync(join(SRC, file), "utf8");
  const m = new RegExp(`const ${name} = ([\\[{][^;]*?[\\]}]) as const;`).exec(text);
  if (!m) throw new Error(`${file}: no const ${name}`);
  return [...m[1]!.matchAll(/(?::\s*|[[,]\s*)"(\w+)"/g)].map((x) => x[1]!);
}

/** The writes whose SET the scan cannot read (it is built from a list of columns), by file, with the list. A SET built in a file not named here is reported. */
const BUILT_SETS: Readonly<Record<string, readonly string[]>> = {
  "services/nodeUpdate.ts": columnListIn("services/nodeUpdate.ts", "NODE_COLUMNS"),
  "services/tagIdentity.ts": columnListIn("services/tagIdentity.ts", "IDENTITY_COLUMNS"),
  "services/siteConfig.ts": ["node_type"], // `SET ${tagNodeSql()}`: a config tag a past bug made a note is made a tag again
};
function productionFiles(dir = SRC): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return e.name === "test" ? [] : productionFiles(path);
    return e.name.endsWith(".ts") && !e.name.endsWith(".test.ts") && !e.name.endsWith(".generated.ts") ? [path] : [];
  });
}

/** The columns a SET clause assigns (`a = …, (b, c) = …`); "?" for an assignment it cannot read (`${…}`). */
function setColumns(clause: string): string[] {
  const parts: string[] = [];
  let depth = 0, current = "";
  for (const ch of clause) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) { parts.push(current); current = ""; } else current += ch;
  }
  parts.push(current);
  return parts.flatMap((p) => {
    const m = /^\s*(?:"?(\w+)"?|\(([^)]*)\))\s*=/.exec(p);
    return m ? (m[1] ? [m[1]] : m[2]!.split(",").map((c) => c.trim())) : ["?"];
  });
}

/** The columns of `table` an SQL text writes to a row that is there: `UPDATE table [alias] SET …` and `INSERT INTO table … ON CONFLICT … DO UPDATE SET …`. */
function sqlWrites(text: string, table: string): string[] {
  const t = text.replace(/\s+/g, " ");
  const end = "(?=\\bWHERE\\b|\\bFROM\\b|\\bRETURNING\\b|;|`|$)";
  const update = new RegExp(`UPDATE (?:ONLY )?${table}(?: (?:AS )?(?!SET\\b)\\w+)? SET (.*?)${end}`, "gi");
  const upsert = new RegExp(`INSERT INTO ${table}\\b[^;\`]*?ON CONFLICT[^;\`]*?DO UPDATE SET (.*?)${end}`, "gi");
  return [...t.matchAll(update), ...t.matchAll(upsert)].flatMap((m) => setColumns(m[1]!));
}

/** The columns of `table` one TypeScript file writes to a row that is there: SQL text (sqlWrites), and the query builder's `.set(…)` / `.doUpdateSet(…)` on
 *  updateTable / insertInto of the table (an object literal's keys; "?" for anything else). */
function writesInFile(text: string, table: string): string[] {
  if (!text.includes(table)) return [];
  const found = sqlWrites(text, table);
  const source = ts.createSourceFile("f.ts", text, ts.ScriptTarget.Latest, true);
  const builder = new RegExp(`\\b(updateTable|insertInto)\\(\\s*["']${table}["']`);
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && ["set", "doUpdateSet"].includes(n.expression.name.text)) {
      const receiver = n.expression.expression.getText(source);
      // doUpdateSet sits inside onConflict(...) of the insert: the insert is the receiver of the onConflict call around it
      const around = n.expression.name.text === "doUpdateSet" ? (findAncestorCall(n, "onConflict")?.expression as ts.PropertyAccessExpression | undefined)?.expression.getText(source) ?? "" : receiver;
      if (builder.test(around) && (n.expression.name.text === "doUpdateSet" || /updateTable/.test(receiver))) {
        found.push(...keysOf(n.arguments[0], source));
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(source);
  return found;
}
/** The keys an object the query builder is given can have: an object literal's (through spreads, conditionals and `&&`), an arrow function's returned object, a
 *  `const` of the file holding one; "?" for what cannot be read. */
function keysOf(e: ts.Node | undefined, source: ts.SourceFile): string[] {
  if (!e) return ["?"];
  if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e)) return keysOf(e.expression, source);
  if (ts.isArrowFunction(e)) return ts.isBlock(e.body) ? ["?"] : keysOf(e.body, source);
  if (ts.isConditionalExpression(e)) return [...keysOf(e.whenTrue, source), ...keysOf(e.whenFalse, source)];
  if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return keysOf(e.right, source);
  if (ts.isIdentifier(e)) {
    let init: ts.Expression | undefined;
    const find = (n: ts.Node) => { if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === e.text && n.initializer) init = n.initializer; ts.forEachChild(n, find); };
    find(source);
    return init && init !== e ? keysOf(init, source) : ["?"];
  }
  if (!ts.isObjectLiteralExpression(e)) return ["?"];
  return e.properties.flatMap((p) => {
    if (ts.isSpreadAssignment(p)) return keysOf(p.expression, source);
    if ((ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))) return [p.name.text];
    return ["?"];
  });
}
function findAncestorCall(n: ts.Node, method: string): ts.CallExpression | undefined {
  for (let p: ts.Node | undefined = n.parent; p; p = p.parent) {
    if (ts.isCallExpression(p) && ts.isPropertyAccessExpression(p.expression) && p.expression.name.text === method) return p;
  }
  return undefined;
}

type Write = { column: string; at: string };

/** Every write of a carried, non-unit column after its row was made, found in `texts` (file → text), as `table.column` and where; a SET the scan
 *  cannot read counts as the columns BUILT_SETS gives its file, or as `table.?` where none is given. */
function nonUnitWrites(texts: readonly { at: string; text: string }[], carried: ReadonlyMap<string, ReadonlySet<string>>, builtSets = BUILT_SETS): Write[] {
  const writes: Write[] = [];
  for (const src of UNIT_SOURCES) {
    const columns = carried.get(src.table);
    if (!columns) continue;
    const replicated = replicatedColumnsOf(src);
    for (const { at, text } of texts) {
      for (const c of writesInFile(text, src.table)) {
        for (const column of c === "?" ? (builtSets[at] ?? ["?"]) : [c]) {
          if (column === "?" || (columns.has(column) && !replicated.has(column))) writes.push({ column: `${src.table}.${column}`, at });
        }
      }
    }
  }
  return writes;
}

/** The writes no list accounts for: neither a unit nor derived, in no source's ownColumns, not named in PER_NODE. */
function unaccounted(writes: readonly Write[], derived = DERIVED, perNode = PER_NODE): string[] {
  return [...new Set(writes.filter((w) => {
    const [table, column] = w.column.split(".") as [string, string];
    const src = UNIT_SOURCES.find((s) => s.table === table)!;
    return !(w.column in derived) && !(w.column in perNode) && !(w.column in NOT_A_UNIT_YET) && DERIVED_PER_NODE_COLUMNS[table]?.[column] === undefined && !(src.ownColumns ?? []).includes(column);
  }).map((w) => `${w.column} (${w.at})`))].sort();
}

/** The carried columns of every table of UNIT_SOURCES, from this database's catalog (a snapshot's `exclude` never leaves the node). */
async function carriedColumns(): Promise<Map<string, Set<string>>> {
  const tables = UNIT_SOURCES.map((s) => s.table);
  const rows = (await q<{ table_name: string; column_name: string }>(
    `SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ANY($1::text[])`, [tables])).rows;
  const carried = new Map<string, Set<string>>();
  for (const r of rows) {
    if ((SNAPSHOT_SPECS.find((s) => s.table === r.table_name)?.exclude ?? []).includes(r.column_name)) continue;
    (carried.get(r.table_name) ?? carried.set(r.table_name, new Set()).get(r.table_name)!).add(r.column_name);
  }
  return carried;
}

/** The product's TypeScript and the functions this database holds, as texts the scan reads. */
async function codeTexts(): Promise<{ at: string; text: string }[]> {
  const functions = (await q<{ name: string; body: string }>(
    `SELECT p.proname AS name, p.prosrc AS body FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = current_schema()`)).rows;
  return [...productionFiles().map((f) => ({ at: relative(SRC, f), text: readFileSync(f, "utf8") })), ...functions.map((f) => ({ at: `function ${f.name}`, text: f.body }))];
}

describe.skipIf(!isTestDb)("N11: a carried column some code writes after its row was made is a unit or derived (found in the code)", () => {
  it("every such write is a unit's, derived with why, a source's own column, or each node's own with its guard (PER_NODE); and each list names only columns written so", async () => {
    const carried = await carriedColumns();
    const writes = nonUnitWrites(await codeTexts(), carried);
    expect(unaccounted(writes), "a carried column written after its row was made: make it a unit, or say in DERIVED why it need not travel").toEqual([]);
    const written = new Set(writes.map((w) => w.column));
    expect(Object.keys(DERIVED).filter((c) => !written.has(c)), "a derived column nothing writes after the creation any more: take it out").toEqual([]);
    expect(Object.keys(PER_NODE).filter((c) => !written.has(c)), "no longer written: take it out of PER_NODE").toEqual([]);
    expect(Object.keys(NOT_A_UNIT_YET).filter((c) => !written.has(c)), "a gap closed: take it out of NOT_A_UNIT_YET").toEqual([]);
    for (const [c, why] of Object.entries({ ...DERIVED, ...PER_NODE, ...NOT_A_UNIT_YET })) expect(why.length, c).toBeGreaterThan(20);
    // the units of N11 are units now; the note's source is written by its creation only
    const notes = UNIT_SOURCES.find((s) => s.table === "content_nodes")!;
    expect(Object.values(notes.fields)).toEqual(expect.arrayContaining(["tag_color", "node_type", "presentation"]));
    expect([...written].filter((c) => c === "content_nodes.source_type")).toEqual([]);
  }, 60_000);

  it("control: the scan finds the writes of every form (SQL text, an alias, an upsert, the query builder, a built SET, a database function)", async () => {
    const writes = nonUnitWrites(await codeTexts(), await carriedColumns());
    const sites = writes.map((w) => `${w.column} ${w.at}`);
    for (const expected of [
      "content_nodes.updated_at services/tasksStore.ts",        // UPDATE … SET
      "content_nodes.space_id services/spaces.ts",               // UPDATE content_nodes c SET
      "workspaces.modules services/backupExtras.ts",            // updateTable(…).set({ … })
      "node_attributes.source services/attributeChange.ts",
      "content_nodes.slug function content_nodes_settle_slugs", // a trigger's function (an own column, accounted for)
    ]) expect(sites, expected).toContain(expected);
  }, 60_000);

  it("negative control: a write of the note's source, of a new column, or a SET the scan cannot read is named; the lists account for what they name", async () => {
    const carried = await carriedColumns();
    carried.get("content_nodes")!.add("a_new_column");
    const fixture = [
      { at: "services/fixture.ts", text: "await q(`UPDATE content_nodes SET source_type = $2, updated_at = now() WHERE id = $1`, [id, s]);" },
      { at: "services/fixture2.ts", text: "await db.updateTable(\"content_nodes\").set({ a_new_column: 1 }).where(\"id\", \"=\", id).execute();" },
      { at: "services/fixture3.ts", text: "await q(`UPDATE content_nodes SET ${columns} WHERE id = $1`, [id]);" },
      { at: "services/fixture4.ts", text: "await db.insertInto(\"node_attributes\").values(v).onConflict((c) => c.columns([\"node_id\", \"key\"]).doUpdateSet({ source: \"ui\" })).execute();" },
    ];
    const writes = nonUnitWrites(fixture, carried);
    expect(unaccounted(writes)).toEqual(["content_nodes.? (services/fixture3.ts)", "content_nodes.a_new_column (services/fixture2.ts)", "content_nodes.source_type (services/fixture.ts)"]);
    // updated_at and the attribute's source are in the derived list: no finding
    expect(writes.map((w) => w.column)).toEqual(expect.arrayContaining(["content_nodes.updated_at", "node_attributes.source"]));
    // derived with why, it is accounted for; a built SET named for its file counts as its columns
    expect(unaccounted(writes, { ...DERIVED, "content_nodes.source_type": "a fixture", "content_nodes.a_new_column": "a fixture" })).toEqual(["content_nodes.? (services/fixture3.ts)"]);
    expect(unaccounted(nonUnitWrites(fixture.slice(2, 3), carried, { "services/fixture3.ts": ["title", "tag_color"] }))).toEqual([]);
    // a unit is never a finding: tag_color written by a SET built from a list is the unit `color`
    expect(nonUnitWrites(fixture.slice(2, 3), carried, { "services/fixture3.ts": ["tag_color"] })).toEqual([]);
  }, 60_000);
});
