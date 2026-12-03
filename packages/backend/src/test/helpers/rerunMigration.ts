// Run one migration's SQL again on the shared test database (a test that proves the migration can run twice).
// A migration's `CREATE OR REPLACE FUNCTION` puts back the function as it was THEN: if a later migration redefined it,
// every test file that runs afterwards on the same database would get the old one (found with migration 194 run again
// after 199: sync_workspace lost 'space:' and each write to space_members failed). So the functions of every later
// migration are put back, in order, in the same transaction. Triggers are the same, but only the ones the rerun migration
// itself (re)defines: 200 gave the content_nodes and note_pointers stamp triggers new arguments (order_key), and 190 or 194 run
// again would put the old ones back. (A later migration's trigger the rerun does not touch is left alone: it may need
// columns a test that rebuilt an older table shape has not got.) One a later migration creates only to drop it again
// (a helper function of its backfill), or that a later migration drops, is not put back.
import { listMigrations } from "../../dbMigrations.js";
import { seedQ } from "./seedQ.js";

// The body's quote is `$$` or a named one (`$fn$`: sync_genesis_pass, 202 and 209), and the statement ends at the same quote.
// Both start at the beginning of a line (the m flag): a migration's comment that spells the statement (migration 226's header did, PR #1946)
// was read as one, and the rerun failed with a syntax error. Every migration starts these statements at the beginning of a line.
const FUNCTION = /^CREATE OR REPLACE FUNCTION[\s\S]*?\n\$(\w*)\$ LANGUAGE [^;]*;/gm;
// "CREATE OR REPLACE TRIGGER <name> AFTER INSERT ON <table> …;": the timing and events sit between the name and ON (the pattern used to
// expect ON right after the name, matched nothing, and a rerun of 194 left the pointer triggers watching sort_order for every later file).
const TRIGGER = /^CREATE OR REPLACE TRIGGER (\w+)\s+(?:BEFORE|AFTER|INSTEAD OF)\b[^;]*?\bON (\w+)[\s\S]*?;(?:\n|$)/gm;
const functionName = (statement: string) => /^CREATE OR REPLACE FUNCTION (\w+)/.exec(statement)?.[1];

/** `version` is the file name without `.sql`, e.g. "194_stamps_s2". */
export async function rerunMigration(version: string): Promise<void> {
  const all = await listMigrations();
  const at = all.findIndex((m) => m.version === version);
  if (at < 0) throw new Error(`no migration ${version}`);
  const mine = all[at]!.sql;
  const redefinedByRerun = new Set([...mine.matchAll(TRIGGER)].map((hit) => `${hit[2]}.${hit[1]}`));
  const later = all.slice(at + 1).flatMap((m, i, rest) => [
    ...(m.sql.match(FUNCTION) ?? []).filter((statement) => {
      const name = functionName(statement);
      // not one that this migration or a later one drops (218's content_nodes_left_kept_space, dropped by 247): it is not in the schema any more
      const dropped = new RegExp(`DROP FUNCTION (?:IF EXISTS )?${name}\\b`);
      return !name || !rest.slice(i).some((n) => dropped.test(n.sql));
    }),
    ...[...m.sql.matchAll(TRIGGER)].filter((hit) => redefinedByRerun.has(`${hit[2]}.${hit[1]}`)).map((hit) => hit[0]),
  ]);
  // and every trigger the statements above (re)define ends as its LAST definition: a restored statement can carry other triggers with it (a statement of 218 that
  // the rerun of 209 puts back also put back 218's three stamp triggers of content_nodes, over 235's; PR #1992), so the newest definition of each is put back last
  const newest = new Map<string, string>();
  for (const m of all.slice(at + 1)) for (const hit of m.sql.matchAll(TRIGGER)) newest.set(`${hit[2]}.${hit[1]}`, hit[0]);
  const touched = new Set([mine, ...later].flatMap((text) => [...text.matchAll(TRIGGER)].map((hit) => `${hit[2]}.${hit[1]}`)));
  const last = [...touched].filter((name) => newest.has(name)).map((name) => newest.get(name)!);
  await seedQ([mine, ...later, ...last].join("\n"));
}
