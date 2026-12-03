// Assumption A6 of the own-node transport (proposal own-node-transport-2026-11-22.md §2.11, §4.1): every table a snapshot carries can be reached by a change bundle too,
// or is declared derived; a table a joiner takes from a snapshot and no bundle carries afterwards differs on two nodes in silence from the first write after the join
// (§4.2 item 15). The check lives here, beside its test, until the transport has a caller for it: the centre asks it before it lets a node join and before every
// exchange (the routes are batch 8 and 9; spine/stampedMerge/README.md 接上傳輸前必須完成), and refuses with `peer_assumption_tables` when it does not hold. That batch
// moves these three functions into the product code with their first caller. Two halves, both needed:
//   - in code: each table of spine/snapshotTables.json is a table of stampedMerge/dbUnits.ts UNIT_SOURCES, or its class in spine/syncClasses.json is `derived` (every node
//     works it out itself; the class's note says why). `tablesNotCarried`.
//   - in this database: each label a bundle carries has its stamp trigger installed. A centre whose migration did not run, or whose trigger was dropped, writes
//     rows no stamp names, so no bundle carries them (`unwiredLabels`).
// Both halves have a negative control: a table the lists do not account for is named, and a centre whose stamp trigger is missing is refused.
//
// And A6 for the COLUMNS of a carried table (§2.12.4, item N11): every column some code writes after its row was made is a unit, or is in the derived list
// below with why its value need not travel as a unit. A column nothing writes after the creation travels with the creation (its carried values). The writes
// are read from the code, not listed by hand: the product's TypeScript (SQL text and the query builder) and the functions this database holds (its triggers).
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { sql } from "kysely";
import { q, withTransaction } from "../db.js";
import { db } from "../dbKysely.js";
import { bundleRefused } from "../spine/bundleRefusal.js";
import { DERIVED_PER_NODE_COLUMNS, SNAPSHOT_SPECS } from "../spine/snapshotTables.js";
import { CARRIED_LABELS, UNIT_SOURCES, replicatedColumnsOf } from "../spine/stampedMerge/dbUnits.js";
import { SYNC_CLASSES } from "../spine/syncClasses.js";
import classes from "../spine/syncClasses.json" with { type: "json" };

type ClassOf = Readonly<Record<string, { class: string; note: string; snapshot?: string }>>;

/** The tables a snapshot carries, as the classification says (`snapshot` is a mode other than `no`; the list spine/snapshotTables.json describes, which
 *  syncClasses.integration.test.ts keeps equal to it). */
const SNAPSHOT_TABLES = Object.entries(classes as ClassOf).filter(([, e]) => e.snapshot && e.snapshot !== "no").map(([t]) => t);

/** The tables a snapshot carries that no change bundle carries and that are not declared derived, given the lists (the arguments are for the negative control). */
function tablesNotCarried(snapshotTables: readonly string[] = SNAPSHOT_TABLES, carried: readonly string[] = UNIT_SOURCES.map((s) => s.table),
  classOf: ClassOf = classes as ClassOf): string[] {
  return snapshotTables.filter((t) => !carried.includes(t) && classOf[t]?.class !== "derived").sort();
}

/** The labels a bundle carries for which this database has no stamp trigger on a row's creation (a row trigger on INSERT, as migration 202's genesis pass reads them:
 *  without it a new row has no stamp and no bundle names it). The JSON labels are made by their own trigger, named by its first argument. */
async function unwiredLabels(labels: readonly string[] = CARRIED_LABELS): Promise<string[]> {
  const made = new Set((await sql<{ label: string }>`
    SELECT DISTINCT split_part(encode(t.tgargs, 'escape'), '\\000', 1) AS label FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
     WHERE NOT t.tgisinternal AND (t.tgtype & 5) = 5 AND p.proname IN ('sync_stamp_trigger', 'sync_stamp_json_trigger')
    UNION SELECT 'node_attributes' FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid WHERE NOT t.tgisinternal AND (t.tgtype & 5) = 5 AND p.proname = 'sync_stamp_attribute_trigger'`.execute(db)).rows.map((r) => r.label));
  return labels.filter((l) => !made.has(l)).sort();
}

/** A6: refuse (409 `peer_assumption_tables`) unless every table a snapshot carries is carried by bundles or derived, and every carried label is stamped here. */
async function assertTablesCarried(): Promise<void> {
  const tables = tablesNotCarried();
  const labels = await unwiredLabels();
  if (tables.length || labels.length) {
    throw bundleRefused("peer_assumption_tables", `a snapshot carries what no change bundle does: ${[...tables, ...labels.map((l) => `${l} (no stamp trigger here)`)].join(", ")}`);
  }
}

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");

/** Snapshot tables no bundle carries yet, each with why: A6 does not hold until this is empty, and the centre refuses a join until then. Only shrinks. */
// ratchet:list a6-not-carried-yet
const NOT_CARRIED_YET: Readonly<Record<string, string>> = {
  rss_seen: "its rows hang on an article each node fetches for itself (rss_staging, derived): a mark that arrives before its article is not made, and nothing makes it when the article comes",
};

describe("A6: what a snapshot carries, bundles carry or the table is derived", () => {
  it("every table a snapshot carries is carried by bundles, declared derived, or named here with why (and nothing else)", () => {
    expect(tablesNotCarried()).toEqual(Object.keys(NOT_CARRIED_YET).sort());
    // the derived ones say why, in their class's note
    const derived = SNAPSHOT_SPECS.map((s) => s.table).filter((t) => SYNC_CLASSES[t]?.class === "derived");
    expect(derived).toEqual(["rss_staging"]);
    for (const t of derived) expect(SYNC_CLASSES[t]!.note.length, t).toBeGreaterThan(10);
  });

  it("negative control: a table a snapshot would carry and the lists do not account for is named; one bundles carry or that is derived is not", () => {
    const tables = [...SNAPSHOT_SPECS.map((s) => s.table), "a_new_table"];
    const carried = UNIT_SOURCES.map((s) => s.table);
    expect(tablesNotCarried(tables, carried)).toEqual(["a_new_table", ...Object.keys(NOT_CARRIED_YET)].sort());
    expect(tablesNotCarried(tables, [...carried, "a_new_table", ...Object.keys(NOT_CARRIED_YET)])).toEqual([]);
    expect(tablesNotCarried(tables, carried, { ...SYNC_CLASSES, a_new_table: { class: "derived", note: "worked out on each node" } })).toEqual(Object.keys(NOT_CARRIED_YET).sort());
  });

  describe.skipIf(!isTestDb)("in this database", () => {
    it("every label a bundle carries has its stamp trigger here", async () => {
      expect(await unwiredLabels()).toEqual([]);
    });

    it("negative control: a centre whose stamp trigger of a carried table is gone names that label and refuses (peer_assumption_tables)", async () => {
      const seen = await withTransaction(async () => {
        await q(`DROP TRIGGER actor_prefs_sync_stamp_insert ON actor_prefs`);
        const labels = await unwiredLabels();
        const refused = await assertTablesCarried().then(() => null, (e: { code?: string; message?: string }) => ({ code: e.code, message: String(e.message) }));
        throw Object.assign(new Error("roll back"), { seen: { labels, refused } });
      }).catch((e: { seen?: unknown }) => e.seen);
      expect(seen).toEqual({ labels: ["actor_prefs"], refused: { code: "peer_assumption_tables", message: expect.stringContaining("actor_prefs (no stamp trigger here)") } });
      // rolled back: the trigger is there again
      expect(await unwiredLabels()).toEqual([]);
      expect(CARRIED_LABELS).toContain("actor_prefs");
    });

    it("assertTablesCarried refuses today because rss_seen is not carried yet (peer_assumption_tables, naming the tables still to carry)", async () => {
      const refused = await assertTablesCarried().then(() => null, (e: { code?: string; message?: string }) => ({ code: e.code, message: String(e.message) }));
      if (Object.keys(NOT_CARRIED_YET).length === 0) expect(refused).toBeNull();
      else {
        expect(refused?.code).toBe("peer_assumption_tables");
        for (const t of Object.keys(NOT_CARRIED_YET)) expect(refused?.message).toContain(t);
      }
    });
  });
});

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
const NOT_A_UNIT_YET: Readonly<Record<string, string>> = {
  "workspaces.home_node_id": "the workspace's home note (settings): the workspaces row has no unit of its own for it yet, so a home note chosen on one device stays there",
  "workspaces.owner_actor_id": "the owner: in the first phase only the owner's own devices exchange (a workspace with other members is refused, peer_assumption_members), and a transfer needs another member",
  "content_nodes.reserved_key": "a tag claimed as a reserved one (services/reservedTags.ts) when this node reads its site settings: each node claims by the same rule, but the claim itself does not travel",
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

/** The writes no list accounts for: neither a unit nor derived, in no source's ownColumns, not named in NOT_A_UNIT_YET. */
function unaccounted(writes: readonly Write[], derived = DERIVED, notYet = NOT_A_UNIT_YET): string[] {
  return [...new Set(writes.filter((w) => {
    const [table, column] = w.column.split(".") as [string, string];
    const src = UNIT_SOURCES.find((s) => s.table === table)!;
    return !(w.column in derived) && !(w.column in notYet) && DERIVED_PER_NODE_COLUMNS[table]?.[column] === undefined && !(src.ownColumns ?? []).includes(column);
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
  it("every such write is a unit's, derived with why, a source's own column, or a gap named in NOT_A_UNIT_YET; and each list names only columns written so", async () => {
    const carried = await carriedColumns();
    const writes = nonUnitWrites(await codeTexts(), carried);
    expect(unaccounted(writes), "a carried column written after its row was made: make it a unit, or say in DERIVED why it need not travel").toEqual([]);
    const written = new Set(writes.map((w) => w.column));
    expect(Object.keys(DERIVED).filter((c) => !written.has(c)), "a derived column nothing writes after the creation any more: take it out").toEqual([]);
    expect(Object.keys(NOT_A_UNIT_YET).filter((c) => !written.has(c)), "a gap closed: take it out of NOT_A_UNIT_YET").toEqual([]);
    for (const [c, why] of Object.entries({ ...DERIVED, ...NOT_A_UNIT_YET })) expect(why.length, c).toBeGreaterThan(20);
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
