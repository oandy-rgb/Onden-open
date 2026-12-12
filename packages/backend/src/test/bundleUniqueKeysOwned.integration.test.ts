// Every unique key of a table a change bundle writes has an owner. Two nodes can make two rows that clash on a unique key the
// merge does not know (`bundle_unique_clash`): a bundle is refused, or a bundle taken in segments keeps the segments before the clash (the trust line's exception of
// 2026-11-24). So each unique index or constraint of each carried table (spine/stampedMerge/dbUnits.ts UNIT_SOURCES, the ones whose rows a bundle makes) is one of:
//   - the row's own key: its columns hold the key's columns (two rows that clash on it have one key, so they are one row to the merge);
//   - a declared natural key (`naturalKeys`: the row made first stays);
//   - listed below, with what settles two such rows, or that nothing does yet and where that is written.
// Read from the database's own catalogue, partial and expression indexes included. A unique key nobody owns turns this red; so does an entry of the list that is gone.
import { describe, expect, it } from "vitest";
import { q, withTransaction } from "../db.js";
import { UNIT_SOURCES } from "../spine/stampedMerge/dbUnits.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");

// ratchet:list UNIQUE_KEYS_OWNED_ELSEWHERE
const OWNED_ELSEWHERE: Readonly<Record<string, string>> = {
  node_attributes_pkey: "a surrogate id: the row is (note, key), its id is made once and travels with it; two rows clash on it only when they are one row",
  node_edges_pkey: "a surrogate id: the row is (source, target, type), its id travels with it; two rows clash on it only when they are one row",
  note_pointers_parent_id_target_id_key: "decided by the id: a pointer's id is derived from its parent and target, so two nodes that make the same pointer make one row (two heads of one unit)",
  content_nodes_reserved_key_uq: "settled: the index is on the role a tag HAS, which no bundle writes; the claim (the unit `reserved`, written_reserved_key) travels, and dbRows.ts settleReservedRoles gives each role to its live claimant with the smallest claim stamp after the write-back, on every node alike (migration 292)",
  content_nodes_space_slug_uq: "settled: spine/noteSlugs.ts settleSlugs gives the note that gives way another slug, in the same transaction, on every node alike",
  spaces_one_default_idx: "decided by the id: the default space's id is derived from the workspace (db.ts, derivedIdName.defaultSpace); no write makes a second one",
  spaces_one_personal_idx: "made once: the database makes a person's personal space when the person is made, on the node that made them; a node that joins takes the snapshot's (stampedImport.ts clearWhatInsertTriggersMade), and no write makes a second one",
  actors_workspace_id_external_id_key: "this node's own: a sign-in link is a column no bundle carries (dbUnits.ts actors ownColumns; a snapshot sends a person's as NULL), and a bundle that brings one is refused (spine/actorsInBundles.ts, bundle_actor_not_allowed), so only links this node set meet here",
  actors_pending_invite_email_uq: "this node's own: an invitation's columns are never carried (snapshotTables.json actors `exclude`), so two rows clash on it only by this node's own writes",
  actors_invite_token_hash_uq: "this node's own: the same, an invitation's token is never carried (snapshotTables.json actors `exclude`)",
  content_nodes_class_tag_workspace_parent_title_uq: "decided by the id for one person: a tag's id is derived from its place, its name and its maker (derivedIdName.tag, the owner's rule of 2026-12-09, issue #2553), so one person's two nodes that each make a tag of one name under one parent make one row. Left (bundle_unique_clash): two PEOPLE's tags of one name (both to be kept and shown as \"name (2)\", pinned with it.fails), and a node whose derived id was taken (a random id); spine/stampedMerge/README.md 「接上傳輸前必須完成」",
};

type UniqueKey = { table: string; name: string; columns: string[] };

async function uniqueKeysOfCarriedTables(): Promise<UniqueKey[]> {
  const tables = [...new Set(UNIT_SOURCES.filter((s) => s.rows).map((s) => s.table))];
  return (await q<{ table: string; name: string; columns: string[] }>(
    `SELECT c.relname AS "table", i.relname AS name,
            array(SELECT a.attname::text FROM unnest(ix.indkey) k JOIN pg_attribute a ON a.attrelid = ix.indrelid AND a.attnum = k WHERE k <> 0) AS columns
       FROM pg_index ix JOIN pg_class i ON i.oid = ix.indexrelid JOIN pg_class c ON c.oid = ix.indrelid JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE ix.indisunique AND n.nspname = 'public' AND c.relname = ANY($1::text[]) ORDER BY 1, 2`, [tables])).rows;
}

/** The unique keys no one owns: not the row's key, not declared, not listed. */
async function unowned(): Promise<string[]> {
  const out: string[] = [];
  for (const k of await uniqueKeysOfCarriedTables()) {
    const sources = UNIT_SOURCES.filter((s) => s.table === k.table);
    const isRowKey = sources.some((s) => s.key.every((part) => k.columns.includes(part.column)));
    const declared = sources.some((s) => (s.naturalKeys ?? []).some((n) => n.name === k.name));
    if (!isRowKey && !declared && OWNED_ELSEWHERE[k.name] === undefined) out.push(`${k.table}.${k.name} (${k.columns.join(", ")})`);
  }
  return out;
}

describe.runIf(isTestDb)("every unique key of a table a change bundle writes has an owner", () => {
  it("is the row's key, a declared natural key, or listed with what settles it", async () => {
    expect(await unowned(), "declare it in dbUnits.ts naturalKeys, derive the row's id from it, or list it here with the rule that settles two such rows").toEqual([]);
  });

  it("lists only unique keys that are still there", async () => {
    const names = new Set((await uniqueKeysOfCarriedTables()).map((k) => k.name));
    expect(Object.keys(OWNED_ELSEWHERE).filter((n) => !names.has(n)), "remove the entry from the list").toEqual([]);
  });

  it("turns red for a unique key added without an owner", async () => {
    let found: string[] = [];
    await withTransaction(async () => {
      await q(`CREATE UNIQUE INDEX test_unowned_title_uq ON content_nodes (workspace_id, title) WHERE title = 'never'`);
      found = await unowned();
      throw Object.assign(new Error("rolled back"), { rolledBack: true });
    }).catch((e: unknown) => { if (!(e as { rolledBack?: boolean }).rolledBack) throw e; });
    expect(found).toContain("content_nodes.test_unowned_title_uq (workspace_id, title)");
  });
});
