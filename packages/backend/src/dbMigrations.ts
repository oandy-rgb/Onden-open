// Where migration SQL comes from, and the edits a database without the
// production extensions needs. db.ts migrate() is the only caller.
//
// Node reads db/migrations/*.sql next to the package. A host without a file
// system (browser worker, desktop shell with embedded SQL) installs its own
// source with useMigrationSource() before the first migrate().

import { nodeBuiltin } from "./nodeBuiltins.js";

export type MigrationFile = { version: string; sql: string };
type FsPromises = typeof import("node:fs/promises");

let source: (() => Promise<MigrationFile[]>) | null = null;
export function useMigrationSource(next: () => Promise<MigrationFile[]>): void {
  source = next;
}

async function readMigrationDirectory(): Promise<MigrationFile[]> {
  const fs = nodeBuiltin<FsPromises>("node:fs/promises");
  if (!fs) throw new Error("no migration source: not running on Node, call useMigrationSource() first");
  const dir = new URL("../db/migrations/", import.meta.url);
  const names = (await fs.readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
  return Promise.all(names.map(async (name) => ({
    version: name.replace(/\.sql$/, ""),
    sql: await fs.readFile(new URL(name, dir), "utf-8"),
  })));
}

export function listMigrations(): Promise<MigrationFile[]> {
  return (source ?? readMigrationDirectory)();
}

/** The migrations as a database without age, pgroonga and pg_stat_statements can run them: those
 *  extensions (and the pgroonga index) are dropped; pg_trgm replaces pgroonga for search
 *  (services/textSearch.ts, the indexes come from trigramStandInSql). Everything else is the production SQL, unchanged. */
export function portableMigrationSql(sql: string): string {
  return sql
    .replace(/CREATE EXTENSION IF NOT EXISTS (age|pgroonga|pg_stat_statements)[^;]*;/gi, "")
    .replace(/CREATE INDEX[^;]*USING pgroonga[^;]*;/gi, "")
    .replace(/LOAD 'age';?/gi, "")
    .replace(/SET search_path[^;]*ag_catalog[^;]*;/gi, "");
}

const PGROONGA_INDEX = /CREATE INDEX(?:\s+IF NOT EXISTS)?\s+(\w+)\s+ON\s+([\w.]+)\s+USING pgroonga\s*\(([^;]*?)\)\s*(WHERE[^;]*)?;/gi;

/** What stands in, on PGlite, for each pgroonga index this migration makes (portableMigrationSql drops them): a pg_trgm GIN index on
 *  the same columns or expressions and the same WHERE, named `<x>_trgm_idx` for `<x>_pgroonga_idx`. db.ts migrate() runs it in the
 *  migration's own transaction, right after the migration's SQL, so the stand-in is made exactly when what it is built on is made
 *  (migration 245's index is on its own function pdf_text_plain). A step after all the migrations would assume every migration is
 *  applied, which a run with an older migration list (src/browser/makeOldCopy.ts) is not (#2457).
 *  A pgroonga index whose name does not end in `_pgroonga_idx` is refused: it would get no stand-in, and portable search would scan. */
export function trigramStandInSql(sql: string): string {
  const hits = [...sql.matchAll(PGROONGA_INDEX)];
  const statements = (sql.match(/CREATE INDEX[^;]*USING pgroonga[^;]*;/gi) ?? []).length;
  if (hits.length !== statements) throw new Error("a pgroonga index this migration makes is not of the form CREATE INDEX <x>_pgroonga_idx ON <table> USING pgroonga (…) [WHERE …]");
  return hits.map(([, name, table, columns, where]) => {
    if (!name!.endsWith("_pgroonga_idx")) throw new Error(`pgroonga index ${name} is not named <x>_pgroonga_idx: no trigram stand-in can be named for it`);
    const keys = splitTopLevel(columns!).map((key) => `${key} gin_trgm_ops`).join(", ");
    return `\nCREATE INDEX IF NOT EXISTS ${name!.replace(/_pgroonga_idx$/, "_trgm_idx")} ON ${table} USING gin (${keys})${where ? ` ${where.trim()}` : ""};`;
  }).join("");
}

/** `title, markdown` → two keys; `f(a, b)` stays one. */
function splitTopLevel(list: string): string[] {
  const keys: string[] = [];
  let depth = 0, start = 0;
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (c === "," && depth === 0) { keys.push(list.slice(start, i)); start = i + 1; }
  }
  keys.push(list.slice(start));
  return keys.map((key) => key.trim()).filter(Boolean);
}
