// The names live tags are SHOWN under (issue #2562; spine/stampedMerge/README.md 「跨列的唯一不由合併擋」).
//
// Two live tags of one name under one parent are a state the merge can reach: two people each made 「期中考」, or one person's device made it under a random
// id (a derived id taken, a device without its actor id) while another made it under the derived id. The join keeps both rows (migration 311 dropped the unique
// index that refused such a bundle); which one is called what is a VIEW of the joined rows, never a write: rules/names.ts resolveTagNames, the one rule the
// reference model uses. Among the live tags of one name (NFC) under one parent, the one whose creation (`*` stamp) is the earliest keeps the name, every other
// one is shown as 「期中考 (2)」, 「期中考 (3)」… (the next number no live sibling is named, a name a person typed included). The creation stamp is replicated, so
// every node that holds the same rows shows the same names whatever the order they came in; nothing is stamped, nothing is sent.
//
// Every read that names a tag to a person or turns a written name into a tag reads this: the tag catalog (the client's offline lookup of `#name` matches the
// names it carries: frontend lib/data/tagPaths.ts findTagIdByPath), the tag tree, a tag's page, a tag's path (export), and the written-name rule
// (tagHierarchy.ts tagIdForWrittenName, liveTagIdByName). Without a clash (every workspace on a single server) the shown name is the title and the map is empty.
import { sql } from "kysely";
import { db } from "../dbKysely.js";
import { liveTagNodeSql } from "../spine/nodeSql.js";
import { resolveTagNames } from "../spine/stampedMerge/index.js";

const ROOT = "00000000-0000-0000-0000-000000000000";

type SiblingRow = { id: string; parent_id: string | null; title: string; wall: string | null; counter: number | null; origin: string | null; seq: string | null };

/** The live tags under each parent (null = the root) in `parents`, with when each was first made: the EARLIEST creation (`*`, not a deletion) of the row's
 *  current generation among the stamp and its other heads. One person's tag made on two devices is one row with two creations; the winning `*` is the later
 *  one, and reading it would let a second device's creation of a tag already shown under its name push that tag to 「name (2)」. The earliest creation is
 *  the same on every node that holds the row's creations. A tag with none (never stamped) counts as the earliest. */
async function siblingsWithCreation(workspaceId: string, parents: readonly (string | null)[] | "clashing"): Promise<SiblingRow[]> {
  const place = sql.raw(`COALESCE(c.parent_id, '${ROOT}'::uuid)`);
  const which = parents === "clashing"
    // only the parents under which two live tags share a name: none at all on a single server, so the catalog reads nothing more
    ? sql`${place} IN (SELECT COALESCE(parent_id, ${sql.raw(`'${ROOT}'::uuid`)}) FROM content_nodes
                        WHERE workspace_id = ${workspaceId} AND ${sql.raw(liveTagNodeSql())}
                        GROUP BY COALESCE(parent_id, ${sql.raw(`'${ROOT}'::uuid`)}), normalize(title, NFC) HAVING count(*) > 1)`
    : sql`${place} = ANY(${parents.map((p) => p ?? ROOT)}::uuid[])`;
  return (await sql<SiblingRow>`
    SELECT c.id::text, c.parent_id::text, c.title, s.hlc_wall::text AS wall, s.hlc_counter AS counter, s.origin, s.seq::text AS seq
      FROM content_nodes c
      LEFT JOIN LATERAL (
        SELECT x.hlc_wall, x.hlc_counter, x.origin, x.seq FROM (
          SELECT g.hlc_wall, g.hlc_counter, g.origin, g.seq FROM sync_stamps g
           WHERE g.workspace_id = c.workspace_id AND g.table_name = 'content_nodes' AND g.row_key = c.id::text AND g.field = '*' AND NOT g.deleted
          UNION ALL
          SELECT h.hlc_wall, h.hlc_counter, h.origin, h.seq FROM sync_stamp_heads h
            JOIN sync_stamps g ON g.workspace_id = h.workspace_id AND g.table_name = h.table_name AND g.row_key = h.row_key AND g.field = h.field
           WHERE h.workspace_id = c.workspace_id AND h.table_name = 'content_nodes' AND h.row_key = c.id::text AND h.field = '*' AND NOT h.deleted
             AND h.gen = COALESCE(g.gen, 1)) x
         ORDER BY x.hlc_wall, x.hlc_counter, x.origin COLLATE "C", x.seq LIMIT 1) s ON true
     WHERE c.workspace_id = ${workspaceId} AND ${sql.raw(liveTagNodeSql("c"))} AND ${which}`.execute(db)).rows;
}

function shownOf(rows: readonly SiblingRow[]): Map<string, string> {
  return resolveTagNames(rows.map((r) => ({
    id: r.id, parent: r.parent_id, name: r.title,
    created: { wall: Number(r.wall ?? 0), counter: r.counter ?? 0, origin: r.origin ?? "", seq: Number(r.seq ?? 0), author: null, device: null },
  }))).shown;
}

/** The tags of the workspace shown under another name than their title (id → shown name); a tag that is not in the map is shown as its title.
 *  Uses q(), so it sees the caller's transaction or read snapshot.
 *    const shown = await shownTagNames(ws); name = shown.get(id) ?? title */
export async function shownTagNames(workspaceId: string): Promise<Map<string, string>> {
  return shownOf(await siblingsWithCreation(workspaceId, "clashing"));
}

/** The live tags under `parentId` (null = the root) with the name each is shown under. With `without`, as the others are shown once that tag has left its
 *  name: renaming the tag that keeps 「旅行」 frees the number the other one is shown with. */
export async function shownSiblings(workspaceId: string, parentId: string | null, without: string | null = null): Promise<Array<{ id: string; title: string; shown: string }>> {
  const rows = (await siblingsWithCreation(workspaceId, [parentId])).filter((r) => r.id !== without);
  const shown = shownOf(rows);
  return rows.map((r) => ({ id: r.id, title: r.title, shown: shown.get(r.id) ?? r.title }));
}

/** `rows` with each tag's `name` replaced by the name it is shown under. */
export async function withShownTagNames<T extends { id: string; name: string }>(workspaceId: string, rows: T[]): Promise<T[]> {
  const shown = await shownTagNames(workspaceId);
  if (shown.size === 0) return rows;
  return rows.map((r) => (shown.has(r.id) ? { ...r, name: shown.get(r.id)! } : r));
}
